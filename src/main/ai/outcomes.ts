import { basename } from 'node:path'
import { postedFindings } from './authorAsk.ts'
import { findingLink, findingRoots, findingState } from '../../shared/findings.ts'
import type {
	AiTextFeature,
	AiTextRow,
	AfterMergeItem,
	AfterMergeResult,
	AiCost,
	AiRun,
	CheckedBy,
	CleanMiss,
	CleanRow,
	Finding,
	FindingCategory,
	FindingDecision,
	JudgeRow,
	NearMissRow,
	NoteCheck,
	NoteFindingRef,
	NotePeriod,
	OutcomeCounts,
	OutcomeFilter,
	OutcomeGroup,
	OutcomeRow,
	OutcomeSummary,
	Review,
	ReviewerNote,
	RunMember,
	Severity,
} from '../../shared/types.ts'
import { FINDING_LEVELS } from '../../shared/types.ts'
import { modelMaker } from './catalog.ts'
import { notesKeyOf, type RepoState } from '../store.ts'
import { noteCovers, notesKeysFor, wideScope } from '../../shared/notes.ts'
import { mergeOutcomes, mergeScoreOutcomes } from '../../shared/mergeScore.ts'

export const MIN_DECIDED = 10
const AI_TEXT_ORDER: Array<AiTextFeature> = ['explain', 'conclusion', 'conclusion-answer', 'reply']

const DEFECTS: ReadonlySet<FindingCategory> = new Set([
	'bug',
	'invariant',
	'security',
	'error-handling',
	'breaking-change',
	'performance',
	'resilience',
	'drift',
])

export function outcomeGroup(category: FindingCategory | undefined): OutcomeGroup {
	return !category ? 'uncategorised' : DEFECTS.has(category) ? 'defect' : 'design'
}

interface Raiser {
	model: { key: string; label: string; detail: string | null }
	setup: { key: string; label: string; detail: string | null }
}

/** One finding as one run raised or carried it. */
interface Occurrence {
	finding: Finding
	run: AiRun
	review: Review
	raisers: Array<Raiser> // empty for carried and held-back findings: that run didn't raise it
}

/** A problem: every finding that is the same one, across re-runs, snapshots and team members. */
interface Problem {
	occurrences: Array<Occurrence>
	fixed: boolean
	after: Followed | null // what happened to its lines after its pull request merged
}

interface Followed {
	result: AfterMergeResult
	finding: Finding
	repo: string
	number: number
	mergedAt: string
}

const AFTER_RANK: Record<AfterMergeResult['state'], number> = { reverted: 3, changed: 2, untouched: 1, unknown: 0 }

type Decided = 'accepted' | 'auto' | 'undecided' | { dismissed: keyof OutcomeCounts['dismissed'] }

/** `skeptic`: the model picked for second looks, which is no member; it raises what it finds behind a near miss. */
function modelOf(run: AiRun, memberId: string | null | undefined, skeptic = false): Raiser['model'] {
	const c = skeptic ? run.checker : undefined
	if (c) return { key: `${c.connectionId}\u0000${c.model}`, label: c.model, detail: c.connectionLabel }
	const m = memberId ? run.team?.members.find((x) => x.id === memberId) : undefined
	const connectionId = m?.connectionId ?? run.connectionId ?? run.provider
	const model = m?.model ?? run.model
	return { key: `${connectionId}\u0000${model}`, label: model, detail: m?.connectionLabel ?? run.connectionLabel ?? run.providerLabel }
}

function setupOf(run: AiRun, model: Raiser['model']): Raiser['setup'] {
	return run.team ? { key: `team:${run.team.id}`, label: run.team.name, detail: 'Team' } : { ...model, key: `model:${model.key}` }
}

/** Whether the model that checked is the raiser's own, another from the same maker, or another maker's. */
function checkedBy(
	run: AiRun,
	raiserId: string | null | undefined,
	check: { model: string; memberId?: string | null },
	bySkeptic = false, // the finding was raised by the model picked for second looks
): CheckedBy {
	const member = (id: string | null | undefined): RunMember | undefined => (id ? run.team?.members.find((x) => x.id === id) : undefined)
	const raiser = member(raiserId)
	const raised = (bySkeptic ? run.checker?.model : undefined) ?? raiser?.model ?? run.model
	if (raised === check.model) return 'same-model'
	const checkerMaker = modelMaker(member(check.memberId)?.provider ?? run.provider, check.model)
	return modelMaker(raiser?.provider ?? run.provider, raised) === checkerMaker ? 'same-maker' : 'other-maker'
}

