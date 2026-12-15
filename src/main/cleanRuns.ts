import { findingRoots, findingState } from '../shared/findings.ts'
import type { AiRun, CleanRunOutcome, Finding, Review } from '../shared/types.ts'
import type { Activity, RawThread } from './activity.ts'
import { postedFindings } from './ai/authorAsk.ts'
import { resolveCommit } from './git.ts'
import { Mapper } from './linemap.ts'

// Blocking and should-fix, and what they were called on runs from before those levels.
const SERIOUS: ReadonlySet<string> = new Set(['blocking', 'should_fix', 'high', 'medium'])
const MAX_CLEAN_RUNS = 20 // per pull request, newest first

/** A finished run that raised nothing at blocking or should-fix: it said the change can merge (issue #446). */
export function isCleanRun(run: AiRun): boolean {
	return !run.fixture && run.status === 'completed' && !!run.finishedAt && !run.findings.some((f) => SERIOUS.has(f.severity))
}

/**
 * A merged pull request's clean run against what others found (issue #446): the newest clean run that someone
 * contradicted, else its last clean run, which held up. Null when it has no clean run.
 *
 * A review thread contradicts a run when it was started after the run finished, by someone other than the pull request's
 * author, on lines that were the same in the run's head and that changed before the merge (GitHub's "outdated"). A thread
 * that was there before the run doesn't: the reviewer is told about open threads and answers in them. A later run
 * contradicts it with a blocking or should-fix finding you accepted on lines that were the same in the clean run's head.
 *
 * `activity` is the pull request's discussion as read after the merge. Commits that aren't in the clone are skipped:
 * nothing is fetched here, and nothing is checked out or run.
 */
export async function cleanRunOutcome(x: {
	root: string
	reviews: Array<Review> // the pull request's snapshots
	runs: Record<string, Array<AiRun>> // by review id
	activity: Activity
	author: string | null // the pull request's
}): Promise<CleanRunOutcome | null> {
	const all = x.reviews
		.flatMap((review) => (x.runs[review.id] ?? []).filter((run) => !run.fixture && run.finishedAt).map((run) => ({ review, run })))
		.sort((a, b) => a.run.finishedAt!.localeCompare(b.run.finishedAt!))
	const clean = all
		.filter((o) => isCleanRun(o.run))
		.reverse()
		.slice(0, MAX_CLEAN_RUNS)
	if (!clean.length) return null
	const lastRun = all[all.length - 1].run

	const same = (a: string | null, b: string | null | undefined): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase()
	const first = (t: RawThread) => t.comments.find((c) => !c.pending)
	// Comments Review posted from a finding are the AI's own word, not someone catching what it missed.
	const fromFinding = new Set(postedFindings(x.reviews).flatMap((p) => p.keys))
	const threads = x.activity.threads.filter((t) => {
		const c = first(t)
		if (!c?.createdAt || same(c.author, x.author) || fromFinding.has(c.id) || (c.url && fromFinding.has(c.url))) return false
		return t.subject === 'line' && t.side !== 'old' && t.outdated && t.originalCommit !== null && t.originalLine !== null
	})
	const looked =
		x.activity.threads.some((t) => !!first(t)?.author && !same(first(t)!.author, x.author)) ||
		x.activity.reviews.some((r) => !!r.author && !same(r.author, x.author))

	const local = new Map<string, Promise<boolean>>()
	const isLocal = (sha: string): Promise<boolean> => {
		if (!local.has(sha))
			local.set(
				sha,
				resolveCommit(x.root, sha).then((r) => r === sha),
			)
		return local.get(sha)!
	}
	/** Whether lines of `from` are the same lines in `to`: the code one of them read is the code the other was about. */
	const sameLines = async (from: string, to: string, path: string, start: number, end: number): Promise<boolean> => {
		if (from === to) return true
		if (!(await isLocal(from)) || !(await isLocal(to))) return false
		const m = new Mapper(x.root, from, to)
		const move = await m.move(path)
		return move.path !== null && (await m.range(move, start, end)) !== null
	}
	const accepted = new Map<string, (f: Finding) => boolean>()
	const acceptedIn = (review: Review): ((f: Finding) => boolean) => {
		if (!accepted.has(review.id)) {
			const runs = x.runs[review.id] ?? []
			const roots = findingRoots(runs)
			const byId = new Map(runs.flatMap((r) => r.findings.map((f) => [f.id, f] as const)))
			accepted.set(review.id, (f) => findingState(review, roots, f, byId) === 'accepted')
		}
		return accepted.get(review.id)!
	}

	for (const { review, run } of clean) {
		const out = (miss: CleanRunOutcome['miss']): CleanRunOutcome => ({
			reviewId: review.id,
			runId: run.id,
			last: run === lastRun,
			looked: looked || miss !== null,
			miss,
		})
		for (const t of threads) {
			const c = first(t)!
			if (c.createdAt! <= run.finishedAt!) continue
			// A file the run was not given (too large, not reviewable) is not something it called fine.
			const given = run.coverage?.files.find((f) => f.fileKey === t.path)?.state
			if (given && given !== 'reviewed' && given !== 'carried') continue
			if (await sameLines(t.originalCommit!, run.headSha, t.path, t.originalStartLine ?? t.originalLine!, t.originalLine!))
				return out({
					by: c.bot ? 'bot' : same(c.author, x.activity.viewer) ? 'you' : 'person',
					what: `${t.path}:${t.originalLine}`,
					url: t.url ?? c.url,
				})
		}
		for (const later of all) {
			if (later.run === run || later.run.finishedAt! <= run.finishedAt!) continue
			for (const f of later.run.findings) {
				const a = f.anchor
				if (!SERIOUS.has(f.severity) || f.carried || a.side !== 'new' || !a.newPath || a.startLine === null) continue
				if (!acceptedIn(later.review)(f)) continue
				if (await sameLines(later.run.headSha, run.headSha, a.newPath, a.startLine, a.endLine ?? a.startLine))
					return out({ by: 'run', what: f.title, url: null })
			}
		}
	}
	return {
		reviewId: clean[0].review.id,
		runId: clean[0].run.id,
		last: clean[0].run === lastRun,
		looked,
		miss: null,
	}
}
