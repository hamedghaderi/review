import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Activity, RawThread } from '../src/main/activity.ts'
import { cleanRunOutcome, isCleanRun } from '../src/main/cleanRuns.ts'
import type { AiRun, Finding, Review } from '../src/shared/types.ts'

const lines = (edit: Record<number, string> = {}): string =>
	Array.from({ length: 10 }, (_, i) => edit[i + 1] ?? `l${i + 1}`).join('\n') + '\n'

/** A pull request with two pushes: h1 writes line 5, h2 rewrites it (the fix after a comment). Line 8 never changes. */
function world() {
	const dir = mkdtempSync(join(tmpdir(), 'review-clean-'))
	const git = (...a: Array<string>): string =>
		execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], {
			cwd: dir,
			encoding: 'utf8',
		}).trim()
	const commit = (text: string, msg: string): string => {
		writeFileSync(join(dir, 'f.txt'), text)
		git('add', '-A')
		git('commit', '-qm', msg)
		return git('rev-parse', 'HEAD')
	}
	git('init', '-q', '-b', 'main')
	commit(lines(), 'base')
	const h1 = commit(lines({ 5: 'L5' }), 'write line 5')
	const h2 = commit(lines({ 5: 'L5 fixed' }), 'fix line 5')
	return { dir, h1, h2 }
}

const review = (id: string, headSha: string, more: Partial<Review> = {}): Review =>
	({ id, headSha, comments: [], drafts: [], findingDecisions: {}, ...more }) as unknown as Review

const run = (id: string, headSha: string, finishedAt: string, findings: Array<Finding> = [], more: Partial<AiRun> = {}): AiRun =>
	({ id, headSha, fixture: false, status: 'completed', finishedAt, findings, ...more }) as unknown as AiRun

const finding = (id: string, headSha: string, line: number, severity = 'should_fix'): Finding =>
	({
		id,
		title: `problem ${id}`,
		severity,
		anchor: { headSha, fileKey: 'f.txt', oldPath: 'f.txt', newPath: 'f.txt', side: 'new', startLine: line, endLine: line },
	}) as unknown as Finding

/** A thread on line 5 as written on `commit`, outdated since: its lines changed before the merge. */
const thread = (commit: string, author: string, createdAt: string, more: Partial<RawThread> = {}, bot = false): RawThread =>
	({
		id: `t-${author}-${createdAt}`,
		path: 'f.txt',
		subject: 'line',
		side: 'new',
		line: null,
		startLine: null,
		originalLine: 5,
		originalStartLine: null,
		originalCommit: commit,
		outdated: true,
		url: `https://github.com/acme/web/pull/7#discussion_${author}`,
		comments: [{ id: `c-${author}-${createdAt}`, author, bot, createdAt, url: null, pending: false }],
		...more,
	}) as unknown as RawThread

const activity = (threads: Array<RawThread>, more: Partial<Activity> = {}): Activity =>
	({ headSha: '', baseSha: '', threads, reviews: [], conversation: [], viewer: 'me', ...more }) as unknown as Activity

const T1 = '2026-11-01T10:00:00Z' // the clean run on h1 finishes
const T2 = '2026-11-01T12:00:00Z' // a comment
const T3 = '2026-11-02T10:00:00Z' // a run on h2 finishes

test('clean runs: only a finished run with nothing at blocking or should-fix is clean', () => {
	assert.equal(isCleanRun(run('a', 'h', T1)), true)
	assert.equal(isCleanRun(run('a', 'h', T1, [finding('n', 'h', 1, 'nit')])), true, 'a nit still says it can merge')
	assert.equal(isCleanRun(run('a', 'h', T1, [finding('s', 'h', 1)])), false)
	assert.equal(isCleanRun(run('a', 'h', T1, [finding('b', 'h', 1, 'blocking')])), false)
	assert.equal(isCleanRun(run('a', 'h', T1, [], { status: 'partial' })), false, 'it did not read everything')
	assert.equal(isCleanRun(run('a', 'h', T1, [], { fixture: true })), false)
})

test('clean runs: a comment after the run on code it read, whose lines then changed, contradicts it', async () => {
	const w = world()
	const input = (threads: Array<RawThread>) => ({
		root: w.dir,
		reviews: [review('r1', w.h1)],
		runs: { r1: [run('clean', w.h1, T1)] },
		activity: activity(threads),
		author: 'author',
	})
	const by = async (t: RawThread) => (await cleanRunOutcome(input([t])))?.miss?.by ?? null

	const hit = await cleanRunOutcome(input([thread(w.h1, 'alice', T2)]))
	assert.deepEqual(hit, {
		reviewId: 'r1',
		runId: 'clean',
		last: true,
		looked: true,
		miss: { by: 'person', what: 'f.txt:5', url: 'https://github.com/acme/web/pull/7#discussion_alice' },
	})
	assert.equal(await by(thread(w.h1, 'Me', T2)), 'you', 'your own comment, whatever the case of the login')
	assert.equal(await by(thread(w.h1, 'reviewbot', T2, {}, true)), 'bot')

	// None of these show a miss.
	assert.equal(await by(thread(w.h1, 'alice', '2026-11-01T09:00:00Z')), null, 'it was there before the run: the reviewer answers in it')
	assert.equal(await by(thread(w.h1, 'author', T2)), null, 'the author’s own note')
	assert.equal(await by(thread(w.h1, 'alice', T2, { outdated: false, line: 5 })), null, 'the lines never changed')
	assert.equal(await by(thread(w.h1, 'alice', T2, { side: 'old' })), null)
	assert.equal(await by(thread(w.h1, 'alice', T2, { subject: 'file' })), null)
	assert.equal(await by(thread('f'.repeat(40), 'alice', T2)), null, 'a commit that is not in the clone is skipped')
})