/** Who raised it: the member (or model) that reported it, and every other member that reported the same problem. */
function raisersOf(run: AiRun, f: Finding): Array<Raiser> {
	if (f.carried || f.heldBack) return []
	return [f.memberId ?? null, ...(f.alsoBy ?? [])].map((id, i) => {
		const model = modelOf(run, id, i === 0 && f.bySkeptic)
		return { model, setup: setupOf(run, model) }
	})
}

function since(period: OutcomeFilter['period'], now: Date): number {
	if (period === 'all') return -Infinity
	const d = new Date(now)
	if (period === '30d') d.setDate(d.getDate() - 30)
	else d.setMonth(d.getMonth() - 12)
	return d.getTime()
}

export function repoLabel(s: RepoState): string {
	return s.githubRepo ?? s.githubResolved ?? basename(s.root)
}

/** Groups each repository's findings into problems (findings are linked within a repository only). */
function problemsOf(s: RepoState): Array<Problem> {
	const parent = new Map<string, string>()
	const find = (id: string): string => {
		let root = id
		while (parent.has(root) && parent.get(root) !== root) root = parent.get(root)!
		parent.set(id, root)
		return root
	}
	const union = (a: string, b: string): void => {
		const ra = find(a)
		const rb = find(b)
		if (ra !== rb) parent.set(rb, ra)
	}
	const occurrences: Array<Occurrence> = []
	const gone: Array<{ id: string; fixed: boolean }> = []
	for (const [reviewId, runs] of Object.entries(s.aiRuns)) {
		const review = s.reviews[reviewId]
		if (!review) continue
		for (const run of runs) {
			if (run.fixture) continue
			for (const f of run.findings) {
				find(f.id)
				if (f.repeatOf) union(f.repeatOf, f.id)
				if (f.previous) union(f.previous.findingId, f.id)
				if (f.mergedInto) union(f.mergedInto, f.id)
				occurrences.push({ finding: f, run, review, raisers: raisersOf(run, f) })
			}
			for (const g of run.history?.gone ?? []) {
				// Asking whether it is still there settles it either way: "wrong" means it is gone.
				const checked = g.check && !g.check.error ? g.check.verdict : null
				gone.push({ id: g.finding.id, fixed: checked === 'wrong' || (g.state === 'fixed' && checked !== 'holds') })
			}
		}
	}
	const followed = new Map<string, Omit<Followed, 'finding'>>()
	for (const [number, m] of Object.entries(s.merged ?? {}))
		for (const [id, result] of Object.entries(m?.findings ?? {}))
			followed.set(id, { result, repo: m!.repo, number: Number(number), mergedAt: m!.mergedAt })
	const byRoot = new Map<string, Problem>()
	for (const o of occurrences) {
		const root = find(o.finding.id)
		const p = byRoot.get(root) ?? { occurrences: [], fixed: false, after: null }
		p.occurrences.push(o)
		const f = followed.get(o.finding.id)
		if (f && (!p.after || AFTER_RANK[f.result.state] > AFTER_RANK[p.after.result.state])) p.after = { ...f, finding: o.finding }
		byRoot.set(root, p)
	}
	for (const g of gone) {
		const p = byRoot.get(find(g.id))
		if (p && g.fixed) p.fixed = true
	}
	return [...byRoot.values()]
}

/**
 * Accepted when any of its findings became a comment you kept; otherwise your newest decision on any of them. A
 * problem only an automatic review added is counted apart: nobody decided it.
 */
