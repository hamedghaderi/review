import { useEffect, useState } from 'react'
import { costCaveat, formatCost } from '../../shared/cost.ts'
import { CATEGORY_LABEL, LEVEL_META } from '../../shared/findings.ts'
import { CHECKED_BY_LABEL, CLEAN_MISS_LABEL, decidedCount, OUTCOME_GROUP_LABEL } from '../../shared/outcomes.ts'
import { MERGE_KEYS, MIN_TRACK_RECORD, TUNE_MIN, TUNE_MIN_NEEDED } from '../../shared/mergeScore.ts'
import type {
	MergeScoreOutcomes,
	AiTextFeature,
	AiTextRow,
	AfterMergeItem,
	AiCost,
	CleanMissBy,
	CleanRow,
	DismissReason,
	NoteCheck,
	FindingCategory,
	JudgeRow,
	NearMissRow,
	OutcomeCounts,
	OutcomeFilter,
	OutcomeGroup,
	OutcomePeriod,
	OutcomeRow,
	OutcomeSummary,
} from '../../shared/types.ts'
import { isReplyText } from '../../shared/types.ts'
import { ago } from './branches.ts'
import { useStored } from './useStored.ts'
import { NotePeriods, NoteWarnings, noteWarned } from './NoteChecks.tsx'
import { noteScope, wideScope } from '../../shared/notes.ts'

const PERIODS: Array<[OutcomePeriod, string]> = [
	['30d', 'Last 30 days'],
	['12m', 'Last 12 months'],
	['all', 'All'],
]

const DISMISS_LABEL: Record<DismissReason | 'unspecified', string> = {
	wrong: 'wrong',
	'not-worth-it': 'not worth fixing',
	'handled-elsewhere': 'handled elsewhere',
	intended: 'intended',
	unspecified: 'no reason given',
}

const DISMISS_REASONS_SHOWN = Object.keys(DISMISS_LABEL) as Array<DismissReason | 'unspecified'>

const pct = (n: number, of: number): string => `${Math.round((n / of) * 100)}%`
const dismissedOf = (c: OutcomeCounts): number => Object.values(c.dismissed).reduce((a, b) => a + b, 0)

/** "12 · 40%" once enough problems are decided, else just the count. */
/** `n` and its share of `of` (the decided problems by default), once `of` reaches `min`. */
function Rate({ n, c, min, of = decidedCount(c) }: { n: number; c: OutcomeCounts; min: number; of?: number }) {
	if (of < min) return <>{n}</>
	return (
		<>
			{n} <span className="muted nowrap">· {pct(n, of)}</span>
		</>
	)
}

function CostCell({ cost, accepted }: { cost: AiCost | null; accepted: number }) {
	if (!cost) return <span className="muted">—</span>
	const each = accepted ? { ...cost, usd: cost.usd / accepted } : null
	return (
		<span title={[`${formatCost(cost)} in all.`, costCaveat(cost)].filter(Boolean).join(' ')}>
			{each ? formatCost(each) : <span className="muted">none accepted</span>}
		</span>
	)
}

/** "2 · 1 reverted" of the problems followed past their merge; a dash when none were. */
function AfterMergeCell({ c }: { c: OutcomeCounts }) {
	if (!c.followed) return <span className="muted">—</span>
	const changed = c.reverted + c.changedAfterMerge
	return (
		<span
			title={`${c.followed} followed past the merge: ${c.reverted} reverted, ${c.changedAfterMerge} changed by a later commit. A later change is a candidate fix, not proof of one.`}
		>
			{changed}
			{c.reverted > 0 && ' '}
			{c.reverted > 0 && <span className="muted nowrap">· {c.reverted} reverted</span>}
		</span>
	)
}

/** Findings whose lines changed after their pull request merged, with the commit that changed them. */
function AfterMergeList({ items }: { items: Array<AfterMergeItem> }) {
	if (!items.length) return null
	return (
		<>
			<div className="section-title">Changed after merge</div>
			<p className="muted small">
				The first commit on the base branch that changed a finding’s lines after its pull request merged. A revert undid the pull request;
				any other change may be a fix or may be unrelated.
			</p>
			<ul className="after-merge-list">
				{items.map((i) => (
					<li key={`${i.repo}#${i.number}:${i.commit.sha}:${i.title}`}>
						<span className={`ic-state ${i.state === 'reverted' ? 'warn' : ''}`}>{i.state === 'reverted' ? 'Reverted' : 'Changed'}</span>
						<span className="ellipsis" title={i.title}>
							{i.title}
						</span>
						<span className="spacer" />
						<span className="muted small nowrap">
							#{i.number} · {i.days === 0 ? 'same day' : `${i.days} day${i.days === 1 ? '' : 's'} after merge`}
						</span>
						<a
							className="mono small nowrap"
							href={`https://github.com/${i.repo}/commit/${i.commit.sha}`}
							target="_blank"
							rel="noreferrer"
							title={i.commit.subject}
						>
							{i.commit.sha.slice(0, 7)} ↗
						</a>
					</li>
				))}
			</ul>
		</>
	)
}

