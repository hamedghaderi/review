import type {
	AiRun,
	Anchor,
	ChangeConclusion,
	PreparedReview,
	CommentDraft,
	Finding,
	FindingCategory,
	FindingDecision,
	FindingLevel,
	FindingVerification,
	Review,
	ReviewComment,
	Severity,
	SnapshotAi,
	TakenBackComment,
	TestPattern,
} from './types.ts'

export type FindingState = 'open' | 'accepted' | 'dismissed'

/** A review's short name, as notifications and the sidebar show it: "app#12", or the branch it reviews. */
export function reviewName(r: Pick<Review, 'pr' | 'headRef'> | undefined): string {
	return r?.pr ? `${r.pr.repo.split('/')[1]}#${r.pr.number}` : (r?.headRef ?? 'your branch')
}

/** How many findings a run lists: not those folded under another one or held back. */
export function listedFindings(run: AiRun): number {
	return run.findings.filter((f) => !f.mergedInto && !f.heldBack).length
}

/** How far a running run is: Queued, or its answered requests of all ("…" until those are known). */
export function runProgress(run: AiRun): string {
	if (run.queued) return 'Queued'
	const c = run.coverage
	return c.batchesTotal ? `${c.batchesDone + c.batchesFailed}/${c.batchesTotal}` : '…'
}

/** What the lists of snapshots show about a snapshot's AI reviews, from its stored runs. */
export function snapshotAi(runs: ReadonlyArray<AiRun>): SnapshotAi | null {
	for (const r of [...runs].reverse())
		if (r.status === 'running' || r.status === 'completed' || r.status === 'partial')
			return { status: r.status, at: r.startedAt, findings: listedFindings(r), progress: r.status === 'running' ? runProgress(r) : null }
	return null
}

/** Maps every finding id to the id of the earliest equivalent finding (following `repeatOf`). */
export function findingRoots(runs: Array<AiRun>): Map<string, string> {
	const byId = new Map<string, Finding>()
	for (const run of runs) for (const f of run.findings) byId.set(f.id, f)
	const roots = new Map<string, string>()
	for (const f of byId.values()) {
		let cur = f
		const seen = new Set<string>()
		while (cur.repeatOf && byId.has(cur.repeatOf) && !seen.has(cur.id)) {
			seen.add(cur.id)
			cur = byId.get(cur.repeatOf) as Finding
		}
		roots.set(f.id, cur.id)
	}
	return roots
}

export interface FindingLink {
	comment: ReviewComment | null
	draft: CommentDraft | null
}

/**
 * The comment or new draft created from this finding (or an equivalent one from another run). `carried`: the origin id
 * of the comment made from a carried finding in the earlier review, which came along as a plain comment.
 */
export function findingLink(
	review: Review,
	roots: Map<string, string>,
	finding: Pick<Finding, 'id' | 'anchor' | 'replyTo'>,
	carried: string | null = null,
): FindingLink | null {
	const root = roots.get(finding.id) ?? finding.id
	const sameRoot = (id: string | null): boolean => id !== null && (roots.get(id) ?? id) === root
	// An earlier comment already on GitHub still says it only on the same lines; raised again in its thread, the finding
	// is a reply to it, and anywhere else it needs a comment of its own, so neither counts as added (issue #373).
	const covers = (c: ReviewComment): boolean =>
		c.findingId === finding.id ||
		!(review.publication?.comments[c.id] || c.carried?.published) ||
		(!finding.replyTo && nearAnchor(c.anchor, finding.anchor))
	const comment =
		review.comments.find((c) => (sameRoot(c.findingId) || (carried !== null && (c.carried?.originId ?? c.id) === carried)) && covers(c)) ??
		null
	const draft = review.drafts.find((d) => d.commentId === null && sameRoot(d.findingId)) ?? null
	return comment || draft ? { comment, draft } : null
}

/**
 * Two places are on the same code: the same file and side, and lines at most 3 apart. A place with no lines (the whole
 * file) is only near another such place, so an outdated comment moved to its file covers nothing.
 */