function decided(p: Problem, roots: Map<string, Map<string, string>>, byId: Map<string, Map<string, Finding>>): Decided {
	const accepted = p.occurrences.filter(
		(o) => findingState(o.review, roots.get(o.review.id)!, o.finding, byId.get(o.review.id)!) === 'accepted',
	)
	if (accepted.length) return accepted.every((o) => o.run.auto) ? 'auto' : 'accepted'
	let newest: Omit<FindingDecision, 'history'> | null = null
	for (const o of p.occurrences)
		for (const d of [o.review.findingDecisions[o.finding.id], o.finding.carried?.decision, o.finding.previous?.decision])
			if (d && d.status !== 'accepted' && (!newest || d.decidedAt > newest.decidedAt)) newest = d
	return newest?.status === 'dismissed' ? { dismissed: newest.reason ?? 'unspecified' } : 'undecided'
}

/**
 * Whether you asked the AI about the problem before you first decided on it (issue #425). The first decision is the
 * earliest dismissal or other decision on any of its findings, or the comment made from one.
 * shortcut: a draft not yet saved as a comment has only its last-edit time, so a question asked after accepting but
 * before that edit counts; drafts are short-lived, revisit if the counts look high.
 */
function askedFirst(p: Problem, roots: Map<string, Map<string, string>>): boolean {
	const times: Array<string> = []
	for (const o of p.occurrences) {
		for (const d of [o.review.findingDecisions[o.finding.id], o.finding.carried?.decision, o.finding.previous?.decision])
			for (const x of [...((d as FindingDecision | undefined)?.history ?? []), ...(d ? [d] : [])])
				if (x.status !== 'open') times.push(x.decidedAt)
		const link = findingLink(o.review, roots.get(o.review.id)!, o.finding)
		const made = link?.comment?.createdAt ?? link?.draft?.updatedAt
		if (made) times.push(made)
	}
	const first = times.sort()[0]
	return p.occurrences.some((o) => o.finding.thread?.some((m) => m.role === 'you' && (!first || m.at < first)))
}

// Most severe first, like the findings list; levels from before FINDING_LEVELS (high, medium, low) go last.
const levelOrder = (l: Severity): number => {
	const i = (FINDING_LEVELS as ReadonlyArray<string>).indexOf(l)
	return i === -1 ? FINDING_LEVELS.length : i
}

function emptyCounts(): OutcomeCounts {
	return {
		raised: 0,
		accepted: 0,
		dismissed: { wrong: 0, 'not-worth-it': 0, 'handled-elsewhere': 0, intended: 0, unspecified: 0 },
		undecided: 0,
		auto: 0,
		fixed: 0,
		checked: 0,
		likelyWrong: 0,
		askedFirst: 0,
		posted: 0,
		authorAsked: 0,
		reproduced: 0,
		followed: 0,
		reverted: 0,
		changedAfterMerge: 0,
	}
}

function addCost(a: AiCost | null, b: AiCost | null | undefined): AiCost {
	const base = a ?? { usd: 0, estimated: false, unpriced: false }
	// A run from before prices has no cost: what it cost is unknown, never zero.
	if (!b) return { ...base, unpriced: true }
	return { usd: base.usd + b.usd, estimated: base.estimated || b.estimated, unpriced: base.unpriced || b.unpriced }
}

