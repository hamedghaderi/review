import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addTile, canMove, slide } from '../src/shared/merge.ts'

// prettier-ignore
const board = [
	2, 2, 2, 2,
	4, 0, 4, 8,
	0, 0, 0, 0,
	2, 4, 2, 4,
]

test('each tile merges once, towards the wall it slides to', () => {
	assert.deepEqual(slide(board, 'left').board.slice(0, 8), [4, 4, 0, 0, 8, 8, 0, 0])
	assert.deepEqual(slide(board, 'right').board.slice(0, 8), [0, 0, 4, 4, 0, 0, 8, 8])
	assert.equal(slide(board, 'left').gained, 16)
})

test('up and down slide columns', () => {
	const up = slide(board, 'up').board
	assert.deepEqual([up[0], up[4], up[8], up[12]], [2, 4, 2, 0])
	const down = slide(board, 'down').board
	assert.deepEqual([down[3], down[7], down[11], down[15]], [0, 2, 8, 4])
})

test('a slide that changes nothing is not a move', () => {
	const stuck = [2, 4, 2, 4, 4, 2, 4, 2, 2, 4, 2, 4, 4, 2, 4, 2]
	assert.equal(slide(stuck, 'left').moved, false)
	assert.equal(canMove(stuck), false)
	assert.equal(canMove(board), true)
})

test('a new tile lands on an empty cell', () => {
	const full = Array(16).fill(2)
	full[5] = 0
	assert.deepEqual(addTile(full, () => 0).filter((v) => v === 0).length, 0)
	assert.equal(addTile(full, () => 0)[5], 2)
})
