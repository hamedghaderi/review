import type { AiRun, Discussion, DiscussionThread, ThreadReply } from '../shared/types.ts'

/**
 * Replies the AI suggests in open GitHub threads after a run (issue #356): which threads it is asked about, and the
 * suggestions the review offers. Nothing here posts.
 */

export const MAX_REPLY_CHECKS = 10 // threads asked about after one run; the rest wait for the next

const said = (t: DiscussionThread) => t.comments.filter((c) => !c.pending)

/**
 * Open threads where someone spoke after you did (or you never did), most worth an answer first: threads you started,
 * then ones you took part in, then people's, then bots'; newest activity first within each. Not on your own pull request
 * (the replies are written as its reviewer), not threads GitHub cut short (the last word is missing), and not `skip`.
 */
export function replyCandidates(
	d: Pick<Discussion, 'threads' | 'viewer'>,
	author: string | null,
	skip: ReadonlySet<string> = new Set(),
): Array<DiscussionThread> {
	const viewer = d.viewer
	if (!viewer || viewer === author) return []
	const rank = (t: DiscussionThread): number => {
		const all = said(t)
		if (all[0].author === viewer) return 0
		if (all.some((c) => c.author === viewer)) return 1
		return all[0].bot ? 3 : 2
	}
	return d.threads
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
export function replyRows(
	run: Pick<AiRun, 'replies'>,
	d: Pick<Discussion, 'threads' | 'viewer'>,
	skipped: Record<string, string> = {},
): Array<ThreadReply> {
	const out: Array<ThreadReply> = []
	for (const s of run.replies ?? []) {
		const t = d.threads.find((x) => x.id === s.threadId)
		const last = t && said(t).at(-1)
		if (s.stance === 'none' || s.error || !t || !last || t.resolved !== false || last.id !== s.newest || skipped[t.id] === s.newest)
			continue
		const line = t.placed?.startLine ?? t.originalLine
		out.push({
			...s,
			url: t.url,
			place: line ? `${t.path}:${line}` : t.path,
			startedBy: said(t)[0].author,
			yours: !!d.viewer && said(t)[0].author === d.viewer,
			last: { author: last.author, bot: !!last.bot, body: last.body },
		})
	}
	return out
}
