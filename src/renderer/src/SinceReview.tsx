import { rangeSummary, type RangeCommit, type SinceReview } from '../../shared/rangeDiff.ts'

const STATE_LABEL: Record<RangeCommit['state'], string> = { changed: 'Changed', new: 'New', dropped: 'Dropped', same: 'Unchanged' }

/**
 * "Force-pushed since your review: 2 changed, 1 new" in the target bar (issue #274), opening the list below. A fact about
 * the branch's history, so it stays quiet until you look (issue #357). Never posted.
 */
export function SinceReviewLabel({ since: s, open, onToggle }: { since: SinceReview; open: boolean; onToggle(): void }) {
	if (!s.rewritten) return null
	const range = `${s.from.slice(0, 7)} → ${s.to.slice(0, 7)}`
	if (s.error)
		return (
			<span className="agent-share fact fact-since nowrap" title={`${range}: ${s.error}`}>
				Force-pushed since your review
			</span>
		)
	if (!s.commits.length) return null
	const whole = s.squashed ? s.commits[0] : null
	if (whole?.state === 'same')
		return (
			<span
				className="agent-share fact fact-since nowrap"
				title={`${range}. The commits were squashed, so they can't be lined up. The whole change is the same as when you reviewed it.`}
			>
				Squashed since your review: same change
			</span>
		)
	if (whole && whole.state !== 'changed') return null // SinceRewrittenBanner says it: you need to act on it
	return (
		<button
			className={`btn small ghost fact-toggle fact fact-since${open ? ' on' : ''}`}
			aria-expanded={open}
			onClick={onToggle}
			title={`The branch was force-pushed since your review (${range}). Show what changed, without the base branch's commits.`}
		>
			{whole ? 'Squashed since your review: changed' : `Force-pushed since your review: ${rangeSummary(s.commits)}`}
		</button>
	)
}

/**
 * Squashed and rewritten too much to pair with what you reviewed: you have to review it again in full, so this one stays a
 * banner rather than a chip (issue #357).
 */
export function SinceRewrittenBanner({ since: s }: { since: SinceReview }) {
	const whole = s.rewritten && !s.error && s.squashed ? s.commits[0] : null
	if (!whole || whole.state === 'same' || whole.state === 'changed') return null
	return (
		<div className="banner" role="status">
			<span>
				<strong>Squashed and force-pushed since your review</strong> (
				<span className="mono">
					{s.from.slice(0, 7)} → {s.to.slice(0, 7)}
				</span>
				), and rewritten too much to pair with what you reviewed, so review it again in full.
			</span>
		</div>
	)
}

/** What the author changed since your review, each commit before and after lined up; a changed one opens its diff of the diff. */
export function SinceReviewList({ since: s, repoUrl }: { since: SinceReview; repoUrl: string | null }) {
	if (!s.rewritten || s.error || !s.commits.length) return null
	const range = (
		<span className="mono">
			{s.from.slice(0, 7)} → {s.to.slice(0, 7)}
		</span>
	)
	const same = s.commits.filter((c) => c.state === 'same')
	const rest = s.commits.filter((c) => c.state !== 'same')
	const whole = s.squashed ? s.commits[0] : null
	if (whole && whole.state !== 'changed') return null
	return (
		<div className="banner drift-banner since-review" role="region" aria-label="Changes since your review">
			<div className="drift-head">
				<span>
					{whole ? (
						<>
							<strong>Squashed and force-pushed since your review</strong> ({range}), so the commits can’t be lined up. The whole change,
							without what came from the base branch, changed:
						</>
					) : (
						<>
							<strong>Force-pushed since your review</strong> ({range}): {rangeSummary(s.commits)}. Commits from the base branch are left
							out.
						</>
					)}
				</span>
			</div>
			{whole && <InterDiff lines={whole.diff} />}
			{!whole && (
				<ul className="since-list small">
					{rest.map((c) => (
						<li key={`${c.old ?? ''}:${c.new ?? ''}`}>
							{c.state === 'changed' ? (
								<details>
									<summary>
										<CommitLine c={c} repoUrl={repoUrl} />
									</summary>
									<InterDiff lines={c.diff} />
								</details>
							) : (
								<CommitLine c={c} repoUrl={repoUrl} />
							)}
						</li>
					))}
					{same.length > 0 && (
						<li className="muted" title={same.map((c) => c.subject).join('\n')}>
							{same.length} unchanged commit{same.length === 1 ? '' : 's'}
						</li>
					)}
				</ul>
			)}
		</div>
	)
}

function CommitLine({ c, repoUrl }: { c: RangeCommit; repoUrl: string | null }) {
	const sha = c.new ?? c.old!
	return (
		<span>
			<span className={`since-state ${c.state}`}>{STATE_LABEL[c.state]}</span>{' '}
			<a className="mono" href={repoUrl ? `${repoUrl}/commit/${sha}` : undefined} target="_blank" rel="noreferrer">
				{sha.slice(0, 7)}
			</a>{' '}
			{c.subject}
		</span>
	)
}

/** A diff of the diff: the first column says what changed in the patch, the rest is the patch line itself. */
export function InterDiff({ lines }: { lines: Array<string> }) {
	return (
		<pre className="fixed-patch-hunk mono since-interdiff">
			{lines.map((l, i) => {
				const mark = l[0] ?? ' '
				const kind = mark === '+' ? 'add' : mark === '-' ? 'del' : mark === '@' || mark === '#' ? 'head' : 'ctx'
				return (
					<div key={i} className={`fixed-patch-line ${kind}`}>
						<span className="fixed-patch-sign">{kind === 'add' ? '+' : kind === 'del' ? '−' : ' '}</span>
						<span>{kind === 'head' ? l : l.slice(1)}</span>
					</div>
				)
			})}
		</pre>
	)
}
