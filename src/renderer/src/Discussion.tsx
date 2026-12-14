import { useRef, useState, type ReactNode } from 'react'
import type {
	BotThreadCheck,
	ChangedFile,
	Discussion,
	DiscussionComment,
	DiscussionThread,
	MyLastReview,
	RaisedBefore,
	RaisedOutcome,
} from '../../shared/types.ts'
import { describeLeaks, findLeaks } from '../../shared/leaks.ts'
import { SKEPTIC } from '../../shared/personas.ts'
import { BlockMark } from './BlockMark.tsx'
import { announce } from './announce.ts'
import { SuggestedReply } from './SuggestedReply.tsx'
import type { SuggestHandlers } from './suggestions.ts'
import { ago } from './branches.ts'
import {
	asksYou,
	conversationAsks,
	isNewSince,
	matchesThread,
	SINCE_ORDER,
	sinceMine,
	type SinceMine,
	type ThreadFilter,
} from './discussed.ts'
import { CONVERSATION_THREAD, conversationThread } from '../../shared/conversation.ts'
import { rangeLabel } from './diffModel.ts'
import { hiddenNotes } from './commentHidden.ts'
import { commentText, NOTHING_VISIBLE } from './commentHtml.ts'
import { GitHubHtml } from './GitHubHtml.tsx'
import { useMentionCommand } from './Mention.tsx'
import { tabKey } from './tabKey.ts'
import { useStored } from './useStored.ts'

const THREAD_FILTERS: ReadonlyArray<ThreadFilter> = ['all', 'since', 'open', 'resolved']

const SINCE_LABEL: Record<SinceMine, string> = {
	asked: 'Asks you',
	new: 'New thread',
	replied: 'Replied',
	changed: 'Code changed',
	waiting: 'No response',
}
const SINCE_TITLE: Record<SinceMine, string> = {
	asked: 'The last comment asks you something, and you haven’t answered yet',
	new: 'Started after your last review',
	replied: 'Someone answered after your last review',
	changed: 'Nobody answered, but its lines changed since the commit you reviewed',
	waiting: 'You wrote in it, and nothing happened since your last review',
}

/** The first comment someone else wrote after your last review; -1 when there is none. */
export function firstNew(comments: Array<DiscussionComment>, mine: MyLastReview | null | undefined): number {
	return mine ? comments.findIndex((c) => isNewSince(c, mine) && c.author !== mine.viewer) : -1
}

/** On a thread whose last comment asks you something you haven't answered. */
export function AsksYou() {
	return (
		<span className="ic-state accent" title={SINCE_TITLE.asked}>
			Asks you
		</span>
	)
}

/** Marks where the comments you haven't seen start, inside a thread. */
export function NewSinceDivider() {
	return <div className="since-divider small">New since your review</div>
}

function reviewState(state: string): string {
	return state === 'APPROVED' ? 'approved' : state === 'CHANGES_REQUESTED' ? 'changes requested' : state.toLowerCase().replace(/_/g, ' ')
}

function count(n: number, one: string, many = `${one}s`): string {
	return `${n} ${n === 1 ? one : many}`
}

/** Who started each thread, each a link to it on GitHub when it has one. */
function who(ts: Array<DiscussionThread>) {
	const shown = ts.slice(0, 3)
	return (
		<>
			{shown.map((t, i) => (
				<span key={t.id}>
					{i > 0 && ', '}
					<ThreadLink t={t} />
				</span>
			))}
			{ts.length > shown.length && ` and ${ts.length - shown.length} more`}
		</>
	)
}

function ThreadLink({ t }: { t: DiscussionThread }) {
	const name = t.comments[0]?.author ?? 'unknown user'
	return t.url ? (
		<a href={t.url} target="_blank" rel="noreferrer" title="Open the thread on GitHub">
			{name}
		</a>
	) : (
		<>{name}</>
	)
}

/**
 * "Already discussed on GitHub: 1 open thread (alice) · 1 resolved (bob)." Each name links to its thread. `unclaimed`:
 * on a finding, the AI didn't say it had read these threads, so the reader is told to check it isn't a repeat.
 */
export function AlreadyDiscussed({ threads, unclaimed = false }: { threads: Array<DiscussionThread>; unclaimed?: boolean }) {
	if (!threads.length) return null
	const open = threads.filter((t) => t.resolved === false)
	const resolved = threads.filter((t) => t.resolved === true)
	const unknown = threads.filter((t) => t.resolved === null)
	const parts = [
		open.length ? (
			<span key="open">
				{count(open.length, 'open thread')} ({who(open)})
			</span>
		) : null,
		resolved.length ? (
			<span key="resolved">
				{resolved.length} resolved ({who(resolved)})
			</span>
		) : null,
		unknown.length ? (
			<span key="unknown">
				{count(unknown.length, 'thread')} ({who(unknown)})
			</span>
		) : null,
	].filter(Boolean)
	return (
		<div
			className="discussed-note small"
			title={`${unclaimed ? 'The AI didn’t link these threads. ' : ''}Shown so you can read the thread first. It doesn't change or hide anything, and a resolved thread doesn't mean the code changed.`}
		>
			<b>Already discussed on GitHub:</b> {parts.map((x, i) => [i > 0 && ' · ', x])}.{unclaimed && ' Check it isn’t the same point.'}
		</div>
	)
}