export function nearAnchor(
	a: Pick<Anchor, 'fileKey' | 'side' | 'startLine' | 'endLine'>,
	b: Pick<Anchor, 'fileKey' | 'side' | 'startLine' | 'endLine'>,
): boolean {
	if (a.fileKey !== b.fileKey || a.side !== b.side) return false
	if (a.startLine === null || b.startLine === null) return a.startLine === b.startLine
	return a.startLine <= (b.endLine ?? b.startLine) + 3 && b.startLine <= (a.endLine ?? a.startLine) + 3
}

/** The finding and the earlier ones it repeats, newest first. */
function repeats(finding: Finding, byId: Map<string, Finding>): Array<Finding> {
	const out: Array<Finding> = []
	const seen = new Set<string>()
	for (let cur: Finding | undefined = finding; cur && !seen.has(cur.id); cur = cur.repeatOf ? byId.get(cur.repeatOf) : undefined) {
		seen.add(cur.id)
		out.push(cur)
	}
	return out
}

/**
 * The most specific decision on a finding: its own, then the one recorded on the finding it repeats. A carried finding,
 * or one matched to a finding of an earlier snapshot, falls back on the decision it had in the earlier review.
 */
export function findingDecision(review: Review, finding: Finding, byId: Map<string, Finding>): Omit<FindingDecision, 'history'> | null {
	for (const cur of repeats(finding, byId)) {
		const d = review.findingDecisions[cur.id] ?? cur.carried?.decision ?? cur.previous?.decision
		if (d?.status === 'dismissed' || d?.status === 'open') {
			const { history: _, ...rest } = d as FindingDecision
			return rest
		}
	}
	return null
}

/** Accepted = a linked comment/draft exists. Otherwise the most specific decision wins (see findingDecision). */
export function findingState(review: Review, roots: Map<string, string>, finding: Finding, byId: Map<string, Finding>): FindingState {
	if (findingLink(review, roots, finding, carriedComment(finding, byId))) return 'accepted'
	return findingDecision(review, finding, byId)?.status === 'dismissed' ? 'dismissed' : 'open'
}

function carriedComment(finding: Finding, byId: Map<string, Finding>): string | null {
	const earlier = repeats(finding, byId).find((f) => f.carried?.comment || f.previous?.comment)
	return earlier?.carried?.comment ?? earlier?.previous?.comment ?? null
}

/**
 * The review without the comments and drafts a finding was added as, so an added finding can still be dismissed (and
 * remembered by later runs) until it is on GitHub, with the comment it had for Restore to put back. Null when one of
 * them is already there: dismissing would leave it up.
 * shortcut: keeps the first comment's latest text only, not where it was moved to; enough unless one finding gets
 * several comments.
 */
export function takeBackFinding(
	review: Review,
	roots: Map<string, string>,
	finding: Finding,
	byId: Map<string, Finding>,
): { review: Review; comment: TakenBackComment | null } | null {
	const carried = carriedComment(finding, byId)
	let out = review
	let comment: TakenBackComment | null = null
	// Each pass removes what the link found, so this ends.
	for (let link = findingLink(out, roots, finding, carried); link; link = findingLink(out, roots, finding, carried)) {
		const c = link.comment
		if (c && (out.publication?.comments[c.id] || c.carried?.published)) return null
		if (c) {
			const edit = out.drafts.find((d) => d.commentId === c.id)
			comment ??= edit ? { body: edit.body, saved: false } : { body: c.body, saved: true }
			out = { ...out, comments: out.comments.filter((x) => x.id !== c.id), drafts: out.drafts.filter((d) => d.commentId !== c.id) }
		} else {
			comment ??= { body: link.draft!.body, saved: false }
			out = { ...out, drafts: out.drafts.filter((d) => d !== link!.draft) }
		}
	}
	return { review: out, comment: comment?.body.trim() ? comment : null }
}

/**
 * The snapshots of one pull request or branch once the findings `ids` are cleared for a fresh start: decisions on them
 * go, and so does a comment or draft made from one (and its copy carried into a later snapshot) unless it is already on
 * GitHub, which stays as a plain comment.
 */
