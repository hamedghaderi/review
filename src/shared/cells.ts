/**
 * Cells, the card game in Help › Play Cells: a solitaire where all 52 cards are dealt face up into eight columns, four
 * free cells each park one card, and the game is won when every suit is home, ace to king.
 * A card is a number 0–51: `suit * 13 + rank`, rank 0 is the ace.
 */

export interface Cells {
	/** The four free cells, null when empty. */
	free: Array<number | null>
	/** For each suit, how many of its cards are home. */
	home: Array<number>
	/** The eight columns; the last card of each is the one on top. */
	columns: Array<Array<number>>
}
/** The card in a free cell, or the cards of a column from `index` to its top. */
export type From = { free: number } | { column: number; index: number }
export type To = { free: number } | { column: number } | 'home'

export const SUITS = 4
export const RANKS = 13

export const rank = (card: number): number => card % RANKS
export const suit = (card: number): number => Math.floor(card / RANKS)
/** Suits are ordered spades, hearts, diamonds, clubs. */
export const red = (card: number): boolean => suit(card) === 1 || suit(card) === 2

/** In a column a card goes on one a rank higher of the other colour. */
function stacks(card: number, onto: number): boolean {
	return rank(card) === rank(onto) - 1 && red(card) !== red(onto)
}

/** Where the run on top of a column starts: the lowest index from which every card stacks on the one before it. */
export function runStart(column: Array<number>): number {
	let i = Math.max(0, column.length - 1)
	while (i > 0 && stacks(column[i], column[i - 1])) i--
	return i
}

/** A shuffled deck dealt across the columns. `random` returns [0, 1), like Math.random. */
export function deal(random: () => number = Math.random): Cells {
	const deck = Array.from({ length: SUITS * RANKS }, (_, i) => i)
	for (let i = deck.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1))
		;[deck[i], deck[j]] = [deck[j], deck[i]]
	}
	const columns: Array<Array<number>> = Array.from({ length: 8 }, () => [])
	deck.forEach((card, i) => columns[i % 8].push(card))
	return { free: [null, null, null, null], home: [0, 0, 0, 0], columns }
}

/** The game after the move, or null when the rules don't allow it. */
export function move(game: Cells, from: From, to: To): Cells | null {
	const free = game.free.slice()
	const home = game.home.slice()
	const columns = game.columns.map((c) => c.slice())
	const held = 'free' in from ? free[from.free] : null
	const cards = 'free' in from ? (held === null ? [] : [held]) : columns[from.column].slice(from.index)
	if (!cards.length || cards.some((c, i) => i > 0 && !stacks(c, cards[i - 1]))) return null

	if (to === 'home') {
		if (cards.length > 1 || home[suit(cards[0])] !== rank(cards[0])) return null
		home[suit(cards[0])]++
	} else if ('free' in to) {
		if (cards.length > 1 || free[to.free] !== null) return null
		free[to.free] = cards[0]
	} else {
		const target = columns[to.column]
		if ('column' in from && from.column === to.column) return null
		if (target.length && !stacks(cards[0], target[target.length - 1])) return null
		// Cards really move one at a time through the empty free cells and columns, so those limit how long a run can be.
		const emptyColumns = columns.filter((c, i) => !c.length && i !== to.column).length
		if (cards.length > (free.filter((c) => c === null).length + 1) * 2 ** emptyColumns) return null
		target.push(...cards)
	}
	if ('free' in from) free[from.free] = null
	else columns[from.column].length = from.index
	return { free, home, columns }
}

/** The single cards that can be picked up: each free cell's card and each column's top card. */
function tops(game: Cells): Array<From> {
	return [
		...game.free.flatMap((c, i) => (c === null ? [] : [{ free: i }])),
		...game.columns.flatMap((c, i) => (c.length ? [{ column: i, index: c.length - 1 }] : [])),
	]
}

function cardAt(game: Cells, from: From): number {
	return 'free' in from ? (game.free[from.free] as number) : game.columns[from.column][from.index]
}

/**
 * Sends home every card that is free to go and that nothing could still need to sit on: the cards of the other colour
 * below its rank are already home.
 */
export function settle(game: Cells): Cells {
	for (;;) {
		const from = tops(game).find((f) => {
			const card = cardAt(game, f)
			const next = game.home[suit(card)] === rank(card)
			return next && game.home.every((n, s) => red(s * RANKS) === red(card) || n >= rank(card))
		})
		const next = from && move(game, from, 'home')
		if (!next) return game
		game = next
	}
}

export function won(game: Cells): boolean {
	return game.home.every((n) => n === RANKS)
}

/** True when no card can go anywhere. With no room to spare only single cards move, so checking those is enough. */
export function stuck(game: Cells): boolean {
	const targets: Array<To> = ['home', ...game.free.map((_, i) => ({ free: i })), ...game.columns.map((_, i) => ({ column: i }))]
	return !tops(game).some((from) => targets.some((to) => move(game, from, to)))
}

/** Whether a saved game is a whole deck, each card in exactly one place. */
export function valid(value: unknown): value is Cells {
	const g = value as Cells | null
	if (!g || ![g.free, g.home, g.columns].every(Array.isArray)) return false
	if (g.free.length !== 4 || g.home.length !== SUITS || g.columns.length !== 8 || !g.columns.every(Array.isArray)) return false
	if (!g.home.every((n) => Number.isInteger(n) && n >= 0)) return false
	const cards = [
		...g.free.flatMap((c) => (c === null ? [] : [c])),
		...g.columns.flat(),
		...g.home.flatMap((n, s) => Array.from({ length: n }, (_, r) => s * RANKS + r)),
	]
	return cards.length === SUITS * RANKS && cards.sort((a, b) => a - b).every((c, i) => c === i)
}