/** Your reviewer notes and how each is doing (issue #278): warned ones first. Read here, changed in Settings. */
function NotesSection({ notes, onOpenNotes }: { notes: Array<NoteCheck>; onOpenNotes(): void }) {
	if (!notes.length) return null
	const repos = new Set(notes.map((c) => c.key)).size
	const sorted = [...notes].sort((a, b) => Number(noteWarned(b)) - Number(noteWarned(a)))
	return (
		<>
			<div className="section-title">Reviewer notes</div>
			<p className="muted small">
				What runs raised of each note’s kind (its rule, in its files) before and since you added it, whatever the period above. A note warns
				when you accept findings the reviewer said it covers, or when a dismissed finding of its kind was reverted after merge.{' '}
				<button className="link" onClick={onOpenNotes}>
					Open reviewer notes
				</button>
			</p>
			<ul className="note-list">
				{sorted.map((c) => (
					<li key={`${c.key}:${c.note.id}`} className={`note-card${c.note.on ? '' : ' off'}`}>
						<div className="small">
							<b>{noteScope(c.note, wideScope(c.key) ?? undefined)}</b>
							{(wideScope(c.key) ? c.note.paths.length > 0 : repos > 1) && <span className="muted"> · {c.repo}</span>}
							{!c.note.on && <span className="muted"> · off</span>}
						</div>
						<p className="note-text small">{c.note.text}</p>
						<NotePeriods check={c} />
						<NoteWarnings check={c} />
					</li>
				))}
			</ul>
		</>
	)
}

/**
 * One breakdown as two tables with the same rows: what you decided, and what happened to the problems afterwards. One
 * table held both until it had more columns than fit, and its cells were cut off.
 */