export function withoutFindings(reviews: Array<Review>, ids: ReadonlySet<string>): Array<Review> {
	const from = (x: { findingId: string | null }): boolean => x.findingId !== null && ids.has(x.findingId)
	const origin = (c: ReviewComment): string => c.carried?.originId ?? c.id
	const origins = new Set(reviews.flatMap((r) => r.comments.filter(from).map(origin)))
	const unlink = <T extends { findingId: string | null }>(x: T): T => (from(x) ? { ...x, findingId: null } : x)
	return reviews.map((r) => {
		const sent = (c: ReviewComment): boolean => !!(r.publication?.comments[c.id] || c.carried?.published)
		const gone = new Set(r.comments.filter((c) => (from(c) || origins.has(origin(c))) && !sent(c)).map((c) => c.id))
		return {
			...r,
			comments: r.comments.filter((c) => !gone.has(c.id)).map(unlink),
			drafts: r.drafts.filter((d) => (d.commentId === null ? !from(d) : !gone.has(d.commentId))).map(unlink),
			findingDecisions: Object.fromEntries(Object.entries(r.findingDecisions).filter(([id]) => !ids.has(id))),
		}
	})
}

/** How each level is shown in the app and in posted comments. */
export const LEVEL_META: Record<Severity, { label: string; emoji: string; hint: string }> = {
	blocking: { label: 'Blocking', emoji: '🔴', hint: 'A real problem with a check that would prove it wrong. Should not merge as is.' },
	should_fix: { label: 'Should fix', emoji: '🟠', hint: 'A real problem that cannot be settled with one check.' },
	question: { label: 'Question', emoji: '❓', hint: 'Only a problem if an assumption holds; asks the author one question.' },
	suggestion: { label: 'Suggestion', emoji: '💡', hint: 'Not a defect: a simpler or safer way the author may ignore.' },
	nit: { label: 'Nit', emoji: '🟢', hint: 'Small and cheap to fix, no effect on behavior. Never holds up a merge.' },
	fyi: { label: 'FYI', emoji: 'ℹ️', hint: 'No change needed: context the author should know.' },
	pre_existing: { label: 'Pre-existing', emoji: '🟣', hint: 'An existing problem the change exposes.' },
	high: { label: 'High', emoji: '🔴', hint: 'Older run' },
	medium: { label: 'Medium', emoji: '🟠', hint: 'Older run' },
	low: { label: 'Low', emoji: '🟣', hint: 'Older run' },
}

export const SEVERITY_ORDER: Record<Severity, number> = {
	blocking: 0,
	high: 0,
	should_fix: 1,
	medium: 1,
	question: 2,
	suggestion: 3,
	nit: 4,
	fyi: 5,
	pre_existing: 6,
	low: 6,
}

export const CATEGORY_LABEL: Record<FindingCategory, string> = {
	bug: 'Bug',
	invariant: 'Broken invariant',
	security: 'Security',
	'error-handling': 'Error handling',
	performance: 'Performance',
	resilience: 'Resilience',
	'breaking-change': 'Breaking change',
	'file-split': 'File structure',
	'over-engineered': 'Over-engineered',
	'explained-not-fixed': 'Explained, not fixed',
	convention: 'Convention',
	'misleading-name': 'Misleading name or doc',
	'test-value': 'Test value',
	residue: 'Residue',
	drift: 'Base branch moved',
}

export const TEST_PATTERN_LABEL: Record<TestPattern, string> = {
	'no-assertion': 'Checks nothing',
	'self-computed-expectation': 'Expected value from the code under test',
	'mock-does-the-work': 'Mock does the work',
	'test-only-seam': 'Code only tests use',
	duplicate: 'Duplicate test',
	'misses-the-change': 'Misses the change',
	'wrong-reason-negative': 'Fails for another reason',
	'misleading-name': 'Name promises more',
	'implementation-coupled': 'Tests the implementation',
}

export const RESIDUE_LABEL = [
	'',
	'Comment repeats the code',
	'Docstring repeats the signature',
	'Guard that cannot fire',
	'Unused addition',
	'Left over from a chat or an earlier draft',
	'Re-implements an existing helper',
	'Test that cannot fail',
]