const OUTCOME_TEXT: Record<RaisedOutcome, string> = {
	agreed: 'they agreed it should change',
	rejected: 'it was answered as not a problem',
	unanswered: 'it has no answer yet',
	unclear: 'it’s unclear what was decided',
}

/**
 * The AI's own account of a GitHub thread that raised the same problem: where it is, what was decided there, and why
 * it raises it again. `thread` is the thread as read now, when it is still there; the link saved with the run is the fallback.
 */
export function RaisedBeforeNote({ r, thread, reply }: { r: RaisedBefore; thread: DiscussionThread | null; reply?: boolean }) {
	const url = thread?.url ?? r.url
	const where = thread?.placed?.startLine
		? `${r.path}:${thread.placed.startLine}`
		: thread?.originalLine
			? `${r.path}, was line ${thread.originalLine}`
			: r.path
	const by = thread?.comments[0]?.author
	return (
		<div className={`discussed-note raised-note small ${r.outcome}`}>
			<b>{r.original ? `Raised on #${r.original}, which this pull request takes over:` : 'Raised before on GitHub:'}</b>{' '}
			{url ? (
				<a href={url} target="_blank" rel="noreferrer" title="Open the thread on GitHub">
					{by ? `${by}’s thread` : 'a thread'}
				</a>
			) : by ? (
				`${by}’s thread`
			) : (
				'a thread'
			)}{' '}
			on <span className="mono">{where}</span>
			{thread && thread.resolved !== null ? ` (${thread.resolved ? 'resolved' : 'open'})` : ''}. According to the AI,{' '}
			{OUTCOME_TEXT[r.outcome]}.
			{r.settled === false &&
				(r.outcome === 'agreed' || r.outcome === 'rejected') &&
				' Nobody with write access other than the PR author answered it, so it wasn’t treated as settled.'}
			<div>
				<b>Raised again because:</b> {r.whyAgain}
			</div>
			{reply && <div>That thread is still on these lines, so adding this replies in it instead of starting a new one.</div>}
		</div>
	)
}

/** Open / Resolved / Outdated, as short words for a card header. Unknown resolution (no token) shows nothing. */
export function ThreadState({ t }: { t: DiscussionThread }) {
	return (
		<>
			{t.resolved === true && (
				<span className="ic-state ok" title={t.resolvedBy ? `Resolved by ${t.resolvedBy}` : undefined}>
					Resolved
				</span>
			)}
			{t.resolved === false && <span className="ic-state gh">Open</span>}
			{t.outdated && (
				<span className="ic-state warn" title="The code it was written on has changed since. It may still be open.">
					Outdated
				</span>
			)}
		</>
	)
}

/** Marks an app or bot account (an AI review bot, Dependabot…): what it says is a machine's claim, not a person's. */
function BotTag({ bot }: { bot?: boolean }) {
	return bot ? (
		<span className="gh-pill" title="An app or bot account, such as an AI review bot">
			bot
		</span>
	) : null
}

// The double-check's words: it only tries to prove a claim wrong, and failing to is not proof that it is right.
const BOT_VERDICT = { holds: 'not disproved', wrong: 'likely wrong', unsure: 'not settled' } as const
const BOT_VERDICT_HINT = {
	holds: "Review tried to prove the bot's comment wrong and traced the problem in the code instead. That is not proof that it is right.",
	wrong: "Review read the code and found that the bot's comment does not hold.",
	unsure: 'Review could not settle it from the code it read, or the comment makes no claim about the code to check.',
} as const

/** Review's check of the claim in a bot's comment (with double-check on): a badge for the thread's header. */
export function BotCheckBadge({ check }: { check: BotThreadCheck }) {
	return check.error ? (
		<span className="verdict unsure" title={check.reason}>
			not checked
		</span>
	) : (
		<span className={`verdict ${check.verdict}`} title={BOT_VERDICT_HINT[check.verdict]}>
			{BOT_VERDICT[check.verdict]}
		</span>
	)
}

