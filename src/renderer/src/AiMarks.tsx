import { useEffect, useState } from 'react'
import { listedFindings } from '../../shared/findings.ts'
import { watchKey } from '../../shared/inbox.ts'
import type { AiRun, PrAiReview } from '../../shared/types.ts'
import { aiMark, findingsText, runState, type RunElsewhere } from './runsElsewhere.ts'

export type AiReviews = ReadonlyMap<string, PrAiReview> // by watchKey

/** Every pull request's newest AI review, kept current while runs go. Read again when `refresh` changes. */
export function useAiReviews(refresh: unknown): AiReviews {
	const [reviews, setReviews] = useState<AiReviews>(new Map())
	useEffect(() => {
		let live = true
		let timer: number | null = null
		const load = (): void => {
			timer = null
			void window.review.prAiReviews().then((r) => live && r.ok && setReviews(new Map(r.value.map((x) => [x.pr, x]))))
		}
		load()
		// A run sends updates in bursts; one read covers those that arrive together.
		const off = window.review.onAiRunUpdate(() => (timer ??= window.setTimeout(load, 200)))
		return () => {
			live = false
			off()
			if (timer !== null) window.clearTimeout(timer)
		}
	}, [refresh])
	return reviews
}

/** Whether the AI is reviewing a pull request in a list, or has. Nothing when it hasn't. */
export function AiMark({ reviews, repo, number, head }: { reviews: AiReviews; repo: string; number: number; head: string | null }) {
	const r = reviews.get(watchKey({ repo, number }))
	if (!r) return null
	return (
		<span
			className={`pill small-pill ai-mark${r.ai.status === 'running' ? ' running' : ''}`}
			title={`AI review of ${r.headSha.slice(0, 7)}, started ${new Date(r.ai.at).toLocaleString()}${r.ai.status === 'partial' ? '. It did not cover everything' : ''}`}
		>
			{aiMark(r, head)}
		</span>
	)
}

/** Your AI reviews that ended while something else was on screen. Screen readers hear it when it happens, so it is not a live region. */
export function FinishedRuns({
	runs,
	onOpen,
	onDismiss,
}: {
	runs: Array<RunElsewhere>
	onOpen: (run: AiRun) => void
	onDismiss: () => void
}) {
	if (!runs.length) return null
	const [{ run, name }] = runs
	return (
		<div className="banner ended-runs">
			<span>
				{runs.length > 1
					? `${runs.length} AI reviews ended:`
					: run.status === 'failed'
						? `AI review of ${name} failed`
						: `AI review of ${name} finished: ${findingsText(listedFindings(run))}`}
			</span>
			<span className="spacer" />
			{runs.map((e) => (
				<button key={e.run.id} className="btn small" onClick={() => onOpen(e.run)}>
					{runs.length > 1 ? `${e.name} · ${runState(e.run)}` : 'Open'}
				</button>
			))}
			<button className="btn small ghost" onClick={onDismiss} aria-label="Dismiss" title="Dismiss">
				✕
			</button>
		</div>
	)
}
