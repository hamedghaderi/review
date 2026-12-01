import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leftReview, runState, withRun } from '../src/renderer/src/runsElsewhere.ts'
import type { AiRun } from '../src/shared/types.ts'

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