/** The check's reason, under the bot's comment. */
function BotCheckNote({ check }: { check: BotThreadCheck }) {
	return (
		<div className="bot-check small">
			<BotCheckBadge check={check} />{' '}
			<span className="muted">
				{check.error ? 'Review' : `The ${SKEPTIC}`} checked this against the code ({check.model}):
			</span>{' '}
			<span className="selectable">{check.reason}</span>
			{!!check.unread?.length && (
				<span className="muted" title="The check names lines it never read, so treat those parts as guesses.">
					{' '}
					(cites lines it didn't read: {check.unread.join(', ')})
				</span>
			)}
		</div>
	)
}

/**
 * A GitHub comment's text. Third-party: GitHub's HTML, sanitised again by GitHubHtml (bots like CodeRabbit write HTML
 * and folded sections), else the body as written, as plain text. `className` styles the plain-text form.
 */
function CommentBody({ c, className }: { c: { body: string; bodyTruncated: boolean; html?: string }; className: string }) {
	if (c.html !== undefined)
		return (
			<>
				<GitHubHtml html={c.html} empty={NOTHING_VISIBLE} className="gh-html" />
				<CommentSource c={c} />
			</>
		)
	return (
		<div className={`${className} selectable`}>
			{c.body}
			{c.bodyTruncated && <span className="muted"> …(truncated)</span>}
		</div>
	)
}

/**
 * Under a comment shown from GitHub's HTML: what the rendering may leave out of what the AI reviewer reads. "HTML notes"
 * appears when the comment has `<!-- -->` notes (see hiddenNotes); "Source" is always there, the comment as written,
 * which is exactly what the AI gets (it also holds what no note check catches, like an unused link definition).
 */
function CommentSource({ c }: { c: { body: string; bodyTruncated: boolean; html?: string } }) {
	const [view, setView] = useState<'notes' | 'source' | null>(null)
	const notes = hiddenNotes(c)
	const toggle = (v: 'notes' | 'source') => setView((x) => (x === v ? null : v))
	return (
		<div className="hidden-notes small">
			{notes.length > 0 && (
				<button
					className="btn small ghost"
					onClick={() => toggle('notes')}
					aria-expanded={view === 'notes'}
					title="HTML comments (<!-- -->) in this comment as written. GitHub hides them, except in code, so you may not have seen them; the AI reviewer reads them all."
				>
					{view === 'notes' ? '▾' : '▸'} HTML notes: {notes.length}
				</button>
			)}
			<button
				className="btn small ghost"
				onClick={() => toggle('source')}
				aria-expanded={view === 'source'}
				title="The comment as written, which is what the AI reviewer reads."
			>
				{view === 'source' ? '▾' : '▸'} Source
			</button>
			{view === 'notes' && (
				<pre className="hidden-notes-text selectable">
					{notes
						.map((n) =>
							n.endsWith('-->') ? n : `${n} …(${c.bodyTruncated ? 'cut off: the comment is longer than Review keeps' : 'no closing -->'})`,
						)
						.join('\n\n')}
				</pre>
			)}
			{view === 'source' && (
				<pre className="hidden-notes-text selectable">
					{c.body}
					{c.bodyTruncated && '\n…(truncated: the comment is longer than Review keeps)'}
				</pre>
			)}
		</div>
	)
}

/** One GitHub comment inside an inline card: author, time, text. */
export function InlineReply({ c }: { c: DiscussionComment }) {
	return (
		<div className="ic-reply">
			<div className="ic-head small">
				<b className="ic-who gh">{c.author ?? 'unknown user'}</b>
				<BotTag bot={c.bot} />
				{c.pending && <span className="ic-state">Pending · only you</span>}
				{c.createdAt && (
					<span className="muted" title={new Date(c.createdAt).toLocaleString()}>
						{ago(c.createdAt)}
					</span>
				)}
			</div>
			<CommentBody c={c} className="ic-body" />
		</div>
	)
}

function StatusPills({ t }: { t: DiscussionThread }) {
	return (
		<>
			{t.resolved === true ? (
				<span className="gh-pill resolved" title={t.resolvedBy ? `Resolved by ${t.resolvedBy}` : undefined}>
					Resolved{t.resolvedBy ? ` by ${t.resolvedBy}` : ''}
				</span>
			) : t.resolved === false ? (
				<span className="gh-pill open">Open</span>
			) : (
				<span className="gh-pill" title="GitHub reports resolved state only to requests with a token">
					Resolution unknown
				</span>
			)}
			{t.outdated && (
				<span className="gh-pill outdated" title="GitHub marks it outdated: the code it was written on has changed. It may still be open.">
					Outdated
				</span>
			)}
		</>
	)
}

export function CommentView({ c }: { c: DiscussionComment }) {
	return (
		<div className="gh-comment">
			<div className="gh-comment-head small">
				<b>{c.author ?? 'unknown user'}</b>
				<BotTag bot={c.bot} />
				{c.association && c.association !== 'NONE' && <span className="muted">{c.association.toLowerCase()}</span>}
				{c.pending && <span className="gh-pill">Pending · only you</span>}
				{c.createdAt && <span className="muted">{new Date(c.createdAt).toLocaleString()}</span>}
			</div>
			<CommentBody c={c} className="gh-comment-body" />
		</div>
	)
}

export function hunkTail(h: string): string {
	return h.split('\n').slice(-6).join('\n')
}

export type ReplyFn = (threadId: string, body: string, resolve: boolean) => Promise<string | null> // returns why it failed, or null
// An AI draft of your reply. `onSent` is told what went out of it, for Outcomes (issue #289).
export type DraftFn = (threadId: string) => Promise<{ text: string; onSent(sent: string): void } | { error: string }>

/**
 * Reply to a GitHub thread and/or resolve it. Needs a token, which is also what tells us the thread's resolved state.
 * `onDraft` asks the AI for a draft, which only fills the box: you edit it and press Reply yourself. It is offered up
 * front only when the thread waits for your answer (`asked`); elsewhere only once you open the box to reply.
 * `modelPicker` picks the model for questions, which writes the draft.
 */
export function ThreadReplyBox({
	t,
	onReply,
	onDraft,
	modelPicker,
	asked = false,
	refute = false,
	suggest,
}: {
	t: DiscussionThread
	onReply: ReplyFn
	onDraft?: DraftFn
	modelPicker?: ReactNode
	asked?: boolean
	refute?: boolean // a bot started it and Review's check found it likely wrong: offer a draft that says why
	suggest?: SuggestHandlers // what the latest run would say here (issue #373)
}) {
	const suggestion = suggest?.get(t.id)
	const [handled, setHandled] = useState<string | null>(null) // the suggestion sent or skipped here, until the list is read again
	const [open, setOpen] = useState(false)
	const [text, setText] = useState('')
	const [busy, setBusy] = useState(false)
	const [drafting, setDrafting] = useState(false)
	// The AI's draft in the box: what you had typed before it, and the draft as it came.
	const [draftIn, setDraftIn] = useState<{ before: string; text: string; onSent(sent: string): void } | null>(null)
	const drafted = draftIn !== null
	const [error, setError] = useState<string | null>(null)
	const ref = useRef<HTMLTextAreaElement>(null)
	const mention = useMentionCommand(text, ref, (next) => setText(next))
	if (t.resolved === null) return null
	const resolvable = t.resolved === false && t.id !== CONVERSATION_THREAD // the conversation has nothing to resolve
	const key = suggestion && `${suggestion.threadId}:${suggestion.newest}`
	if (suggestion && suggest && !open && handled !== key)
		return <SuggestedReply key={key} s={suggestion} handlers={suggest} onReply={onReply} onDone={() => setHandled(key!)} />
	// What you already typed stays; the draft goes after it.
	const draft = async (): Promise<void> => {
		if (!onDraft || drafting) return
		setOpen(true)
		setDrafting(true)
		setError(null)
		announce('Drafting a reply…', 'progress')
		const r = await onDraft(t.id)
		setDrafting(false)
		if ('error' in r) {
			announce(`The AI couldn’t draft a reply: ${r.error}`, 'result')
			return setError(r.error)
		}
		announce('Draft ready in the reply box. Nothing is sent until you press Reply.', 'result')
		setText((x) => (x.trim() ? `${x.trimEnd()}\n\n${r.text}` : r.text))
		setDraftIn({ before: text.trim(), text: r.text, onSent: r.onSent })
		requestAnimationFrame(() => ref.current?.focus())
	}
	const draftButton = onDraft && (
		<button
			className={`btn small ${open ? 'ghost' : ''}`}
			onClick={() => void draft()}
			disabled={drafting || busy}
			title={
				refute
					? "Your model for questions drafts a reply saying why the bot's comment doesn't hold, from Review's check and the code. Nothing is sent until you press Reply."
					: 'Your model for questions drafts a reply from the thread and the code. Nothing is sent until you press Reply.'
			}
		>
			{drafting ? (
				<>
					<BlockMark activity="reasoning" size={12} /> Drafting…
				</>
			) : open ? (
				'Draft with AI'
			) : refute ? (
				'Draft why it’s wrong'
			) : (
				'Draft reply'
			)}
		</button>
	)
	const send = async (resolve: boolean): Promise<void> => {
		if (busy || (!text.trim() && !resolve)) return
		// A reply is posted right away, and drafted ones quote code: say what looks private before it goes.
		const leaks = findLeaks(text)
		if (leaks.length && !window.confirm(`This reply has ${describeLeaks(leaks)}. Post it on GitHub anyway?`)) return
		setBusy(true)
		setError(null)
		const problem = await onReply(t.id, text.trim(), resolve)
		setBusy(false)
		if (problem) return setError(problem)
		if (draftIn) {
			// Only what came after the text you had typed before the draft is measured against it.
			const sent = text.trim()
			const fromDraft = (draftIn.before && sent.startsWith(draftIn.before) ? sent.slice(draftIn.before.length) : sent).trim()
			if (fromDraft) draftIn.onSent(fromDraft)
		}
		setText('')
		setDraftIn(null)
		setOpen(false)
	}
	if (!open)
		return (
			<div className="ask-actions reply-actions">
				<button className="btn small ghost" onClick={() => setOpen(true)}>
					Reply
				</button>
				{(asked || refute) && draftButton}
				{resolvable && (
					<button className="btn small ghost" onClick={() => void send(true)} disabled={busy}>
						{busy ? 'Resolving…' : 'Resolve'}
					</button>
				)}
				{error && <span className="small error-text">{error}</span>}
			</div>
		)
	return (
		<div className="ask-box reply-box">
			<textarea
				ref={ref}
				autoFocus
				value={text}
				rows={drafted ? 5 : 2}
				readOnly={drafting}
				placeholder={drafting ? 'Drafting a reply…' : 'Reply on GitHub (⌘↵ to send)'}
				onChange={(e) => {
					setText(e.target.value)
					if (!e.target.value.trim()) setDraftIn(null) // emptied: what you type next is yours, and the draft wasn't sent
				}}
				onKeyDown={(e) => {
					if (mention.onKeyDown(e) || tabKey(e)) return
					if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
						e.preventDefault()
						void send(false)
					} else if (e.key === 'Escape') {
						e.preventDefault()
						setOpen(false)
					}
				}}
			/>
			{mention.panel}
			{error && <p className="small error-text">{error}</p>}
			<div className="ask-actions">
				<span className="muted small">
					{drafted && text.trim() ? 'Drafted by AI: check it before you send. ' : ''}Posted to GitHub right away (or added to your pending
					review, if you have one).
				</span>
				<span className="spacer" />
				{onDraft && modelPicker}
				{draftButton}
				<button className="btn small ghost" onClick={() => setOpen(false)} disabled={busy}>
					Cancel
				</button>
				{resolvable && (
					<button className="btn small" onClick={() => void send(true)} disabled={busy}>
						{text.trim() ? 'Reply and resolve' : 'Resolve'}
					</button>
				)}
				<button className="btn small primary" onClick={() => void send(false)} disabled={busy || !text.trim()}>
					{busy ? 'Sending…' : 'Reply'}
				</button>
			</div>
		</div>
	)
}

