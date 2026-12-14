import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadFacts } from '../src/main/ai/facts.ts'
import { installScripts, machineDetail, machineFiles, machineKinds } from '../src/shared/machineFiles.ts'

const file = (newPath: string | null, status = 'modified', oldPath: string | null = newPath) =>
	({ status, oldPath: status === 'added' ? null : oldPath, newPath }) as Parameters<typeof machineFiles>[0][number]

test('finds agent config, editor tasks and hooks by path, at any depth', () => {
	const found = machineFiles([
		file('.claude/settings.json', 'added'),
		file('apps/web/.vscode/tasks.json'),
		file('.husky/pre-push', 'added'),
		file('.mcp.json'),
		file('lefthook.yml'),
		file('src/claude/settings.json'),
		file('.vscode/extensions.json'),
	])
	assert.deepEqual(
		found.map((f) => [f.kind, f.label]),
		[
			['agent', 'adds .claude/settings.json'],
			['editor', 'changes apps/web/.vscode/tasks.json'],
			['hooks', 'adds .husky/pre-push'],
			['agent', 'changes .mcp.json'],
			['hooks', 'changes lefthook.yml'],
		],
	)
})

test('instruction files and deleted files do not count; a file moved in counts as added', () => {
	assert.deepEqual(machineFiles([file('.cursor/rules/style.mdc'), file('.claude/CLAUDE.md'), file('AGENTS.md')]), [])
	assert.deepEqual(machineFiles([{ status: 'deleted', oldPath: '.husky/pre-commit', newPath: null }]), [])
	assert.equal(machineFiles([file('.githooks/pre-commit', 'renamed', 'scripts/check.sh')])[0].label, 'adds .githooks/pre-commit')
	assert.equal(machineFiles([file('.claude/skills/x/rules/run.sh', 'added')]).length, 1)
})

test('install scripts: added and changed ones, not other scripts or a dependency of the same name', () => {
	const base = JSON.stringify({ scripts: { prepare: 'husky', test: 'node --test' }, dependencies: { install: '^0.13.0' } })
	const head = JSON.stringify({
		scripts: { prepare: 'husky && node setup.js', postinstall: 'node fetch.js', test: 'vitest' },
		dependencies: { install: '^0.14.0' },
	})
	assert.equal(installScripts('package.json', base, head)?.label, 'package.json: adds postinstall, changes prepare')
	assert.equal(installScripts('package.json', base, base), null)
	assert.equal(installScripts('package.json', head, base)?.label, 'package.json: changes prepare') // the removed postinstall runs nothing
	assert.equal(installScripts('a/package.json', null, head)?.label, 'a/package.json: adds postinstall, adds prepare')
	assert.equal(installScripts('package.json', base, '{ not json'), null)
})

test('one line of kinds and a grouped list', () => {
	const found = [
		...machineFiles([file('.husky/pre-push', 'added'), file('.claude/settings.json'), file('.husky/pre-commit')]),
		installScripts('package.json', null, '{"scripts":{"postinstall":"x"}}')!,
	]
	assert.equal(machineKinds(found), 'Git hooks, agent config, install scripts')
	assert.equal(
		machineDetail(found),
		'Agent config:\n- changes .claude/settings.json\nGit hooks:\n- adds .husky/pre-push\n- changes .husky/pre-commit\nInstall scripts:\n- package.json: adds postinstall',
	)
	assert.match(machineDetail(found, 2), /and 2 more$/)
})

test('the reviewer is told, with install scripts read from the two commits', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'review-machine-'))
	const git = (...a: Array<string>): string =>
		execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], {
			cwd: dir,
			encoding: 'utf8',
		}).trim()
	const commit = (m: string): string => (git('add', '-A'), git('commit', '-qm', m), git('rev-parse', 'HEAD'))
	git('init', '-q', '-b', 'main')
	writeFileSync(join(dir, 'package.json'), '{"scripts":{"test":"node --test"}}\n')
	const base = commit('base')
	writeFileSync(join(dir, 'package.json'), '{"scripts":{"test":"node --test","postinstall":"node fetch.js"}}\n')
	mkdirSync(join(dir, '.husky'))
	writeFileSync(join(dir, '.husky/pre-push'), 'npm test\n')
	const head = commit('head')
	const source = (path: string, status: string) => ({
		file: { key: path, status, oldPath: status === 'added' ? null : path, newPath: path },
		patch: { kind: 'text', hunks: [], bytes: 0 },
	})
	const sources = [source('package.json', 'modified'), source('.husky/pre-push', 'added')]

	const r = await loadFacts({ root: dir, baseSha: base, headSha: head, sources: sources as never, checks: null })
	const fact = r.facts.find((f) => f.kind === 'machine')
	assert.match(fact!.text, /Git hooks:\n- adds \.husky\/pre-push\nInstall scripts:\n- package\.json: adds postinstall/)
	assert.deepEqual(fact!.fileKeys, ['.husky/pre-push', 'package.json'])
	assert.match(
		r.summary.find((x) => x.kind === 'machine')!.text,
		/^2 files that run on a developer's machine \(Git hooks, install scripts\)/,
	)

	const none = await loadFacts({
		root: dir,
		baseSha: base,
		headSha: base,
		sources: [source('package.json', 'modified')] as never,
		checks: null,
	})
	assert.equal(
		none.facts.some((f) => f.kind === 'machine'),
		false,
	)
})