/** The label line on a posted comment: `🟠 <kbd>SHOULD FIX</kbd> <kbd>error handling</kbd>`. */
export function levelLine(f: Pick<Finding, 'severity' | 'category' | 'signature' | 'testPattern'>): string {
	const meta = LEVEL_META[f.severity]
	const topic =
		f.category === 'residue' && f.signature
			? RESIDUE_LABEL[f.signature]
			: f.category === 'test-value' && f.testPattern
				? TEST_PATTERN_LABEL[f.testPattern]
				: f.category
					? CATEGORY_LABEL[f.category]
					: null
	return [`${meta.emoji} <kbd>${meta.label.toUpperCase()}</kbd>`, topic ? `<kbd>${topic.toLowerCase()}</kbd>` : null]
		.filter(Boolean)
		.join(' ')
}

/**
 * The line an automatic review puts under the level label of every comment it posts. Its summary says AI wrote the
 * review, but comments are mostly read on their own (the Files tab, a thread, a notification), where they would
 * otherwise look typed by the person they're posted as. Plain text, so it reads the same on GitHub and in the app.
 */
export const autoMark = (model: string, prepared = false): string =>
	prepared ? `🤖 Written by AI (${model}).` : `🤖 Written by AI (${model}) and posted automatically.`
export const AUTO_MARK = /^🤖 Written by AI \(.+\)( and posted automatically)?\.$/u

/**
 * The comment text for an accepted finding: a level label line, `mark` (see autoMark) when an automatic review posts
 * it, the body as written (result first), a link to the
 * thread it follows up on, then the disproof for blocking findings and a collapsed background, which is what a
 * reviewer would post. "Why flagged" stays in the app.
 */
export function findingCommentBody(f: Finding, mark: string | null = null): string {
	if (f.body === undefined)
		return [`**${f.title}** (${f.severity})`, '', f.problem, '', `Consequence: ${f.consequence}`, '', `Suggestion: ${f.suggestion}`].join(
			'\n',
		)
	const parts = [levelLine(f), ...(mark ? [mark] : []), f.body]
	// A reply sits in the thread it follows up on, so it needs no link to it.
	if (f.raisedBefore?.url && !f.replyTo)
		parts.push(
			f.raisedBefore.original
				? `Follows up on [a thread on #${f.raisedBefore.original}](${f.raisedBefore.url}), which this pull request takes over.`
				: `Follows up on [an earlier thread](${f.raisedBefore.url}).`,
		)
	if (f.alsoAt?.length)
		parts.push(`**The same problem is also at:** ${f.alsoAt.map((x) => `\`${x.path}${x.line === null ? '' : `:${x.line}`}\``).join(', ')}`)
	if (f.disproof) parts.push(`**How to check this is wrong:** ${f.disproof}`)
	if (f.background) parts.push(`<details><summary>Background</summary>\n\n${f.background}\n\n</details>`)
	return parts.join('\n\n')
}

/** Where an anchor points, for text you paste elsewhere: `src/a.ts:12-14`, `src/a.ts:3 (old)`, or just the path. */
function anchorRef(a: Pick<Anchor, 'fileKey' | 'oldPath' | 'newPath' | 'side' | 'startLine' | 'endLine'>): string {
	const path = (a.side === 'old' && a.oldPath) || a.newPath || a.oldPath || a.fileKey
	if (a.side === null || a.startLine === null) return path
	const range = a.endLine === null || a.endLine === a.startLine ? `${a.startLine}` : `${a.startLine}-${a.endLine}`
	return `${path}:${range}${a.side === 'old' ? ' (old)' : ''}`
}

/** Findings as one Markdown document to copy out of the app (issue #340). */
export function findingsMarkdown(findings: Array<Finding>): string {
	const parts = ['# Findings']
	for (const f of findings) parts.push(`## ${f.title}\n\n\`${anchorRef(f.anchor)}\`\n\n${findingCommentBody(f)}`)
	return `${parts.join('\n\n')}\n`
}