function Table({
	title,
	label,
	rows,
	min,
	notWorth = false,
}: {
	title: string
	label: string
	rows: Array<OutcomeRow>
	min: number
	notWorth?: boolean // a column of its own for "not worth fixing": a level set too high shows up there
}) {
	if (!rows.length) return null
	const withCost = rows.some((r) => r.cost)
	const name = (r: OutcomeRow) => (
		<>
			{r.label}
			{r.detail && <span className="muted small"> · {r.detail}</span>}
		</>
	)
	return (
		<>
			<div className="section-title">{title}</div>
			<table className="level-table usage-table outcomes-table">
				<caption>Your decisions</caption>
				<thead>
					<tr>
						<th>{label}</th>
						<th className="num">Raised</th>
						<th className="num" title="A comment or draft was made from it">
							Accepted
						</th>
						<th className="num" title="Dismissed for any reason">
							Dismissed
						</th>
						<th className="num" title="Dismissed as wrong: the finding was incorrect">
							Wrong
						</th>
						{notWorth && (
							<th className="num" title="Dismissed as not worth fixing: real, but not worth the change">
								Not worth fixing
							</th>
						)}
						<th className="num" title="Accepted or dismissed after you asked the AI about it: the finding didn't explain itself">
							Asked first
						</th>
						<th className="num" title="Neither accepted nor dismissed. Not counted in the rates.">
							Undecided
						</th>
						{withCost && (
							<th className="num cost" title="What its runs cost, divided by the problems you accepted">
								Per accepted
							</th>
						)}
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => {
						const c = r.counts
						const decided = decidedCount(c)
						const dismissed = DISMISS_REASONS_SHOWN.filter((k) => c.dismissed[k])
							.map((k) => `${c.dismissed[k]} ${DISMISS_LABEL[k]}`)
							.join(', ')
						return (
							<tr key={r.key}>
								<td
									className="ellipsis"
									title={[
										r.detail ? `${r.label} · ${r.detail}` : r.label,
										decided < min ? `${decided} decided: rates are shown from ${min}.` : `${decided} decided.`,
										c.auto ? `${c.auto} added by automatic review and never decided by you.` : null,
										c.reproduced ? `${c.reproduced} with a failing test written.` : null,
									]
										.filter(Boolean)
										.join('\n')}
								>
									{name(r)}
								</td>
								<td className="num">{c.raised}</td>
								<td className="num">
									<Rate n={c.accepted} c={c} min={min} />
								</td>
								<td className="num" title={dismissed || undefined}>
									<Rate n={dismissedOf(c)} c={c} min={min} />
								</td>
								<td className="num">
									<Rate n={c.dismissed.wrong} c={c} min={min} />
								</td>
								{notWorth && (
									<td className="num">
										<Rate n={c.dismissed['not-worth-it']} c={c} min={min} />
									</td>
								)}
								<td className="num">
									<Rate n={c.askedFirst} c={c} min={min} />
								</td>
								<td className="num">{c.undecided + c.auto}</td>
								{withCost && (
									<td className="num cost">
										<CostCell cost={r.cost} accepted={c.accepted} />
									</td>
								)}
							</tr>
						)
					})}
				</tbody>
			</table>
			<table className="level-table usage-table outcomes-table">
				<caption>What happened later</caption>
				<thead>
					<tr>
						<th>{label}</th>
						<th className="num">Raised</th>
						<th className="num" title="Posted, and the pull request author's first reply asked what it means. Rate of posted findings.">
							Author asked
						</th>
						<th
							className="num"
							title="Its lines changed in a later snapshot and the next run didn't raise it again. The model may have missed it."
						>
							Probably fixed
						</th>
						<th
							className="num"
							title="Merged, and a later commit on the base branch changed its lines (or reverted the pull request). Follow merged pull requests to fill this in."
						>
							After merge
						</th>
						<th className="num" title="Double-checked findings the newest check called likely wrong">
							Likely wrong
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => {
						const c = r.counts
						return (
							<tr key={r.key}>
								<td className="ellipsis" title={r.detail ? `${r.label} · ${r.detail}` : r.label}>
									{name(r)}
								</td>
								<td className="num">{c.raised}</td>
								<td className="num">
									<Rate n={c.authorAsked} c={c} min={min} of={c.posted} />
								</td>
								<td className="num">{c.fixed}</td>
								<td className="num">
									<AfterMergeCell c={c} />
								</td>
								<td className="num" title={c.checked ? `${c.likelyWrong} of ${c.checked} double-checked` : 'None double-checked'}>
									{c.checked ? c.likelyWrong : <span className="muted">—</span>}
								</td>
							</tr>
						)
					})}
				</tbody>
			</table>
		</>
	)
}

const MAX_CLEAN_MISSES = 30 // listed, newest first

/**
 * Clean runs on merged pull requests (issue #446): how often "nothing serious here" held up once someone else had
 * looked, and what was missed when it didn't. The other tables only count what a run raised; this counts what it didn't.
 */
