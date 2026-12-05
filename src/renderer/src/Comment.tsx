import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Anchor, CodeQuestion, CommentDraft, DiscussionThread, MyLastReview, ReviewComment } from '../../shared/types.ts'
import { BlockMark } from './BlockMark.tsx'
import { speakable, speaker, useAnnounceNew, useAnnounceWait } from './announce.ts'
import { SpeakerHeading } from './SpeakerHeading.tsx'
import {
	AlreadyDiscussed,
	AsksYou,
	firstNew,
	InlineReply,
	MoreOnGitHub,
	NewSinceDivider,
	ThreadReplyBox,
	ThreadState,
	type DraftFn,
	type ReplyFn,
} from './Discussion.tsx'
import { useGifCommand } from './GifPicker.tsx'
import { useMentionCommand } from './Mention.tsx'
import { tabKey } from './tabKey.ts'
import { asksYou } from './discussed.ts'
import type { SuggestHandlers } from './suggestions.ts'
import { rangeLabel } from './diffModel.ts'
import { RichText } from './RichText.tsx'
import { AnswerText } from './CodeText.tsx'

export function anchorLabel(a: Anchor): string {
	if (a.side === null || a.startLine === null || a.endLine === null) return 'File comment'
	return `${a.side === 'old' ? 'Old' : 'New'} · ${rangeLabel({ start: a.startLine, end: a.endLine })}`
}

/** The code an outdated comment was written on, with its old line numbers. */
export function OutdatedCode({ comment: c }: { comment: ReviewComment }) {
	const from = c.carried
	if (!from?.outdated) return null
	const a = from.anchor
	return (
		<div className="outdated">
			<div className="muted small">
				{from.outdated.reason} Written on {a.headSha.slice(0, 7)}
				{a.side === 'old' ? ' (old version)' : ''}.
			</div>
			{from.outdated.code.length > 0 && (
				<pre className="outdated-code">
					{from.outdated.code.map((l, i) => (
						<div key={i}>
							<span className="oln">{(a.startLine ?? 0) + i}</span>
							{l}
						</div>
					))}
				</pre>
			)}
		</div>
	)
}

export function anchorPath(a: Anchor): string {
	if (a.side === 'old' && a.oldPath) return a.oldPath
	return (a.newPath ?? a.oldPath) as string
}

interface ComposerProps {
	draft: CommentDraft
	discussed: Array<DiscussionThread>
	extending: boolean
	onChange(body: string): void
	onSubmit(): void
	onKeep(): void
	onDiscard(): void
	onToggleExtend?(): void
	onAskAi?(): void // drafts made from an AI finding: ask the model about it
	onAskCode?(): void // a new comment on selected lines: send the text to the AI as a question instead
	askCodeDisabled?: string | null // why the question can't be sent now (no model chosen…)
	askCodeModel?: string | null // the model that answers
	modelPicker?: ReactNode // the picker for that model
	asking?: ReactNode // Ask AI about the finding it was made from, open in the card
}

export function Composer({
	draft,
	discussed,
	extending,
	onChange,
	onSubmit,
	onKeep,
	onDiscard,
	onToggleExtend,
	onAskAi,
	onAskCode,
	askCodeDisabled,
	askCodeModel,
	modelPicker,
	asking,
}: ComposerProps) {
	const ref = useRef<HTMLTextAreaElement>(null)
	useEffect(() => {
		ref.current?.focus({ preventScroll: true })
	}, [draft.id])
	const gif = useGifCommand(draft.body, ref, (next) => onChange(next))
	const mention = useMentionCommand(draft.body, ref, (next) => onChange(next))
	const a = draft.anchor
	const editing = draft.commentId !== null
	return (
		<div className="composer" data-item={draft.id} onMouseUp={(e) => e.stopPropagation()}>
			<div className="composer-head">
				<b className="ic-who you">You</b>
				<span className="muted small" title={anchorPath(a)}>
					{draft.replyTo
						? 'Replying in the earlier thread on these lines'
						: `${editing ? 'Editing' : 'Commenting on'} ${a.side ? rangeLabel({ start: a.startLine!, end: a.endLine! }) : 'the whole file'}${a.side === 'old' ? ' of the old version' : ''}`}
				</span>
				<span className="spacer" />
				{onToggleExtend && a.side && (
					<button
						className={`btn small ghost ${extending ? 'on' : ''}`}
						onClick={onToggleExtend}
						aria-pressed={extending}
						title="Then click another line number on the same side"
					>
						{extending ? 'Click a line number…' : 'Extend range'}
					</button>
				)}
			</div>
			<AlreadyDiscussed threads={discussed} />
			<div className="gif-anchor">
				<textarea
					ref={ref}
					value={draft.body}
					placeholder={
						editing
							? 'Edit comment (type /gif and a word for a GIF)'
							: onAskCode
								? 'Leave a comment, or ask the AI about these lines (⌥↵)'
								: 'Leave a comment (type /gif and a word for a GIF)'
					}
					rows={3}
					onChange={(e) => onChange(e.target.value)}
					onKeyDown={(e) => {
						if (gif.onKeyDown(e) || mention.onKeyDown(e) || tabKey(e)) return
						if (e.key === 'Enter' && e.altKey && onAskCode) {
							e.preventDefault()
							if (draft.body.trim() && !askCodeDisabled) onAskCode()
						} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
							e.preventDefault()
							onSubmit()
						} else if (e.key === 'Escape') {
							e.preventDefault()
							onKeep()
						}
					}}
				/>
				{gif.panel}
				{mention.panel}
			</div>
			<div className="composer-actions">
				<span className="muted small">⌘↵ to {editing ? 'update' : 'add'} · Esc to close · Tab indents</span>
				<span className="spacer" />
				{onAskAi && <AskAiButton onClick={onAskAi} open={!!asking} />}
				<button className="btn small ghost" onClick={onDiscard}>
					{editing ? 'Discard edit' : 'Discard'}
				</button>
				{onAskCode && modelPicker}
				{onAskCode && (
					<button
						className="btn small"
						onClick={onAskCode}
						disabled={!draft.body.trim() || !!askCodeDisabled}
						title={
							askCodeDisabled ?? `Ask ${askCodeModel ?? 'the AI'} about these lines, with the code around them. Only you see the answer.`
						}
					>
						Ask AI
					</button>
				)}
				<button className="btn small" onClick={onKeep} title="Close and keep the text as an unfinished draft">
					Keep draft
				</button>
				<button className="btn small primary" onClick={onSubmit} disabled={!draft.body.trim()}>
					{editing ? 'Update comment' : 'Add comment'}
				</button>
			</div>
			{asking}
		</div>
	)
}

