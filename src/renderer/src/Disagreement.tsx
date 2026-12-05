import type { DebateTurn, FindingDebate } from '../../shared/types.ts'
import { RefText } from './RefText.tsx'

/**
 * Two reviewers of a run on opposite sides of a point (issue #403): one raised the finding, the other let it go. Shown
 * on the finding and, held for you, on the comment made from it: private, never posted.
 */

type Who = (memberId: string | null, model: string) => string

const CHIP: Record<FindingDebate['outcome'], string> = {
	split: 'Reviewers disagree · your call',
	kept: 'Kept after discussion',
	withdrawn: 'Withdrawn after discussion',
}

function summary(d: FindingDebate, finder: string, other: string): string {
	const rounds = Math.max(1, Math.ceil(d.turns.length / 2))
	if (!d.turns.length)
		return `${finder} raised it and ${other} let it go. They weren’t asked to talk it out: too many disagreements in one run.`
	if (d.outcome === 'kept') return `${other} had let it go, then agreed it stands.`
	if (d.outcome === 'withdrawn') return `${finder} agreed the answer it was given settles it.`
	return `${finder} says it still stands; ${other} says the answer in the thread settles it. Neither changed its mind after ${rounds === 1 ? 'one round' : `${rounds} rounds`}.`
}

function Side({ title, who, opening, turns }: { title: string; who: string; opening: string | null; turns: Array<DebateTurn> }) {
	return (
		<section className="disagree-side">
			<h5>
				{title} <span className="muted">· {who}</span>
			</h5>
			{opening && (
				<p className="disagree-opening">
					<RefText text={opening} />
				</p>
			)}
			<ol>
				{turns.map((t, i) => (
					<li key={i}>
						<span className={`stance ${t.error ? 'failed' : t.stance}`}>
							Round {i + 1} · {t.error ? 'no answer' : t.stance === 'holds' ? 'holds' : 'concedes'}
						</span>
						<RefText text={t.reason} />
					</li>
				))}
			</ol>
		</section>
	)
}

export function Disagreement({ d, who, private: mine = false }: { d: FindingDebate; who: Who; private?: boolean }) {
	const raised = d.turns.find((t) => t.side === 'finding')
	const against = d.turns.find((t) => t.side === 'agreement')
	const finder = raised ? who(raised.memberId, raised.model) : 'The reviewer that raised it'
	const other = against ? who(against.memberId, against.model) : 'another reviewer'
	const opening = d.agreement.replace(/^Let it go as a near miss: /, '')
	return (
		<details className={`disagree ${d.outcome}`} open={d.outcome === 'split'}>
			<summary>
				<span className={`disagree-chip ${d.outcome}`}>{CHIP[d.outcome]}</span>
				<span className="disagree-summary">{summary(d, finder, other)}</span>
			</summary>
			<div className="disagree-cols">
				<Side title="Posting it" who={finder} opening={null} turns={d.turns.filter((t) => t.side === 'finding')} />
				<Side title="Letting it go" who={other} opening={opening} turns={d.turns.filter((t) => t.side === 'agreement')} />
			</div>
			{mine && <p className="disagree-note muted small">Only you see this. It isn’t posted with the comment.</p>}
		</details>
	)
}