/** Comments as one Markdown document to copy out of the app (issue #340). */
export function commentsMarkdown(comments: Array<Pick<ReviewComment, 'anchor' | 'body'>>): string {
	const parts = ['# Comments']
	for (const c of comments) parts.push(`## \`${anchorRef(c.anchor)}\`\n\n${c.body.trim()}`)
	return `${parts.join('\n\n')}\n`
}

/**
 * Adds a finished run's open findings at the chosen levels as comments, so they show in the code without accepting
 * them one by one. They stay local until published, and can be edited or deleted like any comment. Dismissed,
 * held-back and already added findings (also from earlier runs) are skipped, and so are findings folded under another
 * as the same problem and findings the double-check showed to be likely wrong. `hold` leaves more for a person (an
 * automatic review holds back findings whose text needs reading first). `commentIds` are the comments added.
 */
export function autoAddFindings(
	r: Review,
	run: AiRun,
	runs: Array<AiRun>,
	roots: Map<string, string>,
	levels: ReadonlyArray<FindingLevel>,
	hold: (f: Finding) => boolean = () => false,
	mark: (f: Finding) => string | null = () => null,
	// Add one held for you too (the reviewers still disagree about it, or it repeats a thread with nothing new), with the
	// reason shown on it to you: your run, or one you publish (Prepare). Not when nobody reads it before it is posted (issue #403).
	addHeld = true,
): { review: Review; added: number; commentIds: Array<string> } {
	const byId = new Map(runs.flatMap((x) => x.findings.map((f) => [f.id, f] as const)))
	let review = r
	const commentIds: Array<string> = []
	for (const f of run.findings) {
		if (f.heldBack || !(levels as ReadonlyArray<string>).includes(f.severity)) continue
		// Folded under another finding as the same problem: that one carries it.
		if (f.mergedInto) continue
		// The double-check showed it is likely wrong: leave it for a person to decide.
		if (f.verification?.verdict === 'wrong' && !f.verification.error) continue
		// Its reviewer withdrew it after talking with another (issue #403).
		if (f.debate?.outcome === 'withdrawn') continue
		// The reviewers still disagree, or it repeats an earlier thread and its reviewer found nothing new since: added
		// with that shown to you, unless nobody reads it before it is posted.
		if ((f.debate?.outcome === 'split' || f.repeat?.outcome === 'nothing-new') && !addHeld) continue
		if (findingState(review, roots, f, byId) !== 'open') continue
		if (hold(f)) continue
		const t = new Date().toISOString()
		const c: ReviewComment = {
			id: crypto.randomUUID(),
			anchor: f.anchor,
			body: findingCommentBody(f, mark(f)),
			createdAt: t,
			updatedAt: t,
			findingId: f.id,
			...(f.replyTo ? { replyTo: f.replyTo } : {}),
		}
		const findingDecisions = { ...review.findingDecisions }
		delete findingDecisions[f.id]
		review = { ...review, comments: [...review.comments, c], findingDecisions }
		commentIds.push(c.id)
	}
	return { review, added: commentIds.length, commentIds }
}

/**
 * Findings the previous finished run of the same snapshot raised that `run` did not raise again, where `run` checked
 * that rule on that file. Runs are not deterministic, so a re-run can miss what an earlier one saw (or report it so differently that
 * it isn't matched); these are worth a look before deciding. Dismissed, held-back and folded findings are left out.
 */
export function droppedFindings(
	run: AiRun,
	runs: Array<AiRun>,
	review: Review,
	roots: Map<string, string>,
): { from: AiRun; findings: Array<Finding> } | null {
	const finished = (r: AiRun): boolean => r.status === 'completed' || r.status === 'partial'
	if (!finished(run)) return null
	const at = runs.findIndex((r) => r.id === run.id)
	const from = runs
		.slice(0, Math.max(0, at))
		.reverse()
		.find((r) => finished(r) && r.baseSha === run.baseSha && r.headSha === run.headSha)
	if (!from) return null
	const reviewed = new Set(run.coverage.files.filter((f) => f.state === 'reviewed' || f.state === 'partial').map((f) => f.fileKey))
	const raised = new Set(run.findings.map((f) => roots.get(f.id) ?? f.id))
	const byId = new Map(runs.flatMap((r) => r.findings.map((f) => [f.id, f] as const)))
	const findings = from.findings.filter(
		(f) =>
			!f.heldBack &&
			!f.mergedInto &&
			reviewed.has(f.anchor.fileKey) &&
			ruleChecked(run, f) &&
			!raised.has(roots.get(f.id) ?? f.id) &&
			findingState(review, roots, f, byId) !== 'dismissed',
	)
	return findings.length ? { from, findings } : null
}

