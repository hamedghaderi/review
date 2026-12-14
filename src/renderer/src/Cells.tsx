import { useEffect, useRef, useState } from 'react'
import {
	deal,
	move,
	rank,
	red,
	runStart,
	settle,
	stuck,
	suit,
	valid,
	won,
	type Cells as Game,
	type From,
	type To,
} from '../../shared/cells.ts'
import { remember } from './Merge.tsx'

const GAME_KEY = 'review.cells.game'
const SUIT_NAMES = ['spades', 'hearts', 'diamonds', 'clubs']
// U+FE0E keeps each suit as text in the card's own colour, where some fonts would draw an emoji.
const SUIT_MARKS = ['♠︎', '♥︎', '♦︎', '♣︎']
const RANK_NAMES = ['Ace', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'Jack', 'Queen', 'King']

function cardName(card: number): string {
	return `${RANK_NAMES[rank(card)]} of ${SUIT_NAMES[suit(card)]}`
}

function face(card: number): string {
	const name = RANK_NAMES[rank(card)]
	return (name.length > 2 ? name[0] : name) + SUIT_MARKS[suit(card)]
}

function fresh(): Game {
	return settle(deal())
}

/** The game left open last time, so closing the dialog to get back to the review doesn't lose it. */
function saved(): Game {
	try {
		const g: unknown = JSON.parse(localStorage.getItem(GAME_KEY) ?? 'null')
		return valid(g) ? g : fresh()
	} catch {
		return fresh()
	}
}

/**
 * Help › Play Cells: a card solitaire for while an AI review runs. Click a card, then where it should go; a double
 * click sends a card home, or to a free cell when it can't go home yet.
 */