function CleanSection({ clean, min }: { clean: OutcomeSummary['clean']; min: number }) {
	if (!clean.rows.length) return null
	const by = Object.keys(CLEAN_MISS_LABEL) as Array<CleanMissBy>
	const all = clean.rows.reduce<Omit<CleanRow, 'key' | 'label' | 'detail'>>(
		(a, r) => ({
			prs: a.prs + r.prs,
			looked: a.looked + r.looked,
			heldUp: a.heldUp + r.heldUp,
			missed: Object.fromEntries(by.map((k) => [k, a.missed[k] + r.missed[k]])) as CleanRow['missed'],
		}),
		{ prs: 0, looked: 0, heldUp: 0, missed: { you: 0, person: 0, bot: 0, run: 0, revert: 0 } },
	)
	const line = (key: string, name: React.ReactNode, r: Omit<CleanRow, 'key' | 'label' | 'detail'>) => {
		const missed = by.reduce((n, k) => n + r.missed[k], 0)
		return (
			<tr key={key}>
				<td className="ellipsis">{name}</td>
				<td className="num">{r.prs}</td>
				<td className="num">{r.looked}</td>
				<td className="num">
					{r.heldUp}
					{r.looked >= min && <span className="muted nowrap"> · {pct(r.heldUp, r.looked)}</span>}
				</td>
				<td className="num">{missed}</td>
				<td className="muted">
					{by
						.filter((k) => r.missed[k])
						.map((k) => `${CLEAN_MISS_LABEL[k].toLowerCase()} ${r.missed[k]}`)
						.join(' · ') || '—'}
				</td>
			</tr>
		)
	}
	return (
		<>
			<div className="section-title">Clean runs</div>
			<p className="muted small">
				Merged pull requests where a run raised nothing at blocking or should-fix, one per pull request. Contradicted: after the run,
				someone commented on code it had read and those lines then changed, or a later run raised a blocking or should-fix problem there
				that you accepted, or the merge was reverted. Held up: someone else reviewed it and none of that happened; the rate is of the pull
				requests someone else looked at, shown from {min}. Follow merged pull requests to fill this in.
			</p>
			<table className="level-table usage-table outcomes-table">
				<thead>
					<tr>
						<th>Single model or team</th>
						<th
							className="num"
							title="Merged pull requests with a clean run. The run counted is the newest one contradicted, else the last clean one."
						>
							Pull requests
						</th>
						<th
							className="num"
							title="Someone besides the author reviewed or commented. A clean run nobody else checked says nothing either way."
						>
							Others looked
						</th>
						<th className="num" title="Someone else looked, and nothing they raised led to a change in code the run had read">
							Held up
						</th>
						<th className="num" title="Someone caught something the run had read and said nothing about">
							Contradicted
						</th>
						<th className="wide" title="Who caught it: you, someone else, a bot, a later AI run, or a revert of the merge">
							Caught by
						</th>
					</tr>
				</thead>
				<tbody>
					{clean.rows.map((r) =>
						line(
							r.key,
							<>
								{r.label}
								{r.detail && <span className="muted small"> · {r.detail}</span>}
							</>,
							r,
						),
					)}
					{clean.rows.length > 1 && line('all', <b>All setups</b>, all)}
				</tbody>
			</table>
			{clean.misses.length > 0 && (
				<ul className="after-merge-list">
					{clean.misses.slice(0, MAX_CLEAN_MISSES).map((m) => (
						<li key={`${m.repo}#${m.number}`}>
							<span className="ic-state warn">{CLEAN_MISS_LABEL[m.by]}</span>
							<span className="ellipsis" title={`${m.what}\n${m.title}`}>
								{m.what}
							</span>
							<span className="spacer" />
							<span className="muted small nowrap">
								{m.setup} · #{m.number}
							</span>
							<a
								className="small nowrap"
								href={m.url ?? `https://github.com/${m.repo}/pull/${m.number}`}
								target="_blank"
								rel="noreferrer"
								title={m.title}
							>
								{m.by === 'revert' ? 'Revert' : m.url ? 'Comment' : 'Pull request'} ↗
							</a>
						</li>
					))}
				</ul>
			)}
		</>
	)
}

const AI_TEXT_LABEL: Record<AiTextFeature, string> = {
	explain: 'Explain this change',
	conclusion: 'Conclusion',
	'conclusion-answer': 'Answers about the conclusion',
	reply: 'Drafted replies',
	'suggested-reply': 'Suggested replies',
}

/**
 * The AI's text besides findings (issue #289): how much it made, how much of it you said was wrong, and for drafted
 * replies, what you sent of them. A count of flags, never an accuracy rate: a text nobody flagged isn't shown right.
 */
/**
 * How the merge score did once pull requests merged (issue #328): how often the data score and the AI's score put a pull
 * request that needed a fix below one that didn't, and whether the deductions are tuned yet.
 */
