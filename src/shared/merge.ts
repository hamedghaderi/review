/**
 * Merge, the small game in Help › Play Merge: a 4×4 board where equal tiles that slide into each other merge into one
 * of twice the value. The board is 16 numbers, row by row, 0 for an empty cell.
 */

export type Board = Array<number>
export type Direction = 'left' | 'right' | 'up' | 'down'

export const SIZE = 4

/** The cells of each line in the order tiles slide towards: the first cell is the wall they move to. */
function lines(dir: Direction): Array<Array<number>> {
	const out: Array<Array<number>> = []
	for (let a = 0; a < SIZE; a++) {
		const line: Array<number> = []
		for (let b = 0; b < SIZE; b++) {
			const i = dir === 'left' ? b : dir === 'right' ? SIZE - 1 - b : b
			const j = dir === 'up' ? b : dir === 'down' ? SIZE - 1 - b : a
			line.push(dir === 'left' || dir === 'right' ? a * SIZE + i : j * SIZE + a)
		}
		out.push(line)
	}
	return out
}

/** Slides every tile towards `dir`; each tile merges at most once per move. `gained` is the sum of the merged tiles. */
export function slide(board: Board, dir: Direction): { board: Board; gained: number; moved: boolean } {
	const next = board.slice()
	let gained = 0
	for (const cells of lines(dir)) {
		const tiles = cells.map((c) => board[c]).filter((v) => v)
		const merged: Array<number> = []
		for (let k = 0; k < tiles.length; k++) {
			if (tiles[k] === tiles[k + 1]) {
				merged.push(tiles[k] * 2)
				gained += tiles[k] * 2
				k++
			} else merged.push(tiles[k])
		}
		cells.forEach((c, k) => (next[c] = merged[k] ?? 0))
	}
	return { board: next, gained, moved: next.some((v, i) => v !== board[i]) }
}

/** Puts a 2 (or, one time in ten, a 4) on a random empty cell. `random` returns [0, 1), like Math.random. */
export function addTile(board: Board, random: () => number = Math.random): Board {
	const empty = board.flatMap((v, i) => (v ? [] : [i]))
	if (!empty.length) return board
	const next = board.slice()
	next[empty[Math.floor(random() * empty.length)]] = random() < 0.9 ? 2 : 4
	return next
}

export function newBoard(random: () => number = Math.random): Board {
	return addTile(addTile(Array(SIZE * SIZE).fill(0), random), random)
}

/** False when no slide in any direction changes the board: the game is over. */
export function canMove(board: Board): boolean {
	return (['left', 'right', 'up', 'down'] as const).some((d) => slide(board, d).moved)
}