test('clean runs: a comment on code the run never read does not count against it', async () => {
	const w = world()
	// The run read h2, where line 5 is already rewritten; the comment was on line 5 as it was in h1.
	const out = await cleanRunOutcome({
		root: w.dir,
		reviews: [review('r2', w.h2)],
		runs: { r2: [run('clean', w.h2, T1)] },
		activity: activity([thread(w.h1, 'alice', T2)]),
		author: 'author',
	})
	assert.deepEqual(out, { reviewId: 'r2', runId: 'clean', last: true, looked: true, miss: null })
})

test('clean runs: a comment on a file the run was not given does not count against it', async () => {
	const w = world()
	const coverage = (state: string) => ({ coverage: { files: [{ fileKey: 'f.txt', state }] } }) as unknown as Partial<AiRun>
	const miss = async (state: string) =>
		(
			await cleanRunOutcome({
				root: w.dir,
				reviews: [review('r1', w.h1)],
				runs: { r1: [run('clean', w.h1, T1, [], coverage(state))] },
				activity: activity([thread(w.h1, 'alice', T2)]),
				author: 'author',
			})
		)?.miss
	assert.equal(await miss('skipped'), null)
	assert.equal((await miss('reviewed'))?.by, 'person')
})

test('clean runs: a comment Review posted from a finding is not someone catching a miss', async () => {
	const w = world()
	const posted = thread(w.h1, 'me', T2)
	const r1 = review('r1', w.h1, {
		comments: [{ id: 'local', findingId: 'nit1' }],
		publication: { comments: { local: { githubId: posted.comments[0].id, url: 'https://github.com/x' } } },
	} as unknown as Partial<Review>)
	const out = await cleanRunOutcome({
		root: w.dir,
		reviews: [r1],
		runs: { r1: [run('clean', w.h1, T1, [finding('nit1', w.h1, 5, 'nit')])] },
		activity: activity([posted]),
		author: 'author',
	})
	assert.equal(out?.miss, null)
	assert.equal(out?.looked, true, 'you did look')
})

test('clean runs: nobody else looked', async () => {
	const w = world()
	const out = await cleanRunOutcome({
		root: w.dir,
		reviews: [review('r1', w.h1)],
		runs: { r1: [run('clean', w.h1, T1)] },
		activity: activity([thread(w.h1, 'author', T2)]),
		author: 'Author',
	})
	assert.deepEqual(out, { reviewId: 'r1', runId: 'clean', last: true, looked: false, miss: null })
})

test('clean runs: a later run’s accepted should-fix finding on the same lines contradicts it', async () => {
	const w = world()
	const on8 = finding('late8', w.h2, 8)
	const on5 = finding('late5', w.h2, 5)
	const input = (f: Finding, accepted: boolean) => ({
		root: w.dir,
		reviews: [
			review('r1', w.h1),
			review('r2', w.h2, { comments: accepted ? [{ id: 'c', findingId: f.id, anchor: f.anchor }] : [] } as never),
		],
		runs: { r1: [run('clean', w.h1, T1)], r2: [run('later', w.h2, T3, [f])] },
		activity: activity([]),
		author: 'author',
	})
	assert.deepEqual(await cleanRunOutcome(input(on8, true)), {
		reviewId: 'r1',
		runId: 'clean',
		last: false,
		looked: true,
		miss: { by: 'run', what: 'problem late8', url: null },
	})
	assert.equal((await cleanRunOutcome(input(on8, false)))?.miss, null, 'not accepted: it may be wrong')
	assert.equal((await cleanRunOutcome(input(on5, true)))?.miss, null, 'line 5 was different code when the clean run read it')
})

test('clean runs: one per pull request, the newest contradicted run before the last clean one', async () => {
	const w = world()
	const input = (threads: Array<RawThread>) => ({
		root: w.dir,
		reviews: [review('r1', w.h1), review('r2', w.h2)],
		runs: { r1: [run('first', w.h1, T1)], r2: [run('second', w.h2, T3)] },
		activity: activity(threads),
		author: 'author',
	})
	const contradicted = await cleanRunOutcome(input([thread(w.h1, 'alice', T2)]))
	assert.equal(contradicted?.runId, 'first')
	assert.equal(contradicted?.last, false)
	assert.equal(contradicted?.miss?.by, 'person')

	const held = await cleanRunOutcome(input([]))
	assert.deepEqual(held, { reviewId: 'r2', runId: 'second', last: true, looked: false, miss: null })
})

test('clean runs: a pull request without a clean run is no sample', async () => {
	const w = world()
	const out = await cleanRunOutcome({
		root: w.dir,
		reviews: [review('r1', w.h1)],
		runs: { r1: [run('found', w.h1, T1, [finding('b', w.h1, 5, 'blocking')])] },
		activity: activity([thread(w.h1, 'alice', T2)]),
		author: 'author',
	})
	assert.equal(out, null)
})