/** Replies a card leaves out, linked to GitHub. */
/**
 * A thread on a file that isn't in this snapshot, so it can't open in the code: its comments open here instead, in
 * full (folded sections, hidden-text notes), rather than leaving only the preview.
 */
function ReadHere({
	t,
	children,
	onReply,
	suggest,
}: {
	t: DiscussionThread
	children: ReactNode
	onReply?: ReplyFn
	suggest?: SuggestHandlers
}) {
	const [open, setOpen] = useState(false)
	return (
		<div className="comment-item static">
			{children}
			<div className="read-here">
				<button className="btn small ghost" onClick={() => setOpen((x) => !x)} aria-expanded={open}>
					{open ? '▾ Hide comments' : '▸ Read here'}
				</button>
				{t.url && (
					<a className="btn small ghost" href={t.url} target="_blank" rel="noreferrer" title="Open on GitHub">
						↗ GitHub
					</a>
				)}
			</div>
			{open && (
				<div className="gh-thread">
					{t.comments.map((c) => (
						<CommentView key={c.id} c={c} />
					))}
					<MoreOnGitHub t={t} />
				</div>
			)}
			{onReply && suggest?.get(t.id) && <ThreadReplyBox t={t} onReply={onReply} suggest={suggest} />}
		</div>
	)
}

