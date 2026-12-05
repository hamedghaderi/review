import assert from 'node:assert/strict'
import { test } from 'node:test'
import { placeTip } from '../src/renderer/src/tooltips.ts'

test('tooltips: under the pointer and centred on it, above it when there is no room, never out of the window', () => {
	const view = { width: 1000, height: 800 }
	const tip = { width: 100, height: 20 }
	assert.deepEqual(placeTip({ x: 500, y: 100 }, tip, view), { left: 450, top: 120 })
	assert.deepEqual(placeTip({ x: 500, y: 780 }, tip, view), { left: 450, top: 754 })
	assert.equal(placeTip({ x: 10, y: 100 }, tip, view).left, 6)
	assert.equal(placeTip({ x: 990, y: 100 }, tip, view).left, 894)
})