/** How many problems were accepted, dismissed, fixed and so on, for each model, setup and rule, from stored runs. */
export function summarizeOutcomes(
	repos: Array<RepoState>,
	filter: OutcomeFilter,
	now = new Date(),
	notes: Record<string, Array<ReviewerNote>> = {},
): OutcomeSummary {
	const from = since(filter.period, now)
	const runMatches = (s: RepoState, run: AiRun): boolean =>
		!run.fixture &&
		(filter.repoId === null || s.repoId === filter.repoId) &&
		(filter.promptVersion === null || run.promptVersion === filter.promptVersion) &&
		Date.parse(run.startedAt) >= from

	const total = emptyCounts()
	const rows = {
		models: new Map<string, OutcomeRow>(),
		setups: new Map<string, OutcomeRow>(),
		rules: new Map<string, OutcomeRow & { group: OutcomeGroup }>(),
		groups: new Map<string, OutcomeRow & { group: OutcomeGroup }>(),
		levels: new Map<string, OutcomeRow & { level: Severity }>(),
	}
	const row = <R extends OutcomeRow>(map: Map<string, R>, r: Omit<R, 'counts' | 'cost'>): R => {
		let out = map.get(r.key)
		if (!out) map.set(r.key, (out = { ...r, counts: emptyCounts(), cost: null } as R))
		return out
	}
	const allModels = new Map<string, { key: string; label: string; detail: string | null }>()
	const versions = new Map<string, string>() // version → newest run with it
	const repoList: OutcomeSummary['repos'] = []
	const afterMerge: Array<AfterMergeItem> = []
	let followedAt: string | null = null
	let cost: AiCost | null = null
	const judge = new Map<string, JudgeRow>()
	const nearMiss = new Map<CheckedBy, NearMissRow>()
	const cleanRows = new Map<string, CleanRow>()
	const cleanMisses: Array<CleanMiss & { at: string }> = []

	for (const s of repos) {
		const runs = Object.values(s.aiRuns)
			.flat()
			.filter((r) => !r.fixture)
		if (!runs.length) continue
		repoList.push({ id: s.repoId, label: repoLabel(s) })
		if (s.followedAt && (filter.repoId === null || s.repoId === filter.repoId) && s.followedAt > (followedAt ?? ''))
			followedAt = s.followedAt
		for (const run of runs) {
			if (run.startedAt > (versions.get(run.promptVersion) ?? '')) versions.set(run.promptVersion, run.startedAt)
			for (const m of run.team?.members ?? [null]) {
				const model = modelOf(run, m?.id)
				allModels.set(model.key, model)
			}
			if (run.checker) {
				const model = modelOf(run, null, true)
				allModels.set(model.key, model)
			}
		}

		// Cost: every matching run, with or without findings, booked to its models and setup.
		if (filter.group === null)
			for (const run of runs) {
				if (!runMatches(s, run)) continue
				for (const m of run.team?.members ?? [null]) {
					const model = modelOf(run, m?.id)
					if (filter.model !== null && model.key !== filter.model) continue
					const c = m ? m.cost : run.cost
					const mr = row(rows.models, model)
					mr.cost = addCost(mr.cost, c)
					const sr = row(rows.setups, setupOf(run, model))
					sr.cost = addCost(sr.cost, c)
					cost = addCost(cost, c)
				}
			}

		// Clean runs on merged pull requests (issue #446): one per pull request, booked to the setup that ran.
		for (const [number, m] of Object.entries(s.merged ?? {})) {
			const c = m?.clean
			const run = c ? s.aiRuns[c.reviewId]?.find((r) => r.id === c.runId) : undefined
			if (!m || !c || !run || !runMatches(s, run)) continue
			const models = (run.team?.members ?? [null]).map((member) => modelOf(run, member?.id))
			if (filter.model !== null && !models.some((model) => model.key === filter.model)) continue
			const setup = setupOf(run, models[0])
			let r = cleanRows.get(setup.key)
			if (!r)
				cleanRows.set(setup.key, (r = { ...setup, prs: 0, looked: 0, heldUp: 0, missed: { you: 0, person: 0, bot: 0, run: 0, revert: 0 } }))
			r.prs++
			if (c.looked) r.looked++
			if (c.miss) r.missed[c.miss.by]++
			else if (c.looked) r.heldUp++
			if (c.miss) cleanMisses.push({ repo: m.repo, number: Number(number), title: m.title, setup: setup.label, ...c.miss, at: m.mergedAt })
		}

		const roots = new Map<string, Map<string, string>>()
		const byId = new Map<string, Map<string, Finding>>()
		for (const [reviewId, rs] of Object.entries(s.aiRuns)) {
			roots.set(reviewId, findingRoots(rs))
			byId.set(reviewId, new Map(rs.flatMap((r) => r.findings.map((f) => [f.id, f] as const))))
		}

		const reviews = Object.values(s.reviews)
		const posted = new Set(postedFindings(reviews).map((p) => p.findingId))
		const authorAsked = new Set(reviews.flatMap((r) => Object.values(r.authorAsks ?? {}).flatMap((a) => (a.asked ? [a.findingId] : []))))

		const stateOf = new Map<Finding, Decided>() // every finding's problem, whatever the filters below leave out
		for (const p of problemsOf(s)) {
			const state = decided(p, roots, byId)
			for (const o of p.occurrences) stateOf.set(o.finding, state)
			const raised = p.occurrences.flatMap((o) =>
				runMatches(s, o.run) ? o.raisers.filter((r) => filter.model === null || r.model.key === filter.model) : [],
			)
			if (!raised.length) continue
			// The rule is the lead's: the finding others were folded under, else the first raised.
			const lead = p.occurrences.find((o) => o.raisers.length && !o.finding.mergedInto) ?? p.occurrences.find((o) => o.raisers.length)!
			const group = outcomeGroup(lead.finding.category)
			if (filter.group !== null && group !== filter.group) continue

			const checkedIn = [...p.occurrences]
				.sort((a, b) => b.run.startedAt.localeCompare(a.run.startedAt))
				.find((o) => o.finding.verification && !o.finding.verification.error)
			const verified = checkedIn?.finding.verification
			const asked = (state === 'accepted' || typeof state === 'object') && askedFirst(p, roots)
			const isPosted = p.occurrences.some((o) => posted.has(o.finding.id))
			const authorAsks = isPosted && p.occurrences.some((o) => authorAsked.has(o.finding.id))
			const add = (c: OutcomeCounts): void => {
				c.raised++
				if (asked) c.askedFirst++
				if (isPosted) c.posted++
				if (authorAsks) c.authorAsked++
				if (state === 'accepted') c.accepted++
				else if (state === 'auto') c.auto++
				else if (state === 'undecided') c.undecided++
				else c.dismissed[state.dismissed]++
				if (p.fixed) c.fixed++
				if (verified) c.checked++
				if (verified?.verdict === 'wrong') c.likelyWrong++
				if (p.occurrences.some((o) => o.finding.reproducer?.code && !o.finding.reproducer.error)) c.reproduced++
				const after = p.after?.result.state
				if (after && after !== 'unknown') c.followed++
				if (after === 'reverted') c.reverted++
				if (after === 'changed') c.changedAfterMerge++
			}
			add(total)
			// Only your decision counts as the answer: "probably fixed" and automatic reviews are themselves the AI's call.
			const yours = state === 'accepted' ? 'real' : typeof state === 'object' && state.dismissed === 'wrong' ? 'wrong' : null
			if (checkedIn && verified && yours) {
				const by = checkedBy(checkedIn.run, checkedIn.finding.memberId, verified, checkedIn.finding.bySkeptic)
				const rowKey = `${verified.model}\u0000${by}`
				let j = judge.get(rowKey)
				if (!j) {
					const cell = () => ({ real: 0, wrong: 0 })
					judge.set(rowKey, (j = { model: verified.model, by, cells: { holds: cell(), unsure: cell(), wrong: cell() } }))
				}
				j.cells[verified.verdict][yours]++
			}
			for (const key of new Set(raised.map((r) => r.model.key)))
				add(row(rows.models, raised.find((r) => r.model.key === key)!.model).counts)
			for (const key of new Set(raised.map((r) => r.setup.key)))
				add(row(rows.setups, raised.find((r) => r.setup.key === key)!.setup).counts)
			const category = lead.finding.category
			add(row(rows.rules, { key: category ?? 'uncategorised', label: category ?? 'uncategorised', detail: null, group }).counts)
			add(row(rows.groups, { key: group, label: group, detail: null, group }).counts)
			const level = lead.finding.severity
			add(row(rows.levels, { key: level, label: level, detail: null, level }).counts)
			const a = p.after
			if (a?.result.commit && (a.result.state === 'reverted' || a.result.state === 'changed'))
				afterMerge.push({
					repo: a.repo,
					number: a.number,
					title: a.finding.title,
					category: lead.finding.category ?? null,
					state: a.result.state,
					commit: a.result.commit,
					days: Math.max(0, Math.floor((Date.parse(a.result.commit.at) - Date.parse(a.mergedAt)) / 86_400_000)),
				})
		}

		// The near-miss check (issue #435). Only correctness rules are checked, so another group has none; the model
		// filter is the reviewer whose "this is fine" was checked, as it is the raiser's everywhere else.
		if (filter.group === null || filter.group === 'defect')
			for (const run of runs) {
				if (!runMatches(s, run)) continue
				for (const e of run.evaluation ?? []) {
					if (filter.model !== null && modelOf(run, e.checkedBy).key !== filter.model) continue
					for (const { check } of e.nearMisses) {
						if (!check) continue
						const by = checkedBy(run, e.checkedBy, check)
						let r = nearMiss.get(by)
						if (!r) nearMiss.set(by, (r = { by, safe: 0, unsure: 0, problem: 0, accepted: 0, wrong: 0, failed: 0 }))
						if (check.error) {
							r.failed++
							continue
						}
						r[check.verdict]++
						const found = check.verdict === 'problem' ? run.findings.find((f) => f.id === check.findingId) : undefined
						const state = found && stateOf.get(found)
						if (state === 'accepted') r.accepted++
						else if (typeof state === 'object' && state.dismissed === 'wrong') r.wrong++
					}
				}
			}
	}

	// The AI's other text (issue #289): by feature and model. Prompt versions and kinds of finding don't apply to it.
	const aiText = new Map<string, AiTextRow>()
	const flagNotes = new Map<string, Array<{ at: string; note: string }>>() // by row key
	for (const s of repos) {
		if (!s.aiText?.length) continue
		if (!repoList.some((r) => r.id === s.repoId)) repoList.push({ id: s.repoId, label: repoLabel(s) })
		for (const t of s.aiText) {
			const model = { key: `${t.connectionId}\u0000${t.model}`, label: t.model, detail: t.connectionLabel }
			if (!allModels.has(model.key)) allModels.set(model.key, model)
			if ((filter.repoId !== null && s.repoId !== filter.repoId) || (filter.model !== null && model.key !== filter.model)) continue
			if (Date.parse(t.at) < from) continue
			const key = `${t.feature}\u0000${model.key}`
			let r = aiText.get(key)
			if (!r) {
				r = {
					feature: t.feature,
					...model,
					counts: { made: 0, asDrafted: 0, light: 0, rewrite: 0, flagged: 0, cited: 0, brokenRefs: 0 },
					notes: [],
				}
				aiText.set(key, r)
			}
			r.counts.made++
			if (t.sent?.fate === 'as-drafted') r.counts.asDrafted++
			else if (t.sent?.fate === 'light') r.counts.light++
			else if (t.sent?.fate === 'rewrite') r.counts.rewrite++
			if (t.citations) {
				r.counts.cited += t.citations.checked
				r.counts.brokenRefs += t.citations.broken
			}
			if (t.flagged) {
				r.counts.flagged++
				if (t.flagged.note) flagNotes.set(key, [...(flagNotes.get(key) ?? []), { at: t.flagged.at, note: t.flagged.note }])
			}
		}
	}

	const sorted = <R extends OutcomeRow>(map: Map<string, R>): Array<R> =>
		[...map.values()].filter((r) => r.counts.raised > 0 || r.cost).sort((a, b) => b.counts.raised - a.counts.raised)
	return {
		filter,
		total,
		cost: filter.group === null ? cost : null,
		models: sorted(rows.models),
		setups: sorted(rows.setups),
		rules: sorted(rows.rules),
		groups: sorted(rows.groups),
		levels: [...rows.levels.values()].sort((a, b) => levelOrder(a.level) - levelOrder(b.level)),
		repos: repoList.sort((a, b) => a.label.localeCompare(b.label)),
		promptVersions: [...versions.entries()].sort((a, b) => b[1].localeCompare(a[1])).map(([v]) => v),
		allModels: [...allModels.values()].sort((a, b) => a.label.localeCompare(b.label)),
		minDecided: MIN_DECIDED,
		afterMerge: afterMerge.sort((a, b) => b.commit.at.localeCompare(a.commit.at)),
		followedAt,
		aiText: [...aiText.entries()]
			.map(([key, r]) => ({
				...r,
				notes: (flagNotes.get(key) ?? [])
					.sort((a, b) => b.at.localeCompare(a.at))
					.slice(0, 5)
					.map((n) => n.note),
			}))
			.sort((a, b) => AI_TEXT_ORDER.indexOf(a.feature) - AI_TEXT_ORDER.indexOf(b.feature) || b.counts.made - a.counts.made),
		notes: noteChecks(
			repos,
			notes,
			filter.repoId === null ? null : notesKeyOf(repos.find((r) => r.repoId === filter.repoId) ?? { repoId: filter.repoId }),
		),
		merge: mergeScoreOutcomes(
			mergeOutcomes(repos.filter((r) => filter.repoId === null || r.repoId === filter.repoId)),
			mergeOutcomes(repos),
		),
		judge: [...judge.values()].sort((a, b) => judgeTotal(b) - judgeTotal(a)),
		nearMiss: (['same-model', 'same-maker', 'other-maker'] as const).flatMap((by) => nearMiss.get(by) ?? []),
		clean: {
			rows: [...cleanRows.values()].sort((a, b) => b.prs - a.prs || a.label.localeCompare(b.label)),
			misses: cleanMisses.sort((a, b) => b.at.localeCompare(a.at)).map(({ at: _at, ...miss }) => miss),
		},
	}
}