/** A comment's state on GitHub, in a PR review. */
export interface PostedState {
	url: string | null // its published copy; null: not posted yet
	edited: boolean // changed here since it was posted
	thread: DiscussionThread | null // the thread it started, once the discussion is read
	inThread?: boolean // a reply (issue #373) that its thread on GitHub shows, so it is read there
}

interface CardProps {
	comment: ReviewComment
	posted: PostedState | null // null outside PR reviews, where nothing is posted
	pendingEdit: boolean
	discussed: Array<DiscussionThread>
	onEdit(): void
	onDelete(): void
	onAskAi?(): void // comments made from an AI finding: ask the model about it
	onReply?: ReplyFn // reply to / resolve the GitHub thread it started
	onDraft?: DraftFn // an AI draft of your reply in that thread
	modelPicker?: React.ReactNode // the model for questions, which writes the draft
	mine?: MyLastReview | null // your last review on the PR, to mark the replies since
	asking?: ReactNode // Ask AI about the finding it was made from, open in the card
	suggest?: SuggestHandlers // what the latest run would say in the thread it started (issue #373)
	held?: ReactNode // the reviewers disagreed about the finding it was made from (issue #403): shown to you, never posted
}

/** Where your comment stands: only here, on GitHub, or on GitHub with a newer edit not sent yet. */
function SentState({ posted }: { posted: PostedState }) {
	if (!posted.url) return <span className="ic-state">Not posted</span>
	return (
		<>
			<a className="ic-state gh" href={posted.url} target="_blank" rel="noreferrer" title="Open on GitHub">
				On GitHub ↗
			</a>
			{posted.edited && (
				<span className="ic-state accent" title="Publish to update the copy on GitHub">
					Edit not posted
				</span>
			)}
		</>
	)
}

function AskAiButton({ onClick, open }: { onClick(): void; open: boolean }) {
	return (
		<button
			className={`btn small ghost ${open ? 'on' : ''}`}
			onClick={onClick}
			aria-pressed={open}
			title="Ask the model that raised this finding a question about it. Only you see the conversation."
		>
			Ask AI
		</button>
	)
}

export function CommentCard({
	comment,
	posted,
	pendingEdit,
	discussed,
	onEdit,
	onDelete,
	onAskAi,
	onReply,
	onDraft,
	modelPicker,
	mine,
	asking,
	suggest,
	held,
}: CardProps) {
	const thread = posted?.thread ?? null
	const replies = thread ? thread.comments.slice(1) : []
	const from = thread ? firstNew(thread.comments, mine) : -1
	const asked = !!thread && asksYou(thread, mine?.viewer ?? null)
	return (
		<div className="ic ic-you" data-item={comment.id} onMouseUp={(e) => e.stopPropagation()}>
			<div className="ic-head">
				<b className="ic-who you">You</b>
				{posted && <SentState posted={posted} />}
				{thread && <ThreadState t={thread} />}
				{asked && <AsksYou />}
				{comment.carried?.outdated && !thread?.outdated && (
					<span className="ic-state warn" title={comment.carried.outdated.reason}>
						Outdated
					</span>
				)}
				{pendingEdit && <span className="ic-state accent">Unsaved edit</span>}
				{comment.findingId && <span className="muted small">from AI</span>}
				{held && (
					<span className="ic-state warn" title="The reviewers disagreed about this finding. Read both sides below before you publish.">
						Reviewers disagree
					</span>
				)}
				{comment.replyTo && !posted?.url && (
					<span
						className="ic-state accent"
						title="Publishing posts it as a reply in the earlier thread on these lines, not as a new comment."
					>
						Reply in thread
					</span>
				)}
				<span className="spacer" />
				{onAskAi && <AskAiButton onClick={onAskAi} open={!!asking} />}
				<button className="btn small ghost" onClick={onEdit}>
					{pendingEdit ? 'Resume edit' : 'Edit'}
				</button>
				<button className="btn small ghost danger" onClick={onDelete}>
					Delete
				</button>
			</div>
			<OutdatedCode comment={comment} />
			<AlreadyDiscussed threads={discussed} />
			<RichText className="ic-body" text={comment.body} />
			{held && <div className="ic-held">{held}</div>}
			{replies.map((c, i) => (
				<div key={c.id}>
					{i + 1 === from && <NewSinceDivider />}
					<InlineReply c={c} />
				</div>
			))}
			{thread && <MoreOnGitHub t={thread} />}
			{thread && onReply && (
				<ThreadReplyBox t={thread} onReply={onReply} onDraft={onDraft} modelPicker={modelPicker} asked={asked} suggest={suggest} />
			)}
			{asking}
		</div>
	)
}