export function Cells({ onClose }: { onClose(): void }) {
	// Every position of this game, oldest first, so moves can be taken back. Only the last one is kept between openings.
	const [history, setHistory] = useState(() => [saved()])
	const [picked, setPicked] = useState<From | null>(null)
	const [refused, setRefused] = useState(false)
	const dialog = useRef<HTMLDivElement>(null)
	const game = history[history.length - 1]
	const home = game.home.reduce((a, b) => a + b, 0)

	useEffect(() => remember(GAME_KEY, JSON.stringify(game)), [game])
	// A card that moves takes the keyboard focus out of the page with it; bring it back into the game.
	useEffect(() => {
		if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus()
	}, [game])

	useEffect(() => {
		// Capture, so Escape doesn't also leave the review underneath.
		function onKey(e: KeyboardEvent): void {
			const undo = (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z'
			if (e.key !== 'Escape' && !undo) return
			e.preventDefault()
			e.stopPropagation()
			if (undo) takeBack()
			else if (picked) setPicked(null)
			else onClose()
		}
		window.addEventListener('keydown', onKey, true)
		return () => window.removeEventListener('keydown', onKey, true)
	}, [onClose, picked])

	function start(games: (h: Array<Game>) => Array<Game>): void {
		setHistory(games)
		setPicked(null)
		setRefused(false)
	}
	function takeBack(): void {
		start((h) => (h.length > 1 ? h.slice(0, -1) : h))
	}

	function play(from: From, to: To): boolean {
		const next = move(game, from, to)
		if (next) setHistory((h) => [...h, settle(next)])
		setPicked(null)
		setRefused(!next)
		return !!next
	}
	function pick(from: From): void {
		setPicked(from)
		setRefused(false)
	}
	function isPicked(from: From): boolean {
		if (!picked) return false
		if ('free' in from) return 'free' in picked && picked.free === from.free
		return 'column' in picked && picked.column === from.column && picked.index <= from.index
	}

	function clickFree(i: number): void {
		if (picked && !isPicked({ free: i }) && game.free[i] === null) play(picked, { free: i })
		else if (game.free[i] === null || isPicked({ free: i })) setPicked(null)
		else pick({ free: i })
	}
	function clickColumn(column: number): void {
		if (picked && !('column' in picked && picked.column === column)) play(picked, { column })
	}
	function clickCard(column: number, index: number): void {
		const here = picked && 'column' in picked && picked.column === column
		if (here && picked.index === index) setPicked(null)
		// A card that can't take what is picked is picked up itself, so a wrong first click costs nothing.
		else if (here || !picked || !play(picked, { column })) pick({ column, index })
	}
	function sendAway(from: From): void {
		const cell = game.free.indexOf(null)
		if (!play(from, 'home') && 'column' in from && cell >= 0) play(from, { free: cell })
	}

	const status = won(game)
		? 'Every card is home. Well played.'
		: stuck(game)
			? 'No moves left. Take a move back or start a new game.'
			: refused
				? 'That card can’t go there.'
				: picked
					? 'Now click where it should go. Escape puts it back.'
					: 'Click a card, then where it should go. Double-click sends a card home or to a free cell.'

	return (
		<div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
			<div ref={dialog} tabIndex={-1} className="modal cells-game" role="dialog" aria-modal="true" aria-labelledby="cells-title">
				<div className="modal-head">
					<h2 id="cells-title">Cells</h2>
					<span className="spacer" />
					<button className="btn small ghost" onClick={onClose} aria-label="Close">
						✕
					</button>
				</div>
				<div className="cells-body">
					<div className="cells-bar small">
						<span>
							Home <strong>{home}</strong> of 52
						</span>
						<span className="spacer" />
						<button className="btn small" onClick={takeBack} disabled={history.length < 2} title="Take back the last move (⌘Z or Ctrl+Z)">
							Undo
						</button>
						<button className="btn small" onClick={() => start(() => [fresh()])}>
							New game
						</button>
					</div>
					<div className="cells-row">
						{game.free.map((card, i) => (
							<button
								key={i}
								className={card === null ? 'cells-card slot' : 'cells-card'}
								data-red={(card !== null && red(card)) || undefined}
								data-picked={isPicked({ free: i }) || undefined}
								aria-pressed={card === null ? undefined : isPicked({ free: i })}
								aria-label={`Free cell ${i + 1}: ${card === null ? 'empty' : cardName(card)}`}
								onClick={() => clickFree(i)}
								onDoubleClick={() => card !== null && sendAway({ free: i })}
							>
								{card === null ? '' : face(card)}
							</button>
						))}
						{game.home.map((count, s) => (
							<button
								key={s}
								className={count ? 'cells-card' : 'cells-card slot'}
								data-red={red(s * 13) || undefined}
								aria-label={`Home for ${SUIT_NAMES[s]}: ${count ? cardName(s * 13 + count - 1) : 'empty'}`}
								onClick={() => picked && play(picked, 'home')}
							>
								{count ? face(s * 13 + count - 1) : SUIT_MARKS[s]}
							</button>
						))}
					</div>
					<div className="cells-row cells-columns">
						{game.columns.map((cards, column) => {
							const run = runStart(cards)
							return (
								// One handler for the whole column: clicks on the cards under a run, and the empty slot's click, which bubbles here.
								<div key={column} className="cells-column" onClick={() => clickColumn(column)}>
									{!cards.length && <button className="cells-card slot" aria-label={`Column ${column + 1}: empty`} />}
									{cards.map((card, index) =>
										index < run ? (
											<div key={card} className="cells-card" data-red={red(card) || undefined} aria-label={cardName(card)} role="img">
												{face(card)}
											</div>
										) : (
											<button
												key={card}
												className="cells-card"
												data-red={red(card) || undefined}
												data-picked={isPicked({ column, index }) || undefined}
												aria-pressed={isPicked({ column, index })}
												aria-label={`${cardName(card)}, column ${column + 1}`}
												onClick={(e) => {
													e.stopPropagation()
													clickCard(column, index)
												}}
												onDoubleClick={() => index === cards.length - 1 && sendAway({ column, index })}
											>
												{face(card)}
											</button>
										),
									)}
								</div>
							)
						})}
					</div>
					<p className="small muted" aria-live="polite">
						{status}
					</p>
				</div>
			</div>
		</div>
	)
}