function MergeScoreSection({ m }: { m: MergeScoreOutcomes }) {
	const t = m.tuning
	const ranked = (x: number | null) => (x === null ? 'not enough yet' : pct(x, 1))
	return (
		<>
			<div className="section-title">Merge score</div>
			<p className="muted small">
				Merged pull requests whose score you saw, once their 30 days have passed and every later change to their lines was judged. Needed a
				fix: a blocking or should-fix one. “Ranked right” is how often the score put a pull request that needed a fix lower than one that
				didn’t: 50% is a coin toss, 100% never wrong. Needs {MIN_TRACK_RECORD} pull requests and at least one of each.
			</p>
			{m.settled === 0 ? (
				<p className="muted small">None settled yet.</p>
			) : (
				<table className="level-table usage-table outcomes-table">
					<thead>
						<tr>
							<th>Score</th>
							<th className="num">Pull requests</th>
							<th className="num">Ranked right</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>Data, all settled</td>
							<td className="num">{m.settled}</td>
							<td className="num">{ranked(m.data)}</td>
						</tr>
						<tr>
							<td>Data, where the AI scored too</td>
							<td className="num">{m.both}</td>
							<td className="num">{ranked(m.dataOnBoth)}</td>
						</tr>
						<tr>
							<td>AI’s final score</td>
							<td className="num">{m.both}</td>
							<td className="num">{ranked(m.aiOnBoth)}</td>
						</tr>
					</tbody>
				</table>
			)}
			<p className="muted small">
				{t.state === 'waiting'
					? `The deductions are starting guesses. They’re tuned once ${TUNE_MIN} pull requests across your repositories have settled with at least ${TUNE_MIN_NEEDED} needing a fix: ${t.settled} settled so far, ${t.needed} needed a fix.`
					: t.state === 'no-signal'
						? `The deductions don’t yet tell which of the ${t.settled} settled pull requests needed a fix, so the starting guesses stand.`
						: `Tuned on ${t.settled} settled pull requests (${t.needed} needed a fix). Each kind of deduction now counts this many times its starting guess:`}
			</p>
			{t.state === 'tuned' && (
				<ul className="small">
					{Object.entries(t.factors).map(([k, f]) => (
						<li key={k}>
							{MERGE_KEYS[k] ?? k}: {f}×
						</li>
					))}
				</ul>
			)}
		</>
	)
}

/**
 * The double-check against your decisions (issue #332): where it called a finding real or wrong and you said otherwise.
 * Agreement leaves "unsure" out and needs `min` counted, like the other rates.
 */
function JudgeSection({ rows, min }: { rows: Array<JudgeRow>; min: number }) {
	if (!rows.length) return null
	type Line = Omit<JudgeRow, 'by'> & { by?: JudgeRow['by'] } // the total has no one "raised by"
	const all: Line = {
		model: 'All checkers',
		cells: { holds: { real: 0, wrong: 0 }, unsure: { real: 0, wrong: 0 }, wrong: { real: 0, wrong: 0 } },
	}
	for (const r of rows)
		for (const v of ['holds', 'unsure', 'wrong'] as const) {
			all.cells[v].real += r.cells[v].real
			all.cells[v].wrong += r.cells[v].wrong
		}
	const line = (r: Line, total = false) => {
		const c = r.cells
		const agreed = c.holds.real + c.wrong.wrong
		const judged = agreed + c.holds.wrong + c.wrong.real
		return (
			<tr key={`${r.model} ${r.by}`}>
				<td className="ellipsis" title={r.model}>
					{total ? <b>{r.model}</b> : r.model}
				</td>
				<td>{r.by ? CHECKED_BY_LABEL[r.by] : <span className="muted">—</span>}</td>
				<td className="num">{c.holds.real}</td>
				<td className="num">{c.holds.wrong}</td>
				<td className="num">{c.wrong.real}</td>
				<td className="num">{c.wrong.wrong}</td>
				<td className="num" title={`${c.unsure.real} you accepted, ${c.unsure.wrong} you dismissed as wrong`}>
					{c.unsure.real + c.unsure.wrong}
				</td>
				<td className="num">{judged >= min ? pct(agreed, judged) : <span className="muted">—</span>}</td>
			</tr>
		)
	}
	return (
		<>
			<div className="section-title">Double-check against you</div>
			<p className="muted small">
				Double-checked findings you decided, by the model that checked and whether the finding came from the same model, another model of
				the same maker, or another maker’s. Real: you made a comment from it. Wrong: you dismissed it as wrong. Other dismissals, undecided
				findings and automatic reviews’ comments are left out, since they don’t say whether the problem was real. Agreement leaves “unsure”
				out and is shown from {min}.
			</p>
			<table className="level-table usage-table outcomes-table">
				<thead>
					<tr>
						<th>Checker</th>
						<th title="The model that raised the finding, next to the one that checked it. Models from one maker tend to agree with each other.">
							Raised by
						</th>
						<th className="num" title="The check said it holds, and you accepted it">
							Both real
						</th>
						<th className="num" title="The check said it holds, and you dismissed it as wrong: the check let it through">
							Too lenient
						</th>
						<th className="num" title="The check said likely wrong, and you accepted it: the check would have dropped a real one">
							Too harsh
						</th>
						<th className="num" title="The check said likely wrong, and you dismissed it as wrong">
							Both wrong
						</th>
						<th className="num" title="The check couldn’t tell">
							Unsure
						</th>
						<th className="num">Agreement</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => line(r))}
					{rows.length > 1 && line(all, true)}
				</tbody>
			</table>
		</>
	)
}

