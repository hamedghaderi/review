import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assetName, download, extractMacApp, newerRelease, releaseNotes, SWAP_SCRIPT } from '../src/main/update.ts'
import { notesIn, whatsNewOnStart } from '../src/shared/releases.ts'
import { migrate } from '../src/main/store.ts'

const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch
const URL_DMG = 'https://github.com/hamedghaderi/review/releases/download/v0.5.0/Review-mac-arm64.dmg'
const release = (assets: Array<unknown>) => reply({ tag_name: 'v0.5.0', assets })

test('newerRelease reports only a strictly newer release', async () => {
	assert.equal((await newerRelease('0.4.0', 'darwin', 'arm64', reply({ tag_name: 'v0.5.0' })))?.version, '0.5.0')
	assert.equal(await newerRelease('0.4.0', 'darwin', 'arm64', reply({ tag_name: 'v0.4.0' })), null)
	assert.equal(await newerRelease('0.4.0', 'darwin', 'arm64', reply({ tag_name: 'v0.3.9' })), null)
	assert.equal(await newerRelease('0.4.0', 'darwin', 'arm64', reply({ tag_name: 'nightly' })), null)
	assert.equal(await newerRelease('0.4.0', 'darwin', 'arm64', reply({}, false)), null)
	const offline = (async () => {
		throw new Error('offline')
	}) as unknown as typeof fetch
	assert.equal(await newerRelease('0.4.0', 'darwin', 'arm64', offline), null)
})

test('newerRelease picks this system’s installer, from GitHub downloads only', async () => {
	const dmg = { name: 'Review-mac-arm64.dmg', browser_download_url: URL_DMG, size: 10, digest: 'sha256:abc' }
	assert.deepEqual((await newerRelease('0.4.0', 'darwin', 'arm64', release([dmg])))?.asset, {
		name: 'Review-mac-arm64.dmg',
		url: URL_DMG,
		size: 10,
		sha256: 'abc',
	})
	assert.equal((await newerRelease('0.4.0', 'darwin', 'x64', release([dmg])))?.asset, null)
	const elsewhere = { ...dmg, browser_download_url: 'https://evil.example/Review-mac-arm64.dmg' }
	assert.equal((await newerRelease('0.4.0', 'darwin', 'arm64', release([elsewhere])))?.asset, null)
	assert.equal(assetName('win32', 'x64'), 'Review-windows-setup.exe')
	assert.equal(assetName('linux', 'x64'), 'Review-linux-x86_64.AppImage')
	assert.equal(assetName('linux', 'arm64'), null)
})

test('download keeps only a complete file with the right checksum', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'review-update-'))
	const bytes = Buffer.from('installer bytes')
	const serve = (async () => new Response(bytes)) as unknown as typeof fetch
	const sha256 = createHash('sha256').update(bytes).digest('hex')
	const asset = { name: 'x', url: URL_DMG, size: bytes.length, sha256 }

	const progress: Array<number> = []
	await download(asset, join(dir, 'ok'), (f) => progress.push(f), serve)
	assert.deepEqual(readFileSync(join(dir, 'ok')), bytes)
	assert.equal(progress.at(-1), 1)

	await assert.rejects(
		download({ ...asset, sha256: '0'.repeat(64) }, join(dir, 'bad'), () => {}, serve),
		/damaged/,
	)
	await assert.rejects(
		download({ ...asset, size: bytes.length + 5 }, join(dir, 'short'), () => {}, serve),
		/cut off/,
	)
	await assert.rejects(
		download({ ...asset, size: 3 }, join(dir, 'long'), () => {}, serve),
		/larger/,
	)
	for (const f of ['bad', 'short', 'long']) assert.ok(!existsSync(join(dir, f)) && !existsSync(join(dir, `${f}.part`)))
})

