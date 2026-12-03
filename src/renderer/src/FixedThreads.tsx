import { useEffect, useState } from 'react'
import { describeLeaks, findLeaks } from '../../shared/leaks.ts'
import type { FixedPatch, FixedThread, Result, ThreadReply } from '../../shared/types.ts'
import { FixedPatchDetails } from './FixedPatch.tsx'

/**
 * Replies after a run, offered and never sent for you: your threads that a newer run found fixed (issue #193), and what
 * the AI would say in open threads where someone spoke after you (issue #356). A banner says how many; nothing changes on
 * GitHub until you send a row in the dialog. A row you skip isn't offered again until someone writes in its thread.
 */

const short = (sha: string): string => sha.slice(0, 7)
const LAST_CHARS = 400

export function RepliesBanner({
	fixed,
	replies,
	onOpen,
	onDismiss,
}: {
	fixed: number // threads confirmed fixed
	replies: number // suggested replies
	onOpen(): void
	onDismiss(): void
}) {
	const n = fixed + replies
	return (
		<div className="banner" role="status">
			<span>
				<strong>
					{n} {n === 1 ? 'thread could use a reply' : 'threads could use a reply'}.
				</strong>{' '}
				{fixed > 0 &&
					`${fixed === n ? (n === 1 ? 'It looks' : 'They look') : `${fixed} of them ${fixed === 1 ? 'looks' : 'look'}`} fixed: the latest run no longer finds the problem, and a double-check agrees. `}
				{replies > 0 && `The AI drafted what it would say${fixed > 0 ? ' in the others' : ''}. `}
				Nothing is posted until you send it.
			</span>
			<span className="spacer" />
			<button className="btn small primary" onClick={onOpen}>
				Review replies…
			</button>
			<button className="btn small ghost" onClick={onDismiss} aria-label="Not now" title="Not now">
				✕
			</button>
		</div>
	)
}

type RowStatus = 'sending' | 'sent' | 'skipped' | { error: string }

interface Row {
	threadId: string
	newest: string
	url: string | null
	place: string
	fixed: FixedThread | null // a fixed thread: always resolved
	reply: ThreadReply | null // a suggestion: resolved only when it's yours and you leave Resolve ticked
}

