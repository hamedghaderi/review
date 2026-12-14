import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deal, move, runStart, settle, stuck, valid, won, type Cells } from '../src/shared/cells.ts'

// Spades 0–12, hearts 13–25, diamonds 26–38, clubs 39–51; the ace is the first of each.
const S = 0
const H = 13
const D = 26
const C = 39

/** A game with these columns and free cells; the cards not named count as home only where a test says so. */
function game(columns: Array<Array<number>>, free: Array<number | null> = [], home = [0, 0, 0, 0]): Cells {
	return {
		free: [...free, null, null, null, null].slice(0, 4),
		home,
		columns: [...columns, [], [], [], [], [], [], [], []].slice(0, 8),
	}
}

test('a deal is the whole deck, face up in eight columns', () => {
	const g = deal()
	assert.deepEqual(
		g.columns.map((c) => c.length),
		[7, 7, 7, 7, 6, 6, 6, 6],
	)
	assert.equal(valid(g), true)
})

test('a card goes on one a rank higher of the other colour', () => {
	const g = game([[S + 6], [H + 5], [C + 5], [H + 7]])
	assert.deepEqual(move(g, { column: 1, index: 0 }, { column: 0 })?.columns[0], [S + 6, H + 5])
	assert.equal(move(g, { column: 2, index: 0 }, { column: 0 }), null) // same colour
	assert.equal(move(g, { column: 3, index: 0 }, { column: 0 }), null) // higher rank
})

test('a run is as long as the empty free cells and columns allow', () => {
	const run = [S + 6, H + 5, S + 4, H + 3]
	const parked = [C + 9, C + 10, C + 11]
	const kings = Array.from({ length: 5 }, () => [D + 12])
	// One free cell left and no empty column: two cards move, three don't.
	const tight = game([run, [D + 5], [C + 6], ...kings], parked)
	assert.equal(move(tight, { column: 0, index: 1 }, { column: 2 }), null)
	assert.deepEqual(move(tight, { column: 0, index: 2 }, { column: 1 })?.columns[1], [D + 5, S + 4, H + 3])
	// An empty column doubles it, but not when it is the column the run is going to.
	const roomy = game([run, [D + 7], ...kings], parked)
	assert.deepEqual(move(roomy, { column: 0, index: 0 }, { column: 1 })?.columns[0], [])
	assert.equal(move(roomy, { column: 0, index: 0 }, { column: 7 }), null)
	assert.equal(runStart([D + 2, ...run]), 1)
})

test('a free cell holds one card and home takes each suit in order', () => {
	const g = game([[H + 1, S + 0], [S + 1]], [H + 0])
	assert.equal(move(g, { column: 0, index: 1 }, { free: 0 }), null)
	assert.deepEqual(move(g, { column: 0, index: 1 }, { free: 1 })?.free, [H + 0, S + 0, null, null])
	assert.equal(move(g, { column: 1, index: 0 }, 'home'), null) // the two before its ace
	assert.deepEqual(move(g, { free: 0 }, 'home')?.home, [0, 1, 0, 0])
})

test('settling sends home only what nothing could still need', () => {
	// Both aces and the two of spades go; the three of hearts stays, because a black two could still need it.
	const g = settle(
		game(
			[
				[H + 2, S + 1, S + 0],
				[C + 3, H + 0],
			],
			[],
			[0, 0, 1, 1],
		),
	)
	assert.deepEqual(g.home, [2, 1, 1, 1])
	assert.deepEqual(g.columns.slice(0, 2), [[H + 2], [C + 3]])
})

test('the game is stuck when no card can go anywhere, and won when every suit is home', () => {
	const tops = [S + 12, H + 12, D + 12, C + 12, S + 8, H + 8, D + 8, C + 8]
	const dead = game(
		tops.map((c) => [c]),
		[S + 5, H + 5, D + 5, C + 5],
	)
	assert.equal(stuck(dead), true)
	assert.equal(stuck({ ...dead, free: [S + 5, H + 5, D + 5, null] }), false)
	assert.equal(won(dead), false)
	assert.equal(won(game([], [], [13, 13, 13, 13])), true)
})

test('a saved game with a card missing or twice is refused', () => {
	const g = deal()
	assert.equal(valid({ ...g, free: [g.columns[0][0], null, null, null] }), false)
	assert.equal(valid({ ...g, home: [1, 0, 0, 0] }), false)
	assert.equal(valid({ ...g, columns: g.columns.slice(1) }), false)
	assert.equal(valid(null), false)
})
