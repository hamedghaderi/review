import { listedFindings, runProgress } from '../../shared/findings.ts'
import type { AiRun, PrAiReview, ReviewSummary, SnapshotAi } from '../../shared/types.ts'

/** A run on a review other than the one on screen, with its review's short name ("app#12"). */
export interface RunElsewhere {
	run: AiRun
	name: string
}

/**
 * The sidebar's list after a run update. Running and queued runs are listed; your finished runs stay until you open their
 * review or dismiss them; cancelled runs and finished automatic reviews (they notify on their own) leave. One entry per
 * review: a newer run replaces the one before. Commit runs belong to the commit view and are never listed.
 */
export function withRun(list: Array<RunElsewhere>, run: AiRun, name: string, shownId: string | null): Array<RunElsewhere> {
	const rest = list.filter((e) => e.run.id !== run.id && e.run.reviewId !== run.reviewId)
	const keep = list.filter((e) => e.run.id !== run.id)
	if (run.commitOf || run.reviewId === shownId) return keep
	if (run.status === 'running') return [...rest, { run, name }]
	if (run.auto || run.status === 'cancelled') return keep
	return [...rest, { run, name }]
}

/**
 * The review you are leaving: its running runs join the list (a queued run sends no update until it starts). One already
 * listed came from an update that arrived since, which is newer than the copy on screen.
 */
export function leftReview(list: Array<RunElsewhere>, runs: Array<AiRun>, name: string): Array<RunElsewhere> {
	return runs
		.filter((r) => r.status === 'running' && !list.some((e) => e.run.id === r.id))
		.reduce((l, r) => withRun(l, r, name, null), list)
}

/** What the sidebar says about the run: Queued, its progress, or how it ended. */
export function runState(run: AiRun): string {
	if (run.status === 'failed') return 'Failed'
	if (run.status !== 'running') {
		const n = listedFindings(run)
		return n ? `${n} found` : 'Done'
	}
	return runProgress(run)
}

/** A snapshot's AI review in the lists of snapshots. */
export function aiReviewLabel(ai: SnapshotAi): string {
	return ai.status === 'running' ? 'AI review running' : `AI review: ${ai.findings} finding${ai.findings === 1 ? '' : 's'}`
}

/** "no findings", "1 finding", "3 findings". */
export function findingsText(n: number): string {
	return `${n || 'no'} finding${n === 1 ? '' : 's'}`
}

/** The mark on a pull request in the lists. `head`: its head commit now (null: not known, so newer commits can't be told). */
export function aiMark({ ai, headSha }: PrAiReview, head: string | null): string {
	const older = head && head !== headSha ? ' · older commit' : ''
	if (ai.progress === 'Queued') return `AI queued${older}`
	if (ai.status === 'running') return `AI reviewing ${ai.progress}${older}`
	return `AI: ${findingsText(ai.findings)}${older}`
}

/** Runs of yours that ended while you were looking at something else, until you open their review or dismiss them. */
export function finishedElsewhere(list: ReadonlyArray<RunElsewhere>, dismissed: ReadonlySet<string>): Array<RunElsewhere> {
	return list.filter((e) => e.run.status !== 'running' && !dismissed.has(e.run.id))
}

export type SnapshotWithAi = ReviewSummary & { ai: SnapshotAi }

/**
 * The other snapshot of the same pull request or branch with the newest AI review (issue #482), for a snapshot that has
 * none itself: an update opens a new snapshot, and the review stays on the one it read.
 */
export function aiReviewElsewhere(
	snapshots: ReadonlyArray<ReviewSummary>,
	shownId: string,
	runs: ReadonlyArray<AiRun>,
): SnapshotWithAi | null {
	if (runs.some((r) => r.status !== 'failed' && r.status !== 'cancelled')) return null
	return snapshots.filter((s): s is SnapshotWithAi => s.id !== shownId && !!s.ai).sort((a, b) => b.ai.at.localeCompare(a.ai.at))[0] ?? null
}
