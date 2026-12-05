import { useState } from 'react'
import { describeLeaks, findLeaks } from '../../shared/leaks.ts'
import { announce } from './announce.ts'
import { FixedPatchDetails } from './FixedPatch.tsx'
import type { SuggestHandlers, ThreadSuggestion } from './suggestions.ts'

/** A suggested reply in its thread: edit it, then send it, or skip it. */
export function SuggestedReply({
	s,
	handlers,
	onReply,
	onDone,
	autoFocus = false,
}: {
	s: ThreadSuggestion
	handlers: SuggestHandlers
	onReply(threadId: string, body: string, resolve: boolean): Promise<string | null>
	onDone(how: 'sent' | 'skipped'): void
	autoFocus?: boolean
}) {
	const [text, setText] = useState(() => handlers.edited(s)?.text ?? s.text)
	const [resolve, setResolve] = useState(() => handlers.edited(s)?.resolve ?? s.resolve)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const body = text.trim()
	const send = async (): Promise<void> => {
		if (busy || (!body && !resolve)) return
		const leaks = findLeaks(body)
		if (leaks.length && !window.confirm(`This reply has ${describeLeaks(leaks)}. Post it on GitHub anyway?`)) return
		setBusy(true)
		setError(null)
		const problem = await onReply(s.threadId, body, resolve)
		setBusy(false)
		if (problem) return setError(problem)
		const resolved = s.reply?.closes?.length ? 'the threads it agrees on resolved' : 'the thread resolved'
		announce(resolve ? (body ? `Reply sent, and ${resolved}.` : 'Thread resolved.') : 'Reply sent.', 'result')
		handlers.sent(s, body)
		onDone('sent')
	}
	const skip = async (): Promise<void> => {
		setBusy(true)
		const problem = await handlers.skip(s)
		setBusy(false)
		if (problem) return setError(problem)
		announce('Suggestion skipped.', 'result')
		onDone('skipped')
	}
	return (
		<div className="ask-box reply-box suggested-reply">
			<div className="small">
				<b>Suggested reply</b> <span className="muted">{s.note}</span>
			</div>
			{s.fixed && <FixedPatchDetails since={s.fixed.since} load={() => handlers.patch(s.fixed!)} />}
			<textarea
				value={text}
				rows={s.fixed ? 1 : 3}
				aria-label="Suggested reply"
				autoFocus={autoFocus}
				placeholder={s.fixed ? 'No reply: just resolve' : 'No reply'}
				disabled={busy}
				onChange={(e) => {
					setText(e.target.value)
					handlers.keep(s, e.target.value, resolve)
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
						e.preventDefault()
						void send()
					}
				}}
			/>
			{error && <p className="small error-text">Not done: {error}</p>}
			<div className="ask-actions">
				<span className="muted small">Nothing is posted until you send it.</span>
				<span className="spacer" />
				{s.canResolve && (
					<label className="check small">
						<input
							type="checkbox"
							checked={resolve}
							disabled={busy}
							onChange={(e) => {
								setResolve(e.target.checked)
								handlers.keep(s, text, e.target.checked)
							}}
						/>{' '}
						{s.reply?.closes?.length
							? `Resolve the ${s.reply.closes.length === 1 ? 'thread' : `${s.reply.closes.length} threads`} it agrees ${s.reply.closes.length === 1 ? 'is' : 'are'} settled`
							: 'Resolve the thread'}
					</label>
				)}
				<button
					className="btn small ghost"
					onClick={() => void skip()}
					disabled={busy}
					title="Not offered again until someone writes in this thread"
				>
					Skip
				</button>
				<button className="btn small primary" onClick={() => void send()} disabled={busy || (!body && !resolve)}>
					{busy ? 'Sending…' : !body ? 'Resolve' : resolve ? 'Send and resolve' : 'Send'}
				</button>
			</div>
		</div>
	)
}