/**
 * Whether `run` asked this finding's rule about its file: a rule nobody owned, or a team member that was not given the
 * file, could not have raised it again. Runs before per-rule evaluation only say the file was reviewed.
 */
export function ruleChecked(run: AiRun, f: Pick<Finding, 'anchor' | 'category' | 'signature'>): boolean {
	const rule = f.category === 'residue' ? `residue-${f.signature}` : f.category
	if (!rule || !run.evaluation) return true
	// A rule several members check (everyone checks bugs) was asked if any of them had the file.
	const evs = run.evaluation.filter((x) => x.rule === rule)
	if (!evs.length) return false
	return evs.some((e) => {
		if (!e.checkedBy) return e.requests > 0
		const supplied = run.coverage.supplied
		const shared = !supplied.some((s) => s.memberId) // older team runs shared one set of requests
		return shared || supplied.some((s) => s.fileKey === f.anchor.fileKey && s.memberId === e.checkedBy)
	})
}

/** The double-check's verdict as it counts: a "holds" that cites lines the check never read is not settled. */
export function verdictOf(v: Pick<FindingVerification, 'verdict' | 'unread'>): FindingVerification['verdict'] {
	return v.verdict === 'holds' && v.unread?.length ? 'unsure' : v.verdict
}

/**
 * Whether the model that raised `f` also double-checked it: a single-model run, a team whose members share a model, or
 * Verify with the same model. Compared by model id, whatever the connection. A check that failed checked nothing.
 */
export function checkedBySameModel(
	run: Pick<AiRun, 'model' | 'team' | 'checker'>,
	f: Pick<Finding, 'memberId' | 'verification' | 'bySkeptic'>,
): boolean {
	const v = f.verification
	if (!v || v.error) return false
	const raiser =
		f.bySkeptic && run.checker ? run.checker.model : run.team ? run.team.members.find((m) => m.id === f.memberId)?.model : run.model
	return v.model === raiser
}

/** "cites src/cart.ts:88, which it never read", or two or more of them. */
export function unreadText(unread: Array<string>): string {
	const shown = unread.slice(0, 3)
	const list = unread.length > 3 ? `${shown.join(', ')} and ${unread.length - 3} more` : shown.join(shown.length === 2 ? ' and ' : ', ')
	return `cites ${list}, which it never read`
}

/** Where the blocking findings of a review stand, for the decision to approve or request changes. */
export interface BlockingSummary {
	added: number // added to the review as comments
	open: number // not decided yet
	openHolds: number // of those, the double-check says it holds
	openWrong: number // of those, the double-check says it is likely wrong
	dismissed: number
}

/**
 * Counts each blocking finding once, across runs (an equivalent finding from a later run is the same one, and its
 * newest version decides the double-check). Held-back and folded findings are not counted on their own.
 */
export function blockingSummary(review: Review, runs: Array<AiRun>, roots: Map<string, string>): BlockingSummary {
	const byId = new Map(runs.flatMap((r) => r.findings.map((f) => [f.id, f] as const)))
	const out: BlockingSummary = { added: 0, open: 0, openHolds: 0, openWrong: 0, dismissed: 0 }
	const seen = new Set<string>()
	for (const run of [...runs].reverse()) {
		for (const f of run.findings) {
			if (f.severity !== 'blocking' || f.heldBack || f.mergedInto) continue
			const root = roots.get(f.id) ?? f.id
			if (seen.has(root)) continue
			seen.add(root)
			const state = findingState(review, roots, f, byId)
			if (state === 'accepted') out.added++
			else if (state === 'dismissed') out.dismissed++
			else {
				out.open++
				if (f.verification && !f.verification.error) {
					if (verdictOf(f.verification) === 'holds') out.openHolds++
					if (verdictOf(f.verification) === 'wrong') out.openWrong++
				}
			}
		}
	}
	return out
}