export function RepliesDialog({
	fixed,
	replies,
	loadPatch,
	onSend,
	onSkip,
	onSent,
	onClose,
}: {
	fixed: Array<FixedThread>
	replies: Array<ThreadReply>
	/** What changed at a fixed row's finding since it was raised, to check the verdict by eye (issue #215). */
	loadPatch(row: FixedThread): Promise<Result<FixedPatch>>
	/** Replies with `body` (when not empty), then resolves when `resolve`; returns why it failed, or null. */
	onSend(threadId: string, body: string, resolve: boolean): Promise<string | null>
	/** Not offered again until someone writes after `newest`; returns why it failed, or null. */
	onSkip(threadId: string, newest: string): Promise<string | null>
	/** A suggested reply went out (`sent`, as edited): counted for Outcomes against what the AI wrote. */
	onSent(textId: string, draft: string, sent: string): void
	onClose(): void
}) {
	const [rows] = useState<Array<Row>>(() => [
		...fixed
			.filter((r) => r.state === 'confirmed')
			.map((f) => ({ threadId: f.threadId, newest: f.newest, url: f.url, place: f.place, fixed: f, reply: null })),
		...replies.map((r) => ({ threadId: r.threadId, newest: r.newest, url: r.url, place: r.place, fixed: null, reply: r })),
	])
	const others = fixed.filter((r) => r.state !== 'confirmed')
	const [texts, setTexts] = useState(
		() => new Map(rows.map((r) => [r.threadId, r.fixed ? `Fixed in ${short(r.fixed.commit)}.` : r.reply!.reply])),
	)
	const [resolves, setResolves] = useState(
		() => new Set(rows.filter((r) => r.fixed || (r.reply!.yours && r.reply!.stance === 'settled')).map((r) => r.threadId)),
	)
	const [status, setStatus] = useState<Map<string, RowStatus>>(new Map())
	const [busy, setBusy] = useState(false)

	useEffect(() => {
		function onKey(e: KeyboardEvent): void {
			if (e.key === 'Escape' && !busy) onClose()
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [busy, onClose])

	const finished = (r: Row): boolean => {
		const s = status.get(r.threadId)
		return s === 'sent' || s === 'skipped'
	}
	const body = (r: Row): string => (texts.get(r.threadId) ?? '').trim()
	// A row with nothing to post and nothing to resolve has nothing to send.
	const sendable = (r: Row): boolean => !finished(r) && (!!body(r) || resolves.has(r.threadId))
	const open = rows.filter(sendable)

	const send = async (list: Array<Row>): Promise<void> => {
		const leaks = list.flatMap((r) => findLeaks(body(r)))
		if (leaks.length && !window.confirm(`A reply has ${describeLeaks(leaks)}. Post it on GitHub anyway?`)) return
		setBusy(true)
		// One at a time, so GitHub isn't hit all at once; one that fails says why on its row and the rest go on.
		for (const r of list) {
			setStatus((s) => new Map(s).set(r.threadId, 'sending'))
			const error = await onSend(r.threadId, body(r), resolves.has(r.threadId))
			setStatus((s) => new Map(s).set(r.threadId, error ? { error } : 'sent'))
			// Emptied and only resolved counts as not sent, as for a drafted reply.
			if (!error && r.reply?.textId && body(r)) onSent(r.reply.textId, r.reply.reply, body(r))
		}
		setBusy(false)
	}
	const skip = async (r: Row): Promise<void> => {
		const error = await onSkip(r.threadId, r.newest)
		setStatus((s) => new Map(s).set(r.threadId, error ? { error } : 'skipped'))
	}

	return (
		<div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
			<div className="modal fixed-threads" role="dialog" aria-modal="true" aria-labelledby="fixed-threads-title">
				<div className="modal-head">
					<h2 id="fixed-threads-title">Replies</h2>
					<span className="spacer" />
					<button className="btn small ghost" onClick={onClose} disabled={busy} aria-label="Close">
						✕
					</button>
				</div>
				<div className="fixed-body">
					<p className="muted small">
						What you could say in threads after the latest run. Edit a reply before sending it, or skip it: a skipped one comes back only
						when someone writes in its thread. Only threads you started can be resolved.
					</p>
					<ul className="fixed-list">
						{rows.map((r) => {
							const s = status.get(r.threadId)
							const done = finished(r)
							const resolve = resolves.has(r.threadId)
							const last = r.reply?.last
							return (
								<li key={r.threadId} className={`fixed-row${s === 'skipped' ? ' off' : ''}`}>
									<div className="fixed-head">
										<strong>
											{r.fixed ? r.fixed.title : r.reply!.yours ? 'Your thread' : `Thread by ${r.reply!.startedBy ?? 'a deleted user'}`}
										</strong>
										<span className="mono muted small">{r.place}</span>
										<span className="spacer" />
										{r.url && (
											<a className="small" href={r.url} target="_blank" rel="noreferrer" title="Open the thread on GitHub">
												Thread ↗
											</a>
										)}
									</div>
									{r.fixed?.reason && <p className="muted small fixed-reason">{r.fixed.reason}</p>}
									{r.fixed && <FixedPatchDetails since={r.fixed.since} load={() => loadPatch(r.fixed!)} />}
									{last && (
										<p className="small fixed-last">
											<span className="muted">
												{last.author ?? 'A deleted user'}
												{last.bot ? ' (bot)' : ''} wrote:
											</span>{' '}
											{last.body.length > LAST_CHARS ? `${last.body.slice(0, LAST_CHARS)}…` : last.body}
										</p>
									)}
									<textarea
										className="fixed-reply"
										rows={r.fixed ? 1 : 3}
										aria-label={`Reply in the thread on ${r.place}`}
										value={texts.get(r.threadId) ?? ''}
										placeholder={r.fixed ? 'No reply: just resolve' : 'No reply'}
										disabled={busy || done}
										onChange={(e) => setTexts((m) => new Map(m).set(r.threadId, e.target.value))}
									/>
									<div className="fixed-head small">
										{r.reply && (
											<span className="muted">
												Suggested by {r.reply.model ?? 'the AI'}
												{r.reply.stance === 'settled' ? ': agrees the point is dealt with.' : '.'}
											</span>
										)}
										<span className="spacer" />
										{r.reply?.yours && (
											<label className="check">
												<input
													type="checkbox"
													checked={resolve}
													disabled={busy || done}
													onChange={(e) =>
														setResolves((p) => {
															const n = new Set(p)
															if (e.target.checked) n.add(r.threadId)
															else n.delete(r.threadId)
															return n
														})
													}
												/>
												Resolve the thread
											</label>
										)}
										<button className="btn small ghost" onClick={() => void skip(r)} disabled={busy || done}>
											Skip
										</button>
										<button className="btn small" onClick={() => void send([r])} disabled={busy || !sendable(r)}>
											{!body(r) ? 'Resolve' : resolve ? 'Send and resolve' : 'Send'}
										</button>
									</div>
									{s === 'sending' && <p className="muted small">Sending…</p>}
									{s === 'sent' && <p className="small ok-text">{resolve ? 'Done on GitHub, and resolved.' : 'Sent on GitHub.'}</p>}
									{s === 'skipped' && <p className="muted small">Skipped.</p>}
									{s && typeof s === 'object' && <p className="small error-text">Not done: {s.error}</p>}
								</li>
							)
						})}
					</ul>
					{others.length > 0 && (
						<details className="fixed-others small">
							<summary className="muted">
								{others.length} more {others.length === 1 ? 'thread' : 'threads'} the run marked fixed{' '}
								{others.length === 1 ? 'isn’t' : 'aren’t'} offered
							</summary>
							<ul>
								{others.map((r) => (
									<li key={r.threadId}>
										<strong>{r.title}</strong> <span className="mono muted">{r.place}</span>:{' '}
										{r.state === 'unchecked'
											? 'not double-checked (the check is still running, or a budget you set was reached).'
											: `the double-check doesn’t confirm it’s fixed${r.reason ? `: ${r.reason}` : '.'}`}
									</li>
								))}
							</ul>
						</details>
					)}
				</div>
				<div className="form-actions fixed-actions">
					<button className="btn" onClick={onClose} disabled={busy}>
						{open.length ? 'Not now' : 'Done'}
					</button>
					{open.length > 1 && (
						<button className="btn primary" onClick={() => void send(open)} disabled={busy}>
							{busy ? 'Sending…' : `Send all ${open.length}`}
						</button>
					)}
				</div>
			</div>
		</div>
	)
}