interface QuestionProps {
	question: CodeQuestion
	pending: boolean
	disabled: string | null
	modelPicker: ReactNode
	onAsk(text: string): Promise<string | null> // a follow-up; returns why it failed, or null
	onDelete(): void
}

/** Your private conversation with the AI about these lines: never posted. */
export function QuestionCard({ question: q, pending, disabled, modelPicker, onAsk, onDelete }: QuestionProps) {
	const [open, setOpen] = useState(true)
	const [text, setText] = useState('')
	const [error, setError] = useState<string | null>(null)
	const first = q.messages[0]
	useAnnounceWait(pending, 'Reading the code…')
	useAnnounceNew(
		q.messages,
		(m) => m.id,
		(m) =>
			m.role === 'you' ? null : m.error ? `The AI couldn’t answer: ${m.text}` : `${m.model ?? 'The AI'} answered: ${speakable(m.text)}`,
	)
	const send = async (): Promise<void> => {
		const t = text.trim()
		if (!t || pending) return
		setError(null)
		const problem = await onAsk(t)
		if (problem) setError(problem)
		else setText('')
	}
	return (
		<div className="ic ic-ai" data-item={q.id} onMouseUp={(e) => e.stopPropagation()}>
			<div className="ic-head">
				<button className="ic-toggle" onClick={() => setOpen((x) => !x)} aria-expanded={open} title={open ? 'Collapse' : 'Expand'}>
					{open ? '▾' : '▸'}
				</button>
				<b className="ic-who ai">Ask AI</b>
				<span className="ic-state" title="Only you see this; it is never posted">
					Private
				</span>
				{!open && first && <span className="ellipsis muted">{first.text.split('\n')[0]}</span>}
				<span className="spacer" />
				<button className="btn small ghost danger" onClick={onDelete} disabled={pending}>
					Delete
				</button>
			</div>
			{open && (
				<>
					{q.messages.map((m) => (
						<article key={m.id} className={`thread-msg ${m.role}${m.error ? ' error' : ''}`}>
							<SpeakerHeading>{speaker(m)}</SpeakerHeading>
							{m.role === 'ai' && m.model && (
								<div className="thread-meta" aria-hidden>
									{m.model}
								</div>
							)}
							<AnswerText text={m.text} path={q.anchor.newPath ?? q.anchor.oldPath} />
						</article>
					))}
					{pending && (
						<div className="thread-msg ai muted">
							<BlockMark activity="reasoning" size={14} /> Reading the code…
						</div>
					)}
					{!pending && (
						<div className="ask-box">
							<textarea
								value={text}
								rows={1}
								placeholder="Ask a follow-up (⌘↵ to send)"
								onChange={(e) => setText(e.target.value)}
								onKeyDown={(e) => {
									if (tabKey(e)) return
									if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
										e.preventDefault()
										void send()
									}
								}}
							/>
							{error && <p className="small error-text">{error}</p>}
							{text.trim() && (
								<div className="ask-actions">
									<span className="spacer" />
									{modelPicker}
									<button className="btn small primary" onClick={() => void send()} disabled={!!disabled} title={disabled ?? undefined}>
										Ask
									</button>
								</div>
							)}
						</div>
					)}
				</>
			)}
		</div>
	)
}

export function DraftStub({ draft, onResume, onDiscard }: { draft: CommentDraft; onResume(): void; onDiscard(): void }) {
	return (
		<div className="ic ic-you ic-draft" data-item={draft.id} onMouseUp={(e) => e.stopPropagation()}>
			<div className="ic-head">
				<b className="ic-who you">You</b>
				<span className="ic-state accent">Draft</span>
				<span className="ellipsis muted">{draft.body.split('\n')[0] || 'Empty'}</span>
				<span className="spacer" />
				<button className="btn small ghost" onClick={onDiscard}>
					Discard
				</button>
				<button className="btn small" onClick={onResume}>
					Resume
				</button>
			</div>
		</div>
	)
}