/**
 * The near-miss check (issue #435): how often a second look at a reviewer's "this is fine" found a problem, by who took
 * that look. "Found" is the problems you accepted out of every check that ran, shown from `min` checks.
 */
function NearMissSection({ rows, min }: { rows: Array<NearMissRow>; min: number }) {
	if (!rows.length) return null
	const all = rows.reduce<Omit<NearMissRow, 'by'>>(
		(a, r) => ({
			safe: a.safe + r.safe,
			unsure: a.unsure + r.unsure,
			problem: a.problem + r.problem,
			accepted: a.accepted + r.accepted,
			wrong: a.wrong + r.wrong,
			failed: a.failed + r.failed,
		}),
		{ safe: 0, unsure: 0, problem: 0, accepted: 0, wrong: 0, failed: 0 },
	)
	const line = (label: string, r: Omit<NearMissRow, 'by'>, total = false) => {
		const checked = r.safe + r.unsure + r.problem
		return (
			<tr key={label}>
				<td>{total ? <b>{label}</b> : label}</td>
				<td className="num" title={r.failed ? `${r.failed} more failed and are not counted` : undefined}>
					{checked}
				</td>
				<td className="num">{r.safe}</td>
				<td className="num">{r.unsure}</td>
				<td className="num">{r.problem}</td>
				<td className="num">{r.accepted}</td>
				<td className="num">{r.wrong}</td>
				<td className="num">{checked >= min ? pct(r.accepted, checked) : <span className="muted">—</span>}</td>
			</tr>
		)
	}
	return (
		<>
			<div className="section-title">Near-miss check</div>
			<p className="muted small">
				On risky files, a reviewer’s “this is fine” gets a second look that tries to prove it wrong. This is how often that look found
				something, by whether it came from the same model as the reviewer, another model of the same maker, or another maker’s. Found: the
				problems you accepted, out of all checks, shown from {min}.
			</p>
			<table className="level-table usage-table outcomes-table">
				<thead>
					<tr>
						<th>Checked by</th>
						<th className="num" title="Near misses that got a second look. Failed checks are not counted.">
							Checked
						</th>
						<th className="num" title="The check agreed it is fine">
							Safe
						</th>
						<th className="num" title="The check couldn’t tell">
							Unsure
						</th>
						<th className="num" title="The check found a problem and raised a finding">
							Problem
						</th>
						<th className="num" title="Problems it raised that you made a comment from">
							Accepted
						</th>
						<th className="num" title="Problems it raised that you dismissed as wrong">
							Wrong
						</th>
						<th className="num" title="Accepted problems, out of all checks: what the second look buys">
							Found
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => line(CHECKED_BY_LABEL[r.by], r))}
					{rows.length > 1 && line('All checks', all, true)}
				</tbody>
			</table>
		</>
	)
}

function AiTextTable({ rows, notFiltered }: { rows: Array<AiTextRow>; notFiltered: boolean }) {
	if (!rows.length) return null
	const reply = (r: AiTextRow, n: number) => (isReplyText(r.feature) ? n : <span className="muted">—</span>)
	return (
		<>
			<div className="section-title">AI text besides findings</div>
			<p className="muted small">
				Explanations, conclusions, answers about the conclusion, and replies drafted when you asked or suggested after a run, by model.
				Flagged wrong counts the ones you said were wrong; one nobody flagged isn’t proven right. Broken references point at a file or line
				that isn’t there. For replies: what you sent. A light edit changed a fifth of the draft’s words or fewer; a draft you emptied or
				never sent counts as not sent.
				{notFiltered ? ' Prompt version and kind of finding don’t apply to these, so those filters are left out here.' : ''}
			</p>
			<table className="level-table usage-table outcomes-table">
				<thead>
					<tr>
						<th>Text</th>
						<th>Model</th>
						<th className="num">Made</th>
						<th className="num" title="You said it was wrong. Hover a count for what you noted.">
							Flagged wrong
						</th>
						<th
							className="num"
							title="File:line references that point at no file, or past its end, at the head commit, of those checked. Whether the code says what the text claims isn’t checked."
						>
							Broken references
						</th>
						<th className="num" title="Drafted replies you sent without changing a word">
							Sent as drafted
						</th>
						<th className="num" title="Drafted replies sent with a fifth of the words or fewer changed">
							Light edit
						</th>
						<th className="num" title="Drafted replies sent with more than a fifth of the words changed">
							Rewritten
						</th>
						<th className="num" title="Drafted replies never sent, or emptied from the reply box">
							Not sent
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => {
						const c = r.counts
						return (
							<tr key={`${r.feature}:${r.key}`}>
								<td>{AI_TEXT_LABEL[r.feature]}</td>
								<td className="ellipsis" title={r.detail ? `${r.label} · ${r.detail}` : r.label}>
									{r.label}
									{r.detail && <span className="muted small"> · {r.detail}</span>}
								</td>
								<td className="num">{c.made}</td>
								<td className="num" title={r.notes.length ? r.notes.map((n) => `“${n}”`).join('\n') : undefined}>
									{isReplyText(r.feature) ? <span className="muted">—</span> : c.flagged}
								</td>
								<td className="num">
									{isReplyText(r.feature) || !c.cited ? (
										<span className="muted">—</span>
									) : (
										<>
											{c.brokenRefs} <span className="muted small">of {c.cited}</span>
										</>
									)}
								</td>
								<td className="num">{reply(r, c.asDrafted)}</td>
								<td className="num">{reply(r, c.light)}</td>
								<td className="num">{reply(r, c.rewrite)}</td>
								<td className="num">{reply(r, c.made - c.asDrafted - c.light - c.rewrite)}</td>
							</tr>
						)
					})}
				</tbody>
			</table>
		</>
	)
}