/** How a run's findings compare with the earlier snapshot it was compared with (see FindingHistory). */
export interface HistoryCounts {
	fresh: number // raised for the first time
	present: number // raised there and here
	dismissed: number // raised there and here, and dismissed there or here
	fixed: number // probably fixed
	notSeen: number
}

/** Null when the run was not compared with an earlier snapshot. Held-back and folded findings are not counted. */
export function historyCounts(review: Review, run: AiRun, runs: Array<AiRun>, roots: Map<string, string>): HistoryCounts | null {
	if (!run.history) return null
	const byId = new Map(runs.flatMap((r) => r.findings.map((f) => [f.id, f] as const)))
	const out: HistoryCounts = { fresh: 0, present: 0, dismissed: 0, fixed: 0, notSeen: 0 }
	for (const f of run.findings) {
		if (f.heldBack || f.mergedInto) continue
		if (!f.previous) out.fresh++
		else if (findingState(review, roots, f, byId) === 'dismissed') out.dismissed++
		else out.present++
	}
	for (const g of run.history.gone) {
		if (g.state === 'fixed') out.fixed++
		else out.notSeen++
	}
	return out
}

export type SinceState = 'new' | 'present' | 'fixed' | 'not-seen'

/** A finding of `run` compared with the earlier snapshot: new, or still present. Null when the run was not compared. */
export function sinceState(run: AiRun, f: Finding): 'new' | 'present' | null {
	return run.history ? (f.previous ? 'present' : 'new') : null
}

/** The heads of the snapshots a finding was raised in, oldest first; `last` is the snapshot it was raised in last. */
export function findingTimeline(f: Finding, last: string): Array<string> {
	return [...(f.previous?.seen ?? []).map((s) => s.headSha), last]
}

/**
 * How many of a run's own findings cite lines their reviewer never read, by team member (null: a single model), and
 * how many double-checks did. Carried findings were raised by an earlier run and are left out.
 */
export function unreadSummary(run: AiRun): { findings: number; byMember: Map<string | null, number>; checks: number } {
	const byMember = new Map<string | null, number>()
	let findings = 0
	let checks = 0
	for (const f of run.findings) {
		if (f.carried) continue
		if (f.unread?.length) {
			findings++
			const m = f.memberId ?? null
			byMember.set(m, (byMember.get(m) ?? 0) + 1)
		}
		if (f.verification?.unread?.length) checks++
	}
	return { findings, byMember, checks }
}

/** Whether a run's members it didn't wait for were still reviewing in `before` and are all done in `after`. */
export function lateMembersDone(before: AiRun | undefined, after: AiRun): boolean {
	const reviewing = (r: AiRun | undefined) => !!r?.team?.members.some((m) => m.late && m.status === 'running')
	return after.status !== 'running' && reviewing(before) && !reviewing(after)
}

/** The run's late findings (see Finding.late) the conclusion didn't read; 0 when it was written for another run. */
export function lateUnread(conclusion: ChangeConclusion | null, run: AiRun | null): number {
	if (!conclusion?.findingIds || !run || conclusion.runId !== run.id) return 0
	const read = new Set(conclusion.findingIds)
	return run.findings.filter((f) => f.late && !f.mergedInto && !f.heldBack && !read.has(f.id)).length
}

/** "ready to approve", "would request changes, with 2 comments": a prepared automatic review in a few words. */
export function preparedLine(p: Pick<PreparedReview, 'event' | 'comments'>): string {
	const withComments = p.comments ? `, with ${p.comments} comment${p.comments === 1 ? '' : 's'}` : ''
	return p.event === 'APPROVE'
		? 'ready to approve'
		: p.event === 'REQUEST_CHANGES'
			? `would request changes${withComments}`
			: `would comment${withComments}`
}