test('release notes: published releases only, newest first, with GitHub’s rendering; links stay on the releases page', async () => {
	let accept = ''
	const fetcher = (async (_url: string, init?: RequestInit) => {
		accept = String((init?.headers as Record<string, string>).Accept)
		return {
			ok: true,
			json: async () => [
				{
					tag_name: 'v0.8.0',
					body_html: '<p>old</p>',
					html_url: 'https://github.com/hamedghaderi/review/releases/tag/v0.8.0',
					published_at: '2026-09-01T00:00:00Z',
				},
				{ tag_name: 'v0.10.0', body_html: '<p>new</p>', html_url: 'https://evil.example/', published_at: null },
				{ tag_name: 'v0.9.0', body_html: '<p>mid</p>', html_url: 'https://github.com/hamedghaderi/review/releases/tag/v0.9.0' },
				{ tag_name: 'v0.11.0', draft: true, body_html: 'x' },
				{ tag_name: 'v0.11.0-beta.1', body_html: 'x' },
				{ tag_name: 'nightly', body_html: 'x' },
			],
		}
	}) as unknown as typeof fetch
	const notes = await releaseNotes(fetcher)
	assert.equal(accept, 'application/vnd.github.html+json')
	assert.deepEqual(
		notes.map((n) => n.version),
		['0.10.0', '0.9.0', '0.8.0'],
	)
	assert.equal(notes[0].url, 'https://github.com/hamedghaderi/review/releases/latest', 'not a link elsewhere')
	assert.equal(notes[1].html, '<p>mid</p>')
	await assert.rejects(releaseNotes(reply({}, false)), /GitHub answered/)
	await assert.rejects(releaseNotes(reply({ message: 'x' })), /unexpected/)

	assert.deepEqual(
		notesIn(notes, { kind: 'since', from: '0.8.0', to: '0.10.0' }).map((n) => n.version),
		['0.10.0', '0.9.0'],
		'everything you missed',
	)
	assert.deepEqual(
		notesIn(notes, { kind: 'since', from: null, to: '0.9.0' }).map((n) => n.version),
		['0.9.0'],
	)
	assert.equal(notesIn(notes, { kind: 'all' }).length, 3)
})

test('what’s new on start: after an update, never on a fresh install or the same version', () => {
	assert.deepEqual(whatsNewOnStart('0.8.0', '0.10.0', false), { kind: 'since', from: '0.8.0', to: '0.10.0' })
	assert.equal(whatsNewOnStart('0.10.0', '0.10.0', false), null)
	assert.equal(whatsNewOnStart('0.11.0', '0.10.0', false), null, 'went back a version')
	assert.equal(whatsNewOnStart(null, '0.10.0', true), null, 'fresh install')
	assert.deepEqual(
		whatsNewOnStart(null, '0.10.0', false),
		{ kind: 'since', from: null, to: '0.10.0' },
		'updated from before this was recorded',
	)
	assert.equal(whatsNewOnStart('garbage', '0.10.0', false), null)
	assert.equal(migrate({ version: 2, lastRepoId: null, repos: {}, seenVersion: '0.9.0' }).seenVersion, '0.9.0')
})

test('SWAP_SCRIPT waits for the app to quit, swaps it in, cleans up and reopens', { skip: process.platform === 'win32' }, async () => {
	const root = mkdtempSync(join(tmpdir(), 'swap-'))
	const app = join(root, 'Review.app')
	const work = join(root, 'work')
	mkdirSync(app)
	writeFileSync(join(app, 'v'), 'old')
	mkdirSync(join(work, 'Review.app'), { recursive: true })
	writeFileSync(join(work, 'Review.app', 'v'), 'new')
	const bin = join(root, 'bin') // a stand-in `open` that records what it was asked to open
	mkdirSync(bin)
	writeFileSync(join(bin, 'open'), `#!/bin/sh\necho "$1" > "${join(root, 'opened')}"\n`, { mode: 0o755 })
	const running = spawn('sleep', ['0.5'])
	const started = Date.now()
	// Async, so Node can reap the finished `sleep`; a blocked event loop would leave it a zombie the script waits on.
	await promisify(execFile)('/bin/sh', ['-c', SWAP_SCRIPT, 'sh', String(running.pid), app, join(work, 'Review.app'), work], {
		env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
	})
	assert.ok(Date.now() - started >= 400, 'waited for the app to quit')
	assert.equal(readFileSync(join(app, 'v'), 'utf8'), 'new')
	assert.equal(existsSync(`${app}.previous`), false)
	assert.equal(existsSync(work), false)
	assert.equal(readFileSync(join(root, 'opened'), 'utf8').trim(), app)
})

test(
	'extractMacApp takes Review.app out of a disk image and refuses the wrong version',
	{ skip: process.platform !== 'darwin' },
	async () => {
		const root = mkdtempSync(join(tmpdir(), 'dmg-'))
		const src = join(root, 'src')
		mkdirSync(join(src, 'Review.app', 'Contents'), { recursive: true })
		writeFileSync(
			join(src, 'Review.app', 'Contents', 'Info.plist'),
			'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.hamedghaderi.review</string><key>CFBundleShortVersionString</key><string>0.5.0</string></dict></plist>',
		)
		const dmg = join(root, 'Review.dmg')
		execFileSync('/usr/bin/hdiutil', ['create', '-quiet', '-srcfolder', src, '-format', 'UDZO', dmg])
		const next = await extractMacApp(dmg, root, '0.5.0', 'com.hamedghaderi.review')
		assert.equal(readFileSync(join(next, 'Contents', 'Info.plist'), 'utf8').includes('0.5.0'), true)
		await assert.rejects(extractMacApp(dmg, root, '0.6.0', 'com.hamedghaderi.review'), /isn't Review 0\.6\.0/)
	},
)
