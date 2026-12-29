import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	aiMark,
	aiReviewElsewhere,
	aiReviewLabel,
	finishedElsewhere,
	leftReview,
	runState,
	withRun,
} from '../src/renderer/src/runsElsewhere.ts'
import { snapshotAi } from '../src/shared/findings.ts'
import type { AiRun, ReviewSummary, SnapshotAi } from '../src/shared/types.ts'

const run = (id: string, reviewId: string, over: Partial<AiRun> = {}): AiRun =>
	({
		id,
		reviewId,
		repoId: '/r',
		status: 'running',
		findings: [],
		coverage: { batchesTotal: 4, batchesDone: 1, batchesFailed: 0 },
		...over,
	}) as unknown as AiRun

test('the sidebar lists runs on other reviews; yours stay once finished, cancelled and automatic ones leave', () => {
	let list = withRun([], run('1', 'a'), 'app#1', 'b')
	assert.deepEqual(
		list.map((e) => [e.name, runState(e.run)]),
		[['app#1', '1/4']],
	)
	list = withRun(list, run('1', 'a', { status: 'completed', findings: [{}, { mergedInto: 'x' }] as never }), 'app#1', 'b')
	assert.equal(runState(list[0].run), '1 found', 'finished: stays, with what it found')
	assert.equal(withRun(list, run('2', 'a'), 'app#1', 'b').length, 1, 'a newer run on the same review replaces it')
	assert.deepEqual(withRun(list, run('1', 'a', { status: 'cancelled' }), 'app#1', 'b'), [])
	assert.deepEqual(withRun([], run('3', 'c', { auto: true, status: 'completed' }), 'app#3', 'b'), [])
	assert.deepEqual(withRun([], run('4', 'c', { commitOf: {} as never }), 'app#3', 'b'), [], 'commit runs are the commit view’s')
	assert.deepEqual(withRun(list, run('1', 'a'), 'app#1', 'a'), [], 'the review on screen shows its own run')
	assert.equal(runState(run('5', 'd', { queued: true })), 'Queued')
})

test('leaving a review lists its running runs, unless a newer update already did', () => {
	const newer = withRun([], run('1', 'a', { status: 'completed' }), 'app#1', 'b')
	const list = leftReview(newer, [run('1', 'a'), run('2', 'x', { status: 'completed' })], 'app#1')
	assert.deepEqual(
		list.map((e) => e.run.status),
		['completed'],
	)
	assert.equal(leftReview([], [run('1', 'a', { queued: true })], 'app#1')[0].run.queued, true)
})

test('a snapshot’s AI review is its newest running or finished run, counting only listed findings', () => {
	const done = run('1', 'a', { status: 'completed', startedAt: 't1', findings: [{}, { mergedInto: 'x' }, { heldBack: 'limit' }] as never })
	const ended = [run('2', 'a', { status: 'failed' }), run('3', 'a', { status: 'cancelled' })]
	assert.deepEqual(snapshotAi([done, ...ended]), { status: 'completed', at: 't1', findings: 1, progress: null })
	assert.equal(snapshotAi(ended), null)
	assert.equal(snapshotAi([done, run('4', 'a')])?.status, 'running')
	assert.equal(aiReviewLabel(snapshotAi([done])!), 'AI review: 1 finding')
	assert.equal(aiReviewLabel(snapshotAi([run('4', 'a')])!), 'AI review running')
})

test('a snapshot without an AI review points at the other snapshot with the newest one', () => {
	const snap = (id: string, at: string | null): ReviewSummary =>
		({ id, ai: at ? ({ status: 'completed', at, findings: 2, progress: null } satisfies SnapshotAi) : null }) as ReviewSummary
	const list = [snap('new', null), snap('old', '2026-12-01'), snap('mid', '2026-12-02')]
	assert.equal(aiReviewElsewhere(list, 'new', [])?.id, 'mid')
	assert.equal(aiReviewElsewhere(list, 'new', [run('1', 'new', { status: 'failed' })])?.id, 'mid', 'its own run failed')
	assert.equal(aiReviewElsewhere(list, 'new', [run('1', 'new')]), null, 'its own is running')
	assert.equal(aiReviewElsewhere(list, 'new', [run('1', 'new', { status: 'partial' })]), null)
	assert.equal(aiReviewElsewhere([snap('new', '2026-12-03')], 'new', []), null, 'never itself')
})

test('a pull request in the lists says how its AI review stands, and when it read an older commit', () => {
	const mark = (r: AiRun, head: string | null = 'h1') => aiMark({ pr: 'o/r#1', headSha: 'h1', ai: snapshotAi([r])! }, head)
	assert.equal(mark(run('1', 'a', { queued: true })), 'AI queued')
	assert.equal(mark(run('1', 'a')), 'AI reviewing 1/4')
	assert.equal(mark(run('1', 'a', { status: 'completed' })), 'AI: no findings')
	assert.equal(mark(run('1', 'a', { status: 'completed', findings: [{}] as never }), 'h2'), 'AI: 1 finding · older commit')
	assert.equal(mark(run('1', 'a', { status: 'partial', findings: [{}, {}] as never }), null), 'AI: 2 findings', 'head not known')
})

test('the message lists ended runs elsewhere until you dismiss them', () => {
	const list = [run('1', 'a'), run('2', 'b', { status: 'failed' }), run('3', 'c', { status: 'completed' })].map((r) => ({
		run: r,
		name: r.id,
	}))
	assert.deepEqual(
		finishedElsewhere(list, new Set(['3'])).map((e) => e.name),
		['2'],
	)
})
