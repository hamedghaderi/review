import assert from 'node:assert/strict'
import { test } from 'node:test'
import { roundOutcome } from '../src/main/ai/debate.ts'
import type { DebateTurn } from '../src/shared/types.ts'

test('a round settles only when exactly one side concedes; a failed answer holds; neither after the last round is split', () => {
	const turn = (side: DebateTurn['side'], stance: DebateTurn['stance'], error = false): DebateTurn => ({
		side,
		memberId: null,
		model: 'm',
		stance,
		reason: 'r',
		...(error ? { error } : {}),
	})
	assert.equal(roundOutcome(turn('finding', 'concedes'), turn('agreement', 'holds'), false), 'withdrawn')
	assert.equal(roundOutcome(turn('finding', 'holds'), turn('agreement', 'concedes'), false), 'kept')
	assert.equal(roundOutcome(turn('finding', 'holds'), turn('agreement', 'holds'), false), null, 'another round')
	assert.equal(roundOutcome(turn('finding', 'concedes'), turn('agreement', 'concedes'), false), null, 'each now argues the other side')
	assert.equal(roundOutcome(turn('finding', 'concedes'), turn('agreement', 'concedes'), true), 'split')
	assert.equal(roundOutcome(turn('finding', 'holds'), turn('agreement', 'holds'), true), 'split')
	assert.equal(roundOutcome(turn('finding', 'concedes', true), turn('agreement', 'holds'), true), 'split', 'a failure never concedes')
})
