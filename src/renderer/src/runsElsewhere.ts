import type { AiRun } from '../../shared/types.ts'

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
		const n = run.findings.filter((f) => !f.mergedInto && !f.heldBack).length
		return n ? `${n} found` : 'Done'
	}
	if (run.queued) return 'Queued'
	const c = run.coverage
	return c.batchesTotal ? `${c.batchesDone + c.batchesFailed}/${c.batchesTotal}` : '…'
}
