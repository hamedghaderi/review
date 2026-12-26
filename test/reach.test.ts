import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { ReviewService } from '../src/main/service.ts'
import { ReviewStore } from '../src/main/store.ts'
import type { AiRun, FileReach, ReachGroup } from '../src/shared/types.ts'

/** Opens a review of `change` (null deletes a file) on top of `base`. */
async function review(base: Record<string, string>, change: Record<string, string | null>) {
	const dir = mkdtempSync(join(tmpdir(), 'review-reach-'))
	const git = (...a: Array<string>): string =>
		execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' })
	const write = (files: Record<string, string | null>): void => {
		for (const [f, text] of Object.entries(files)) {
			mkdirSync(dirname(join(dir, f)), { recursive: true })
			if (text === null) rmSync(join(dir, f))
			else writeFileSync(join(dir, f), text)
		}
	}
	git('init', '-q', '-b', 'main')
	write(base)
	git('add', '-A')
	git('commit', '-qm', 'base')
	git('checkout', '-qb', 'topic')
	write(change)
	git('add', '-A')
	git('commit', '-qm', 'topic')
	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'review-reach-')))
	await store.load()
	const svc = new ReviewService(store, null)
	const s = await svc.open(dir)
	const { comparison } = await svc.loadComparison(s.repo.id, {
		kind: 'target',
		target: { kind: 'branch', headRef: 'refs/heads/topic', baseRef: 'refs/heads/main' },
	})
	return { git, store, svc, comparison }
}

const at = (r: FileReach, g: ReachGroup): Array<string> => r.groups[g].map((h) => `${h.path}:${h.line}`)

const PRICING = 'export function total(items) {\n  return items.length\n}\n'

test('a use counts when its file imports the changed one; the same name elsewhere is listed apart', async () => {
	const { svc, comparison } = await review(
		{
			'src/pricing.ts': PRICING,
			'src/cart.ts': "import { total } from './pricing'\n// total is cheap\nexport const a = (x) => total(x)\n",
			'src/stats.ts': 'export const b = (db) => db.total(1)\n',
			'src/lonely.ts': 'export function lonely() {\n  return 1\n}\n',
			'test/pricing.test.ts': "import { total } from '../src/pricing'\ncheck(total([]))\n",
			'run.sh': 'total 1\n',
		},
		{
			'src/pricing.ts': PRICING.replace('(items)', '(items, tax)'),
			'src/lonely.ts': 'export function lonely() {\n  return 2\n}\n',
		},
	)
	const reach = (await svc.loadReach(comparison.id))!
	assert.deepEqual(Object.keys(reach), ['src/pricing.ts'], 'a file that reaches nothing is absent')
	const r = reach['src/pricing.ts']
	assert.deepEqual([r.files, r.tests, r.broken, r.maybeBroken], [1, 1, 0, false])
	assert.deepEqual(at(r, 'uses'), ['src/cart.ts:3'])
	assert.deepEqual(at(r, 'importers'), ['src/cart.ts:1'])
	assert.deepEqual(at(r, 'tests'), ['test/pricing.test.ts:1', 'test/pricing.test.ts:2'])
	assert.deepEqual(at(r, 'sameName'), ['src/stats.ts:1'], 'and never another language')
})

test('a removed name still used is a likely break; one that moved or is still defined is not', async () => {
	const base = {
		'src/old.ts':
			'export function gone() {\n  return 1\n}\nexport function moved() {\n  return 1\n}\nexport function Row() {\n  return 1\n}\n',
		'src/user.ts': "import { gone, moved, Row } from './old'\nexport const a = [\n  gone(),\n  moved(),\n  Row(),\n]\n",
		'src/other.ts': 'export const b = (x) => x.gone()\n',
	}
	const change = {
		'src/old.ts': 'export const Row = memo(1)\n',
		'src/fresh.ts': 'export function moved() {\n  return 1\n}\n',
	}
	const one = await review(base, change)
	const r = (await one.svc.loadReach(one.comparison.id))!['src/old.ts']
	assert.deepEqual(at(r, 'broken'), ['src/user.ts:3'])
	assert.deepEqual(at(r, 'uses'), ['src/user.ts:4', 'src/user.ts:5'])
	assert.equal(r.broken, 1)

	// Only a file with no import of it uses the name: it may be a break, and is not counted.
	const { 'src/user.ts': _, ...unlinked } = base
	const two = await review(unlinked, change)
	const m = (await two.svc.loadReach(two.comparison.id))!['src/old.ts']
	assert.deepEqual([m.files, m.broken, m.maybeBroken], [0, 0, true])
	assert.deepEqual(at(m, 'sameName'), ['src/other.ts:1'])

	// A property that happens to have the removed name is no sign of a break.
	const three = await review({ ...unlinked, 'src/other.ts': 'export const b = (x) => x.gone\n' }, change)
	const q = (await three.svc.loadReach(three.comparison.id))!['src/old.ts']
	assert.equal(q.maybeBroken, false)
})

test('a removed path that is still imported is a likely break, at its import line', async () => {
	const { svc, comparison } = await review(
		{ 'src/legacy.ts': 'export const x = 1\n', 'src/app.ts': "import a from 'a'\nimport { x } from './legacy'\n" },
		{ 'src/legacy.ts': null, 'src/app.ts': "import a from 'b'\nimport { x } from './legacy'\n" },
	)
	const r = (await svc.loadReach(comparison.id))!['src/legacy.ts']
	assert.deepEqual(at(r, 'broken'), ['src/app.ts:2'])
	assert.deepEqual(
		[r.groups.broken[0].fileKey, r.groups.broken[0].inDiff],
		['src/app.ts', false],
		'in this change, on a line it left alone',
	)
})

test('every use and writer counts, past the limits of what the AI reviewer is sent', async () => {
	const many = Object.fromEntries(
		Array.from({ length: 90 }, (_, i) => [`src/u${i}.ts`, `import { total } from './pricing'\nexport const u${i} = total(1)\n`]),
	)
	const writers = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`src/w${i}.ts`, `db.update('orders', ${i})\n`]))
	const { svc, comparison } = await review(
		{ 'src/pricing.ts': PRICING, 'src/save.ts': 'run()\n', ...many, ...writers },
		{ 'src/pricing.ts': PRICING.replace('(items)', '(items, tax)'), 'src/save.ts': "db.update('orders', 1)\n" },
	)
	const reach = (await svc.loadReach(comparison.id))!
	assert.equal(reach['src/pricing.ts'].files, 90)
	assert.equal(reach['src/save.ts'].groups.writers.length, 7)
	assert.deepEqual(reach['src/save.ts'].writes, ['the orders table'])
})

test('a partial clone is not searched until a run has read this commit', async () => {
	const { git, store, svc, comparison } = await review(
		{ 'src/pricing.ts': PRICING, 'src/cart.ts': "import { total } from './pricing'\n" },
		{ 'src/pricing.ts': PRICING.replace('length', 'size') },
	)
	git('config', 'remote.origin.promisor', 'true')
	assert.equal(await svc.loadReach(comparison.id), null)
	const run = (headSha: string): AiRun => ({ headSha, coverage: { related: { sent: 0 } } }) as unknown as AiRun
	await store.update((d) => void (d.repos[comparison.repoId].aiRuns[comparison.id] = [run('0'.repeat(40))]))
	assert.equal(await svc.loadReach(comparison.id), null, 'a run on another commit is not enough')
	await store.update((d) => void d.repos[comparison.repoId].aiRuns[comparison.id].push(run(comparison.headSha)))
	assert.equal((await svc.loadReach(comparison.id))!['src/pricing.ts'].files, 1)
})