/**
 * The Outcomes page: what became of the AI's findings in every repository on this computer, by model, setup and rule.
 * It only reads what the reviews already store, and it never ranks models: the samples are small and not random.
 */
export function Outcomes({ onOpenNotes }: { onOpenNotes(): void }) {
	const [period, setPeriod] = useStored<OutcomePeriod>('outcomes.period', '12m', ['30d', '12m', 'all'])
	const [rest, setRest] = useState<Omit<OutcomeFilter, 'period'>>({ repoId: null, promptVersion: null, group: null, model: null })
	const [summary, setSummary] = useState<OutcomeSummary | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [following, setFollowing] = useState(false)
	const [followNote, setFollowNote] = useState<string | null>(null)
	const [loads, setLoads] = useState(0) // bumped to read the summary again

	useEffect(() => {
		let live = true
		void window.review.aiOutcomes({ period, ...rest }).then((r) => {
			if (!live) return
			if (r.ok) {
				setSummary(r.value)
				setError(null)
			} else setError(r.error.message)
		})
		return () => {
			live = false
		}
	}, [period, rest, loads])

	async function follow(): Promise<void> {
		setFollowing(true)
		setFollowNote(null)
		const r = await window.review.aiFollowMerged(rest.repoId)
		setFollowing(false)
		if (!r.ok) setFollowNote(r.error.message)
		else if (r.value.problems.length) setFollowNote(`Some pull requests couldn’t be followed:\n${r.value.problems.join('\n')}`)
		setLoads((n) => n + 1)
	}

	const s = summary
	const min = s?.minDecided ?? 10
	const set = (patch: Partial<typeof rest>) => setRest({ ...rest, ...patch })
	const groupRows = (xs: OutcomeSummary['groups']) => xs.map((g) => ({ ...g, label: OUTCOME_GROUP_LABEL[g.group] }))
	const ruleRows = (xs: OutcomeSummary['rules']) =>
		xs.map((r) => ({
			...r,
			label: CATEGORY_LABEL[r.key as FindingCategory] ?? 'Uncategorised',
			detail: r.key === 'uncategorised' ? 'runs before rules were recorded' : OUTCOME_GROUP_LABEL[r.group],
		}))
	const levelRows = (xs: OutcomeSummary['levels']) => xs.map((l) => ({ ...l, label: LEVEL_META[l.level]?.label ?? l.level }))
	return (
		<div className="home outcomes">
			<div className="home-head">
				<h1>Outcomes</h1>
				<span className="spacer" />
				<div className="seg fit" role="radiogroup" aria-label="Period">
					{PERIODS.map(([p, label]) => (
						<button key={p} role="radio" aria-checked={period === p} className={period === p ? 'on' : ''} onClick={() => setPeriod(p)}>
							{label}
						</button>
					))}
				</div>
			</div>
			<p className="muted small home-note">
				What became of the AI’s findings in your reviews on this computer. A problem counts once however many runs, snapshots or team
				members raised it, and once for every model that raised it. Accepted means you made a comment from it. Rates are of the problems you
				accepted or dismissed, and are shown once there are {min}; undecided ones aren’t counted. The models weren’t picked at random for
				each change, so a difference between them is a hint, not a measurement.
			</p>
			{s && (
				<div className="home-tools">
					<select value={rest.repoId ?? ''} onChange={(e) => set({ repoId: e.target.value || null })} aria-label="Repository">
						<option value="">All repositories</option>
						{s.repos.map((r) => (
							<option key={r.id} value={r.id}>
								{r.label}
							</option>
						))}
					</select>
					<select value={rest.model ?? ''} onChange={(e) => set({ model: e.target.value || null })} aria-label="Model">
						<option value="">All models</option>
						{s.allModels.map((m) => (
							<option key={m.key} value={m.key}>
								{m.label}
								{m.detail ? ` · ${m.detail}` : ''}
							</option>
						))}
					</select>
					<select
						value={rest.group ?? ''}
						onChange={(e) => set({ group: (e.target.value || null) as OutcomeGroup | null })}
						aria-label="Kind of finding"
					>
						<option value="">Defects and design</option>
						{(Object.keys(OUTCOME_GROUP_LABEL) as Array<OutcomeGroup>).map((g) => (
							<option key={g} value={g}>
								{OUTCOME_GROUP_LABEL[g]}
							</option>
						))}
					</select>
					<select
						value={rest.promptVersion ?? ''}
						onChange={(e) => set({ promptVersion: e.target.value || null })}
						aria-label="Prompt version"
						title="The reviewer prompt changes between releases; compare runs on one version to leave that out"
					>
						<option value="">All prompt versions</option>
						{s.promptVersions.map((v) => (
							<option key={v} value={v}>
								{v}
							</option>
						))}
					</select>
					<span className="spacer" />
					<span className="muted small">{s.followedAt ? `Merged pull requests followed ${ago(s.followedAt)}` : ''}</span>
					<button
						className="btn small"
						onClick={() => void follow()}
						disabled={following}
						title={`For reviewed pull requests that merged: whether a later commit on the base branch changed each finding's lines, up to 90 days after the merge. Reads GitHub and Git. A pull request with a clean run has its discussion read once, to see whether the run held up. Pull requests whose merge score you saw also have their own lines followed for 30 days, and each later change is judged by the model for questions.`}
					>
						{following ? 'Following…' : 'Follow merged pull requests'}
					</button>
				</div>
			)}
			{followNote && <div className="error-text small follow-note">{followNote}</div>}
			{error && <div className="error-text small">{error}</div>}
			{!s ? (
				!error && <p className="muted home-note">Loading…</p>
			) : s.total.raised === 0 ? (
				<>
					<p className="muted home-note">No findings from AI runs match these filters.</p>
					<CleanSection clean={s.clean} min={min} />
					<AiTextTable rows={s.aiText} notFiltered={rest.promptVersion !== null || rest.group !== null} />
					<MergeScoreSection m={s.merge} />
				</>
			) : (
				<>
					<div className="usage-total">
						<b>{s.total.raised} problems</b>
						<span className="muted">
							{s.total.accepted} accepted · {dismissedOf(s.total)} dismissed ({s.total.dismissed.wrong} wrong) ·{' '}
							{s.total.undecided + s.total.auto} undecided · {s.total.fixed} probably fixed
							{s.total.followed ? ` · ${s.total.reverted + s.total.changedAfterMerge} changed after merge` : ''}
							{s.cost ? ` · ${formatCost(s.cost)}` : ''}
						</span>
					</div>
					<Table title="By model" label="Model" rows={s.models} min={min} />
					<Table title="By setup" label="Single model or team" rows={s.setups} min={min} />
					<Table title="Defects and design" label="Kind" rows={groupRows(s.groups)} min={min} />
					<Table title="By rule" label="Rule" rows={ruleRows(s.rules)} min={min} />
					<Table title="By level" label="Level" rows={levelRows(s.levels)} min={min} notWorth />
					<JudgeSection rows={s.judge} min={min} />
					<NearMissSection rows={s.nearMiss} min={min} />
					<CleanSection clean={s.clean} min={min} />
					<AfterMergeList items={s.afterMerge} />
					<AiTextTable rows={s.aiText} notFiltered={rest.promptVersion !== null || rest.group !== null} />
					<MergeScoreSection m={s.merge} />
					<NotesSection notes={s.notes} onOpenNotes={onOpenNotes} />
					{s.cost === null && <p className="muted small">Cost can’t be split by kind of finding, so it isn’t shown with that filter.</p>}
				</>
			)}
		</div>
	)
}