export function MoreOnGitHub({ t }: { t: DiscussionThread }) {
	if (!t.commentsOmitted) return null
	return <div className="muted small">{count(t.commentsOmitted, 'more reply', 'more replies')} on GitHub.</div>
}

/**
 * Someone else's thread on GitHub, read-only, in the code: who started it, its state, and the replies. Resolved threads
 * start as one line. Threads started by your own published comments are shown on your comment card instead.
 */
export function ThreadCard({
	thread: t,
	onReply,
	onDraft,
	modelPicker,
	mine,
	check,
	suggest,
}: {
	thread: DiscussionThread
	onReply?: ReplyFn
	onDraft?: DraftFn
	modelPicker?: ReactNode
	mine?: MyLastReview | null
	check?: BotThreadCheck // the newest run's check of the bot comment that started it
	suggest?: SuggestHandlers
}) {
	const from = firstNew(t.comments, mine)
	const asked = asksYou(t, mine?.viewer ?? null)
	const [open, setOpen] = useState(t.resolved !== true || from >= 0)
	const [root, ...replies] = t.comments
	return (
		<div className={`ic ic-gh ${t.resolved ? 'is-resolved' : ''}`} data-item={t.id} onMouseUp={(e) => e.stopPropagation()}>
			<div className="ic-head">
				<button className="ic-toggle" onClick={() => setOpen((x) => !x)} aria-expanded={open} title={open ? 'Collapse' : 'Expand'}>
					{open ? '▾' : '▸'}
				</button>
				<b className="ic-who gh">{root?.author ?? 'unknown user'}</b>
				<BotTag bot={root?.bot} />
				{check && <BotCheckBadge check={check} />}
				<ThreadState t={t} />
				{asked && <AsksYou />}
				{from === 0 && <span className="ic-state accent">New since your review</span>}
				{!open && root && <span className="ellipsis muted">{commentText(root).split('\n')[0]}</span>}
				{open && root?.createdAt && (
					<span className="muted small" title={new Date(root.createdAt).toLocaleString()}>
						{ago(root.createdAt)}
					</span>
				)}
				<span className="spacer" />
				{!open && replies.length + t.commentsOmitted > 0 && (
					<span className="muted small nowrap">{count(replies.length + t.commentsOmitted, 'reply', 'replies')}</span>
				)}
				{t.url && (
					<a className="btn small ghost" href={t.url} target="_blank" rel="noreferrer" title="Open on GitHub">
						↗
					</a>
				)}
			</div>
			{open && (
				<>
					{t.unplaced && (
						<div className="muted small">
							{t.unplaced}
							{t.originalLine !== null && ` Written on line ${t.originalLine}${t.side === 'old' ? ' of the old version' : ''}.`}
						</div>
					)}
					{t.unplaced && t.diffHunk && <pre className="outdated-code">{hunkTail(t.diffHunk)}</pre>}
					{root && <CommentBody c={root} className="ic-body" />}
					{check && <BotCheckNote check={check} />}
					{replies.map((c, i) => (
						<div key={c.id}>
							{i + 1 === from && <NewSinceDivider />}
							<InlineReply c={c} />
						</div>
					))}
					<MoreOnGitHub t={t} />
					{onReply && (
						<ThreadReplyBox
							t={t}
							onReply={onReply}
							onDraft={onDraft}
							modelPicker={modelPicker}
							asked={asked}
							refute={check?.verdict === 'wrong' && !check.error}
							suggest={suggest}
						/>
					)}
				</>
			)}
		</div>
	)
}