const RECORD_DAYS = 180 // older problems no longer count: a file that has been quiet this long starts clean

/**
 * Per path, the earlier defects that held up there (issue #467): you accepted the finding, and it was then fixed or its
 * lines were reverted after merge. `key` a repository's notes key, so every clone of it counts. Problems on a review
 * `except` picks (the change now under review) are left out.
 */
export function fileRecords(
	repos: Array<RepoState>,
	key: string,
	except: (review: Review) => boolean,
	now = new Date(),
): Map<string, number> {
	const from = now.getTime() - RECORD_DAYS * 86_400_000
	const out = new Map<string, number>()
	for (const s of repos) {
		if (notesKeyOf(s) !== key) continue
		const roots = new Map<string, Map<string, string>>()
		const byId = new Map<string, Map<string, Finding>>()
		for (const [reviewId, rs] of Object.entries(s.aiRuns)) {
			roots.set(reviewId, findingRoots(rs))
			byId.set(reviewId, new Map(rs.flatMap((r) => r.findings.map((f) => [f.id, f] as const))))
		}
		for (const p of problemsOf(s)) {
			if (!p.fixed && p.after?.result.state !== 'reverted') continue
			if (p.occurrences.some((o) => except(o.review)) || !p.occurrences.some((o) => Date.parse(o.run.startedAt) >= from)) continue
			const lead = p.occurrences.find((o) => o.raisers.length && !o.finding.mergedInto) ?? p.occurrences.find((o) => o.raisers.length)
			if (!lead || outcomeGroup(lead.finding.category) !== 'defect' || decided(p, roots, byId) !== 'accepted') continue
			const path = lead.finding.anchor.newPath ?? lead.finding.anchor.oldPath ?? lead.finding.anchor.fileKey
			out.set(path, (out.get(path) ?? 0) + 1)
		}
	}
	return out
}

