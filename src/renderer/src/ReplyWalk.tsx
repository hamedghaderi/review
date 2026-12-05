import { useEffect, useState } from 'react'
import type { DiscussionThread } from '../../shared/types.ts'
import { announce } from './announce.ts'
import { CommentView, MoreOnGitHub, ThreadState, hunkTail, placeLabel, type ReplyFn } from './Discussion.tsx'
import { SuggestedReply } from './SuggestedReply.tsx'
import { CONVERSATION_THREAD } from '../../shared/conversation.ts'
import { nextOpen, type SuggestHandlers } from './suggestions.ts'

/**
 * Every suggested reply, one thread at a time (issue #373), so none is forgotten in a file you didn't open or in a
 * thread the code can't show. `ids` are the threads that had one when this opened; sending or skipping one moves on to
 * the next still left.
 */
export function ReplyWalk({
	ids,
	threads,
	suggest,
	onReply,
	onShow,
	onClose,
}: {
	ids: Array<string>
	threads: Array<DiscussionThread>
	suggest: SuggestHandlers
	onReply: ReplyFn
	onShow(t: DiscussionThread): void // the thread in the code; closes this
	onClose(): void
}) {
	const [at, setAt] = useState(0)
	const [done, setDone] = useState<Map<string, 'sent' | 'skipped'>>(new Map())
	const [all, setAll] = useState(false)
	useEffect(() => {
		function onKey(e: KeyboardEvent): void {
			if (e.key === 'Escape') onClose()
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [onClose])
	const id = ids[at]
	const t = threads.find((x) => x.id === id)
	const s = suggest.get(id)
	const how = done.get(id)
	const finished = (i: number): boolean => done.has(ids[i]) || !suggest.get(ids[i]) // handled here, or in its thread
	const left = ids.filter((_, i) => !finished(i)).length
	const go = (i: number): void => {
		setAt(i)
		announce(`Reply ${i + 1} of ${ids.length}.`, 'progress')
	}
	const handled = (h: 'sent' | 'skipped'): void => {
		setDone((d) => new Map(d).set(id, h))
		const next = nextOpen(ids.length, (i) => i === at || finished(i), at)
		if (next < 0) setAll(true)
		else go(next)
	}
	const sent = [...done.values()].filter((h) => h === 'sent').length
	return (
		<div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
			<div className="modal reply-walk" role="dialog" aria-modal="true" aria-labelledby="reply-walk-title">
				<div className="modal-head">
					<h2 id="reply-walk-title">Suggested replies</h2>
					{!all && (
						<span className="muted small reply-walk-count">
							{at + 1} of {ids.length}
							{left < ids.length ? ` · ${left} left` : ''}
						</span>
					)}
					<span className="spacer" />
					<button className="btn small ghost" onClick={onClose} aria-label="Close">
						✕
					</button>
				</div>
				<div className="reply-walk-body">
					{all ? (
						<p className="small">
							That’s all of them: {sent} sent, {done.size - sent} skipped.
						</p>
					) : !t ? (
						<p className="small muted">This thread is no longer on GitHub’s list. Refresh the discussion, or go on to the next one.</p>
					) : (
						<>
							<div className="reply-walk-loc">
								{t.id === CONVERSATION_THREAD ? (
									<span className="ellipsis">The pull request’s conversation</span>
								) : (
									<>
										<span className="mono ellipsis">{t.path}</span>
										<span className="muted small nowrap">{placeLabel(t)}</span>
										<ThreadState t={t} />
									</>
								)}
								<span className="spacer" />
								{t.fileKey && (
									<button className="btn small ghost" onClick={() => onShow(t)}>
										Show in code
									</button>
								)}
								{t.url && (
									<a className="btn small ghost" href={t.url} target="_blank" rel="noreferrer" title="Open on GitHub">
										↗ GitHub
									</a>
								)}
							</div>
							{t.unplaced && t.diffHunk && <pre className="outdated-code">{hunkTail(t.diffHunk)}</pre>}
							<div className="gh-thread">
								{t.comments.map((c) => (
									<CommentView key={c.id} c={c} />
								))}
								<MoreOnGitHub t={t} />
							</div>
							{how || !s ? (
								<p className="small muted">
									{how === 'sent' ? 'Sent.' : how === 'skipped' ? 'Skipped.' : 'Already answered in its thread.'}
								</p>
							) : (
								<SuggestedReply key={`${s.threadId}:${s.newest}`} s={s} handlers={suggest} onReply={onReply} onDone={handled} autoFocus />
							)}
						</>
					)}
				</div>
				<div className="reply-walk-foot small">
					{all ? (
						<>
							<span className="spacer" />
							<button className="btn small primary" onClick={onClose}>
								Done
							</button>
						</>
					) : (
						<>
							<button className="btn small" onClick={() => go(at - 1)} disabled={at === 0}>
								← Previous
							</button>
							<span className="spacer" />
							<button className="btn small" onClick={() => go(at + 1)} disabled={at === ids.length - 1}>
								Next →
							</button>
						</>
					)}
				</div>
			</div>
		</div>
	)
}