export function placeLabel(t: DiscussionThread): string {
	const p = t.placed
	if (!p) return t.originalLine !== null ? `was line ${t.originalLine}` : 'not shown at a line'
	if (p.startLine === null || p.endLine === null) return 'Whole file'
	return `${t.side === 'old' ? 'old ' : ''}${rangeLabel({ start: p.startLine, end: p.endLine })}`
}

/** "Since your review on 24 Oct (changes requested): 2 replied · 1 code changed · 3 no response", leaving out what is zero. */
function SinceLine({ mine, since, comments }: { mine: MyLastReview; since: Array<SinceMine>; comments: number }) {
	const n = (k: SinceMine): number => since.filter((x) => x === k).length
	const parts = [
		n('asked') && `${n('asked')} ask${n('asked') === 1 ? 's' : ''} you`,
		n('replied') && `${n('replied')} replied`,
		n('changed') && `${n('changed')} code changed`,
		n('waiting') && `${n('waiting')} no response`,
		n('new') && count(n('new'), 'new thread'),
		comments && count(comments, 'new review or comment', 'new reviews and comments'),
	].filter(Boolean)
	const when = new Date(mine.at).toLocaleDateString([], { day: 'numeric', month: 'short' })
	return (
		<div className="since-line small">
			<b>
				Since your{' '}
				{mine.url ? (
					<a href={mine.url} target="_blank" rel="noreferrer" title="Open your review on GitHub">
						review
					</a>
				) : (
					'review'
				)}{' '}
				on {when}
			</b>{' '}
			<span className="muted">
				({reviewState(mine.state)}
				{mine.commit ? ` on ${mine.commit.slice(0, 7)}` : ''}, {ago(mine.at)})
			</span>
			: {parts.length ? parts.join(' · ') : 'nothing new'}
		</div>
	)
}

interface PanelProps {
	discussion: Discussion | null
	loading: boolean
	files: Array<ChangedFile>
	onRefresh(): void
	onOpen(t: DiscussionThread): void
	onConnect(): void
	botChecks?: ReadonlyMap<string, BotThreadCheck> // the newest run's checks of bot threads, by thread id
	onReply?: ReplyFn // for suggested replies in threads that can't open in the code
	suggest?: SuggestHandlers
	onWalk?(): void // go through the suggested replies one by one
}

