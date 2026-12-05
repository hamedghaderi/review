import type { AiRun, Discussion, DiscussionThread, ThreadReply } from '../shared/types.ts'
import { CONVERSATION_THREAD, conversationThread } from '../shared/conversation.ts'

/**
 * Replies the AI suggests in open GitHub threads after a run (issue #356): which threads it is asked about, and the
 * suggestions the review offers. Nothing here posts.
 */

export const MAX_REPLY_CHECKS = 10 // threads asked about after one run; the rest wait for the next

const said = (t: DiscussionThread) => t.comments.filter((c) => !c.pending)

type Source = Pick<Discussion, 'threads' | 'viewer'> & Partial<Pick<Discussion, 'conversation' | 'mine' | 'omitted'>>

/** The review threads, and the pull request's conversation as one more when someone wrote there since you (issue #398). */
const withConversation = (d: Source): Array<DiscussionThread> => {
	const c = conversationThread(d)
	return c ? [...d.threads, c] : d.threads
}

/**
 * Open threads where someone spoke after you did (or you never did), most worth an answer first: threads you started,
 * then ones you took part in (the conversation counts as one, as its reviewer), then people's, then bots'; newest activity
 * first within each. Not on your own pull request (the replies are written as its reviewer), not threads GitHub cut short
 * (the last word is missing), and not `skip`.
 */
export function replyCandidates(d: Source, author: string | null, skip: ReadonlySet<string> = new Set()): Array<DiscussionThread> {
	const viewer = d.viewer
	if (!viewer || viewer === author) return []
	const rank = (t: DiscussionThread): number => {
		const all = said(t)
		if (t.id === CONVERSATION_THREAD) return all.some((c) => !c.bot) ? 1 : 3
		if (all[0].author === viewer) return 0
		if (all.some((c) => c.author === viewer)) return 1
		return all[0].bot ? 3 : 2
	}
	return withConversation(d)
		.filter((t) => {
			const last = said(t).at(-1)
			return t.resolved === false && !t.commentsOmitted && !skip.has(t.id) && !!last && last.author !== viewer
		})
		.map((t) => ({ t, rank: rank(t), at: said(t).at(-1)!.createdAt ?? '' }))
		.sort((a, b) => a.rank - b.rank || b.at.localeCompare(a.at))
		.slice(0, MAX_REPLY_CHECKS)
		.map((x) => x.t)
}

/**
 * The suggestions of `run` still worth offering: something to say, the thread still open, nobody has written in it since
 * (a newer comment means the suggestion answers an old one), and not skipped at that same comment.
 */
export function replyRows(run: Pick<AiRun, 'replies'>, d: Source, skipped: Record<string, string> = {}): Array<ThreadReply> {
	const out: Array<ThreadReply> = []
	const threads = withConversation(d)
	for (const s of run.replies ?? []) {
		const t = threads.find((x) => x.id === s.threadId)
		const last = t && said(t).at(-1)
		if (s.stance === 'none' || s.error || !t || !last || t.resolved !== false || last.id !== s.newest || skipped[t.id] === s.newest)
			continue
		const line = t.placed?.startLine ?? t.originalLine
		// Only your own threads still open are resolved with an agreement in the conversation, as with any agreeing reply.
		const closes = (s.closes ?? []).filter((id) => {
			const c = d.threads.find((x) => x.id === id)
			return !!c && c.resolved === false && !!d.viewer && said(c)[0]?.author === d.viewer
		})
		const { closes: _, ...rest } = s
		out.push({
			...rest,
			...(closes.length ? { closes } : {}),
			url: t.url,
			place: t.id === CONVERSATION_THREAD ? 'the conversation' : line ? `${t.path}:${line}` : t.path,
			startedBy: said(t)[0].author,
			yours: !!d.viewer && said(t)[0].author === d.viewer,
			last: { author: last.author, bot: !!last.bot, body: last.body },
		})
	}
	return out
}