const judgeTotal = (j: JudgeRow): number => Object.values(j.cells).reduce((n, c) => n + c.real + c.wrong, 0)

/**
 * How each reviewer note is doing (issue #278). A problem is of a note's kind when its lead finding is under the
 * note's rule in a file it covers; it falls before or after the note by when it was first raised. Runs count when
 * they reviewed a file the note covers. Warnings: findings you accepted although the reviewer said the note covers
 * them, dismissed findings of its kind whose lines were reverted after merge, and runs that said their change makes
 * the note false (issue #359), whether or not that pull request merged. Lines that only changed after merge
 * are listed apart: nothing judged whether that change fixed anything.
 *
 * A note kept for more than one repository (issue #448) is checked against every repository it reaches, and what it
 * points at names its repository. `only` a repository's key: that repository's notes and the wider ones it gets,
 * counted in that repository alone.
 */
export function noteChecks(
	repos: Array<RepoState>,
	notes: Record<string, Array<ReviewerNote>>,
	only: string | null = null, // a NotesRepo key
): Array<NoteCheck> {
	const oneRepo = only !== null && !wideScope(only)
	const keys = Object.keys(notes).filter(
		(k) => notes[k].length && (only === null || k === only || (oneRepo && notesKeysFor(only).includes(k))),
	)
	const pool = oneRepo ? repos.filter((s) => notesKeyOf(s) === only) : repos
	const out: Array<NoteCheck> = []
	for (const key of keys) {
		const wide = wideScope(key)
		const mine = pool.filter((s) => notesKeysFor(notesKeyOf(s)).includes(key))
		const repo = wide ?? (mine[0] ? repoLabel(mine[0]) : key.replace(/^local:/, ''))
		const checks = notes[key].map((note): NoteCheck => ({
			key,
			repo,
			note,
			before: emptyPeriod(),
			after: emptyPeriod(),
			marked: 0,
			acceptedUnder: [],
			reverted: [],
			changed: [],
			madeFalse: [],
		}))
		for (const s of mine) {
			const from = wide ? { repo: { label: repoLabel(s), github: s.githubRepo ?? s.githubResolved ?? null } } : {}
			const roots = new Map<string, Map<string, string>>()
			const byId = new Map<string, Map<string, Finding>>()
			for (const [reviewId, rs] of Object.entries(s.aiRuns)) {
				roots.set(reviewId, findingRoots(rs))
				byId.set(reviewId, new Map(rs.flatMap((r) => r.findings.map((f) => [f.id, f] as const))))
			}
			for (const run of Object.values(s.aiRuns).flat()) {
				if (run.fixture) continue
				const files = run.coverage.files.filter((f) => f.state === 'reviewed' || f.state === 'carried' || f.state === 'partial')
				for (const c of checks) if (files.some((f) => noteCovers(c.note, f.fileKey))) periodOf(c, run.startedAt).runs++
				// Only about the note as it reads now: editing its text clears the warning.
				for (const o of run.outdatedNotes ?? []) {
					const c = checks.find((c) => c.note.id === o.noteId && c.note.text.trim() === o.text)
					if (!c) continue
					const review = s.reviews[run.reviewId]
					const target = review?.pr ? `#${review.pr.number}` : (review?.headRef ?? 'a branch')
					const ref = { repoId: s.repoId, reviewId: run.reviewId, target, why: o.why, at: run.startedAt, ...from }
					const i = c.madeFalse.findIndex((r) => r.repoId === s.repoId && r.target === target)
					if (i < 0) c.madeFalse.push(ref)
					else if (c.madeFalse[i].at < ref.at) c.madeFalse[i] = ref
				}
			}
			for (const p of problemsOf(s)) {
				const raised = p.occurrences.filter((o) => o.raisers.length)
				if (!raised.length) continue
				const lead = raised.find((o) => !o.finding.mergedInto) ?? raised[0]
				const path = lead.finding.anchor.newPath ?? lead.finding.anchor.oldPath ?? lead.finding.anchor.fileKey
				const first = raised.reduce((a, o) => (o.run.startedAt < a ? o.run.startedAt : a), raised[0].run.startedAt)
				const state = decided(p, roots, byId)
				const ref = (o: Occurrence, commit: NoteFindingRef['commit'] = null): NoteFindingRef => ({
					repoId: s.repoId,
					reviewId: o.review.id,
					findingId: o.finding.id,
					target: o.review.pr ? `#${o.review.pr.number}` : (o.review.headRef ?? 'a branch'),
					title: o.finding.title,
					path,
					line: o.finding.anchor.startLine,
					commit,
					...from,
				})
				for (const c of checks) {
					if (c.note.rule && lead.finding.category !== c.note.rule) continue
					if (!noteCovers(c.note, path)) continue
					const period = periodOf(c, first)
					period.raised++
					if (state === 'accepted') period.accepted++
					else if (typeof state === 'object') period.dismissed++
					const marked = p.occurrences.find((o) => o.finding.underNote?.noteId === c.note.id)
					if (marked) {
						c.marked++
						if (state === 'accepted') c.acceptedUnder.push(ref(marked))
					}
					if (typeof state === 'object' && p.after?.result.commit) {
						if (p.after.result.state === 'reverted') c.reverted.push(ref(lead, p.after.result.commit))
						else if (p.after.result.state === 'changed') c.changed.push(ref(lead, p.after.result.commit))
					}
				}
			}
		}
		out.push(...checks)
	}
	return out
}

function emptyPeriod(): NotePeriod {
	return { runs: 0, raised: 0, accepted: 0, dismissed: 0 }
}

function periodOf(c: NoteCheck, at: string): NotePeriod {
	return at < c.note.addedAt ? c.before : c.after
}