/** Everything already said on the PR: threads by file (open first), review summaries and the conversation. */
export function DiscussionPanel({
	discussion: d,
	loading,
	files,
	onRefresh,
	onOpen,
	onConnect,
	botChecks,
	onReply,
	suggest,
	onWalk,
}: PanelProps) {
	const order = new Map(files.map((f, i) => [f.key, i]))
	const rank = (t: DiscussionThread): number => (t.resolved === true ? 2 : t.resolved === null ? 1 : 0)
	const threads = [...(d?.threads ?? [])].sort(
		(a, b) =>
			rank(a) - rank(b) ||
			(order.get(a.fileKey ?? '') ?? 1e9) - (order.get(b.fileKey ?? '') ?? 1e9) ||
			a.path.localeCompare(b.path) ||
			(a.placed?.startLine ?? a.originalLine ?? 0) - (b.placed?.startLine ?? b.originalLine ?? 0),
	)
	const openCount = threads.filter((t) => t.resolved === false).length
	const known = threads.some((t) => t.resolved !== null) // without a token GitHub doesn't say what's resolved
	const mine = d?.mine ?? null
	// Without a review to count from, only questions waiting for you are marked.
	const since = new Map(
		threads.flatMap((t) => {
			const s = mine ? sinceMine(t, mine) : asksYou(t, d?.viewer ?? null) ? 'asked' : null
			return s ? [[t.id, s] as const] : []
		}),
	)
	// Since your last review comes first when you have one, so a second round opens on what happened since.
	const [stored, setState] = useStored<ThreadFilter>('review.threadFilter', 'since', THREAD_FILTERS)
	const state = stored === 'since' ? (mine ? 'since' : 'all') : known ? stored : 'all'
	const [author, setAuthor] = useState<string | null>(null)
	const authors = [
		...new Set(
			[...threads.flatMap((t) => t.comments), ...(d?.reviews ?? []), ...(d?.conversation ?? [])].flatMap((x) =>
				x.author ? [x.author] : [],
			),
		),
	].sort((a, b) => a.localeCompare(b))
	const who = author && authors.includes(author) ? author : null
	const shown = threads.filter((t) => matchesThread(t, state, who, mine))
	if (state === 'since') shown.sort((a, b) => SINCE_ORDER[since.get(a.id)!] - SINCE_ORDER[since.get(b.id)!])
	// Reviews and the conversation have no open/resolved state, so they show under "All", and under "Since your review"
	// when someone else wrote them after it.
	const newer = <T extends { author: string | null; createdAt?: string | null; submittedAt?: string | null }>(xs: Array<T>): Array<T> =>
		mine ? xs.filter((x) => isNewSince(x, mine) && x.author !== mine.viewer) : []
	const newReviews = newer(d?.reviews ?? [])
	const newConversation = newer(d?.conversation ?? [])
	const showReviews = (state === 'all' ? (d?.reviews ?? []) : state === 'since' ? newReviews : []).filter((r) => !who || r.author === who)
	const showConversation = (state === 'all' ? (d?.conversation ?? []) : state === 'since' ? newConversation : []).filter(
		(c) => !who || c.author === who,
	)
	// The conversation's questions to you (issue #398) are flagged, and put it first under "Since your review". The reply
	// the AI suggests to it waits under its comments.
	const asked = d ? conversationAsks(d) : new Set<string>()
	const convThread = d ? conversationThread(d) : null
	const conversation = showConversation.length > 0 && (
		<section>
			<div className="section-title">Conversation · {showConversation.length}</div>
			{showConversation.map((c) => (
				<div key={c.id} className="gh-thread">
					{asked.has(c.id) && <AsksYou />}
					<CommentView c={c} />
				</div>
			))}
			{onReply && convThread && suggest?.get(CONVERSATION_THREAD) && <ThreadReplyBox t={convThread} onReply={onReply} suggest={suggest} />}
		</section>
	)
	const conversationFirst = state === 'since' && asked.size > 0
	const narrowed = state !== 'all' || !!who
	return (
		<div className="comments">
			<div className="gh-status small">
				<span className="muted">
					{loading
						? 'Reading from GitHub…'
						: d
							? `Read ${new Date(d.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · doesn’t update by itself`
							: ''}
				</span>
				<span className="spacer" />
				{onWalk && (
					<button className="btn small primary" onClick={onWalk}>
						Go through suggested replies
					</button>
				)}
				<button className="btn small" onClick={onRefresh} disabled={loading}>
					Refresh
				</button>
			</div>
			{d?.reason && (
				<div className={`gh-reason small ${d.status === 'unavailable' ? 'error-text' : 'warn-text'}`}>
					{d.reason}
					{d.threads.some((t) => t.resolved === null) && (
						<>
							{' '}
							<button className="link" onClick={onConnect}>
								Connect GitHub
							</button>
						</>
					)}
				</div>
			)}
			{mine && (
				<SinceLine
					mine={mine}
					since={[...since.values(), ...[...asked].map((): SinceMine => 'asked')]}
					comments={newReviews.length + newConversation.length - asked.size}
				/>
			)}
			{(threads.length > 0 || authors.length > 1 || mine) && (
				<div className="list-tools">
					{(known || mine) && (
						<div className="seg" role="tablist" aria-label="Thread state">
							{(
								[
									...(mine ? ([['since', 'Since your review', since.size]] as const) : []),
									['all', 'All', threads.length],
									...(known
										? ([
												['open', 'Open', openCount],
												['resolved', 'Resolved', threads.filter((t) => t.resolved === true).length],
											] as const)
										: []),
								] as const
							).map(([k, label, n]) => (
								<button key={k} role="tab" aria-selected={state === k} className={state === k ? 'on' : ''} onClick={() => setState(k)}>
									{label} <span className="count">{n}</span>
								</button>
							))}
						</div>
					)}
					{authors.length > 1 && (
						<select value={who ?? ''} onChange={(e) => setAuthor(e.target.value || null)} aria-label="Author">
							<option value="">Everyone</option>
							{authors.map((a) => (
								<option key={a} value={a}>
									{a}
								</option>
							))}
						</select>
					)}
				</div>
			)}
			<div className="comments-list">
				{d && d.status !== 'unavailable' && !threads.length && !d.reviews.length && !d.conversation.length && (
					<div className="muted pad small">No review comments or conversation on this pull request yet.</div>
				)}
				{narrowed && !shown.length && !showReviews.length && !showConversation.length && (
					<div className="muted pad small">
						{state === 'since' && !who ? 'Nothing new since your review.' : 'Nothing matches.'}{' '}
						<button
							className="link"
							onClick={() => {
								setState('all')
								setAuthor(null)
							}}
						>
							Clear filters
						</button>
					</div>
				)}
				{conversationFirst && conversation}
				{shown.length > 0 && (
					<section>
						<div className="section-title">
							Threads · {shown.length}
							{!narrowed && openCount ? ` · ${openCount} open` : ''}
						</div>
						{shown.map((t) => {
							const st = since.get(t.id)
							const from = firstNew(t.comments, mine)
							const fresh = from > 0 ? t.comments.slice(from).filter((c) => c.author !== mine?.viewer) : []
							const last = fresh[fresh.length - 1]
							const row = (
								<>
									<div className="ci-loc">
										<span className="mono ellipsis">{t.path}</span>
										<span className="muted small nowrap">{placeLabel(t)}</span>
									</div>
									<div className="gh-pills">
										{st && (
											<span className={`gh-pill since-${st}`} title={SINCE_TITLE[st]}>
												{SINCE_LABEL[st]}
											</span>
										)}
										<StatusPills t={t} />
										{botChecks?.get(t.id) && <BotCheckBadge check={botChecks.get(t.id)!} />}
										{!t.placed && t.fileKey && <span className="gh-pill">Listed with the file</span>}
										{suggest?.get(t.id) && <span className="gh-pill accent">Reply suggested</span>}
									</div>
									<div className="ci-body">
										<b>{t.comments[0]?.author ?? 'unknown user'}:</b> {t.comments[0] && commentText(t.comments[0])}
									</div>
									{last && (
										<div className="ci-body ci-new">
											<b>{last.author ?? 'unknown user'}:</b> {commentText(last)}
										</div>
									)}
									{t.comments.length + t.commentsOmitted > 1 && (
										<div className="muted small">
											{count(t.comments.length - 1 + t.commentsOmitted, 'reply', 'replies')}
											{fresh.length ? `, ${fresh.length} new` : ''}
										</div>
									)}
								</>
							)
							return t.fileKey ? (
								<button key={t.id} className="comment-item" onClick={() => onOpen(t)}>
									{row}
								</button>
							) : (
								<ReadHere key={t.id} t={t} onReply={onReply} suggest={suggest}>
									{row}
								</ReadHere>
							)
						})}
					</section>
				)}
				{showReviews.length > 0 && (
					<section>
						<div className="section-title">Reviews · {showReviews.length}</div>
						{showReviews.map((r) => (
							<div key={r.id} className="gh-thread">
								<div className="gh-comment-head small">
									<b>{r.author ?? 'unknown user'}</b>
									<BotTag bot={r.bot} />
									<span className={`gh-pill ${r.state === 'APPROVED' ? 'resolved' : r.state === 'CHANGES_REQUESTED' ? 'open' : ''}`}>
										{r.state.toLowerCase().replace(/_/g, ' ')}
									</span>
									{r.submittedAt && <span className="muted">{new Date(r.submittedAt).toLocaleString()}</span>}
									<span className="spacer" />
									{r.url && (
										<a className="btn small ghost" href={r.url} target="_blank" rel="noreferrer">
											↗
										</a>
									)}
								</div>
								{r.body && <CommentBody c={r} className="gh-comment-body" />}
							</div>
						))}
					</section>
				)}
				{!conversationFirst && conversation}
			</div>
		</div>
	)
}
