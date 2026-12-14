import { useEffect, useState, type CSSProperties } from 'react'
import { addTile, canMove, newBoard, SIZE, slide, type Board, type Direction } from '../../shared/merge.ts'

const GAME_KEY = 'review.merge.game'
const BEST_KEY = 'review.merge.best'
const KEYS: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

interface Game {
	board: Board
	score: number
}

function fresh(): Game {
	return { board: newBoard(), score: 0 }
}

/** The game left open last time, so closing the dialog to get back to the review doesn't lose it. */
function saved(): Game {
	try {
		const g = JSON.parse(localStorage.getItem(GAME_KEY) ?? 'null') as Game | null
		const ok = g && Array.isArray(g.board) && g.board.length === SIZE * SIZE && g.board.every(Number.isInteger)
		return ok && Number.isInteger(g.score) ? g : fresh()
	} catch {
		return fresh()
	}
}

export function remember(key: string, value: string): void {
	try {
		localStorage.setItem(key, value)
	} catch {
		// Not kept; the game still plays.
	}
}

/** Help › Play Merge: a small sliding-tile game for while an AI review runs. Arrow keys slide the tiles. */
export function Merge({ onClose }: { onClose(): void }) {
	const [game, setGame] = useState(saved)
	const [best, setBest] = useState(() => Number(localStorage.getItem(BEST_KEY)) || 0)
	const over = !canMove(game.board)

	useEffect(() => remember(GAME_KEY, JSON.stringify(game)), [game])
	useEffect(() => {
		if (game.score <= best) return
		setBest(game.score)
		remember(BEST_KEY, String(game.score))
	}, [game.score, best])

	useEffect(() => {
		// Capture, so the arrows and Escape don't also move the pull request list or leave the review underneath.
		function onKey(e: KeyboardEvent): void {
			const dir = KEYS[e.key]
			if (e.key !== 'Escape' && !dir) return
			e.preventDefault()
			e.stopPropagation()
			if (e.key === 'Escape') return onClose()
			setGame((g) => {
				const s = slide(g.board, dir)
				return s.moved ? { board: addTile(s.board), score: g.score + s.gained } : g
			})
		}
		window.addEventListener('keydown', onKey, true)
		return () => window.removeEventListener('keydown', onKey, true)
	}, [onClose])

	return (
		<div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
			<div className="modal merge-game" role="dialog" aria-modal="true" aria-labelledby="merge-title">
				<div className="modal-head">
					<h2 id="merge-title">Merge</h2>
					<span className="spacer" />
					<button className="btn small ghost" onClick={onClose} aria-label="Close">
						✕
					</button>
				</div>
				<div className="merge-body">
					<div className="merge-scores small">
						<span aria-live="polite">
							Score <strong>{game.score}</strong>
						</span>
						<span className="muted">Best {Math.max(best, game.score)}</span>
						<span className="spacer" />
						<button className="btn small" onClick={() => setGame(fresh())}>
							New game
						</button>
					</div>
					<div className="merge-board" role="grid" aria-label="Board">
						{Array.from({ length: SIZE }, (_, r) => (
							<div key={r} role="row" className="merge-row">
								{game.board.slice(r * SIZE, r * SIZE + SIZE).map((v, c) => (
									<div
										key={c}
										role="gridcell"
										className={v ? 'merge-tile' : 'merge-tile empty'}
										// Each doubling tints the tile a step further towards the accent colour.
										style={v ? ({ '--level': Math.log2(v) } as CSSProperties) : undefined}
										data-top={v >= 256 || undefined}
									>
										{v || ''}
									</div>
								))}
							</div>
						))}
					</div>
					<p className="small muted" aria-live="polite">
						{over ? 'No moves left. Start a new game to play again.' : 'Arrow keys slide the tiles. Equal tiles merge.'}
					</p>
				</div>
			</div>
		</div>
	)
}
