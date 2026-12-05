import type { FixedPatch, FixedThread, Result, ThreadReply } from '../../shared/types.ts'
import { replyText } from '../../shared/conversation.ts'

/**
 * Replies after a run, offered and never sent for you: your threads that a newer run found fixed (issue #193), and what
 * the AI would say in open threads where someone spoke after you (issue #356). Each is offered in its own thread, where
 * you read it (issue #373); nothing changes on GitHub until you send it. A skipped one isn't offered again until someone
 * writes in its thread.
 */

const short = (sha: string): string => sha.slice(0, 7)

export interface ThreadSuggestion {
	threadId: string
	newest: string // the comment it answers; skipping holds until a newer one
	text: string // the reply as offered; '' for a fixed thread whose reply you emptied is just a resolve
	resolve: boolean // ticked at first
	canResolve: boolean // only threads you started are resolved (in the conversation: the ones it closes)
	note: string // who suggested it, and why
	fixed: FixedThread | null
	reply: ThreadReply | null
}

/** What the thread boxes need to offer suggestions: the one for a thread, and what skipping and sending do. */
export interface SuggestHandlers {
	get(threadId: string): ThreadSuggestion | undefined
	skip(s: ThreadSuggestion): Promise<string | null> // why it failed, or null
	sent(s: ThreadSuggestion, body: string): void // went out (as edited): counted for Outcomes, and offered no more
	patch(f: FixedThread): Promise<Result<FixedPatch>> // what changed at a fixed thread's finding (issue #215)
	// Your edit of a suggestion not yet sent, kept while Review is open: moving on, or reading it in its thread, keeps it.
	edited(s: ThreadSuggestion): { text: string; resolve: boolean } | undefined
	keep(s: ThreadSuggestion, text: string, resolve: boolean): void
}

/**
 * The suggestion for each thread. A fixed thread is double-checked, so it isn't offered a second reply as well; the
 * not double-checked ones aren't offered at all.
 */
export function threadSuggestions(fixed: Array<FixedThread>, replies: Array<ThreadReply>): Map<string, ThreadSuggestion> {
	const out = new Map<string, ThreadSuggestion>()
	for (const f of fixed)
		if (f.state === 'confirmed')
			out.set(f.threadId, {
				threadId: f.threadId,
				newest: f.newest,
				text: `Fixed in ${short(f.commit)}.`,
				resolve: true,
				canResolve: true,
				note: `The latest run no longer finds “${f.title}”, and a double-check agrees it’s fixed.${f.reason ? ` ${f.reason}` : ''}`,
				fixed: f,
				reply: null,
			})
	for (const r of replies)
		if (!out.has(r.threadId))
			out.set(r.threadId, {
				threadId: r.threadId,
				newest: r.newest,
				text: replyText(r),
				// In the conversation, resolving means the threads it agrees are settled (issue #403).
				resolve: (r.yours && r.stance === 'settled') || !!r.closes?.length,
				canResolve: r.yours || !!r.closes?.length,
				note: r.held
					? `Suggested by ${r.model ?? 'the AI'}, held for you: it agrees on a point a finding of this run still raises. Edit that part before sending.`
					: `Suggested by ${r.model ?? 'the AI'}${r.stance === 'settled' ? ': it agrees the point is dealt with.' : '.'}`,
				fixed: null,
				reply: r,
			})
	return out
}

/** The next of `n` replies still to go through after `from`, wrapping round to the start; -1 once all are done. */
export function nextOpen(n: number, done: (i: number) => boolean, from: number): number {
	for (let k = 1; k <= n; k++) {
		const i = (from + k) % n
		if (!done(i)) return i
	}
	return -1
}
