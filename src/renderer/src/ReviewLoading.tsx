// Left indent and width of each outlined code line, in percent; `add` and `del` lines sit on the diff's own tints.
const LINES: Array<[indent: number, width: number, kind?: 'add' | 'del']> = [
	[0, 34],
	[0, 22],
	[4, 46],
	[4, 38, 'del'],
	[4, 52, 'add'],
	[4, 41, 'add'],
	[8, 30],
	[8, 44],
	[4, 12],
	[0, 8],
	[0, 0],
	[0, 40],
	[4, 28],
	[4, 55, 'del'],
	[4, 48, 'add'],
	[8, 36],
	[8, 24],
	[4, 18],
	[0, 8],
	[0, 0],
	[0, 30],
	[4, 42],
	[4, 26],
	[0, 8],
]
const FILES = [62, 48, 74, 40, 56, 68, 44, 52, 36]

function Bone({ w, h }: { w: number | string; h?: number }) {
	return <i className="rl-bone" style={{ width: typeof w === 'number' ? `${w}%` : w, height: h }} />
}

/**
 * The review screen in outline, shown while a review opens. The one that was on screen is already hidden, so nothing
 * can be done to it by mistake. `files` and `side` are the open panels' widths (null: not open), so nothing moves when
 * the review arrives. `onCancel` is there for an open that can be cancelled.
 */
export function ReviewLoading(p: { label: string; files: number | null; side: number | null; onCancel?: () => void }) {
	return (
		<div className="review-loading">
			<div className="rl-bar" aria-hidden>
				<Bone w="min(420px, 45%)" h={14} />
				<Bone w="min(260px, 30%)" />
			</div>
			<div className="rl-cols">
				{p.files !== null && (
					<aside className="side left" style={{ width: p.files }} aria-hidden>
						{FILES.map((w, i) => (
							<div key={i} className="rl-row">
								<Bone w="12px" h={12} />
								<Bone w={w} />
							</div>
						))}
					</aside>
				)}
				<section className="center">
					<div className="rl-code" aria-hidden>
						{LINES.map(([indent, width, kind], i) => (
							<div key={i} className={`rl-line${kind ? ` ${kind}` : ''}`} style={{ paddingLeft: `calc(16px + ${indent}%)` }}>
								{width > 0 && <Bone w={width} />}
							</div>
						))}
					</div>
					<div className="rl-status" role="status">
						<span className="spinner" aria-hidden /> {p.label}
						{p.onCancel && (
							<button className="btn small" onClick={p.onCancel}>
								Cancel
							</button>
						)}
					</div>
				</section>
				{p.side !== null && (
					<aside className="side right" style={{ width: p.side }} aria-hidden>
						<div className="rl-row">
							<Bone w={22} />
							<Bone w={22} />
							<Bone w={22} />
						</div>
						<Bone w={100} h={84} />
						<Bone w={100} h={60} />
						<Bone w={100} h={72} />
					</aside>
				)}
			</div>
		</div>
	)
}
