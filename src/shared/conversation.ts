import type { Discussion, DiscussionComment, DiscussionThread, ThreadReply } from './types.ts'

/**
 * The pull request's conversation (comments on the PR itself, not on a line) as one more open thread (issue #398), so
 * the replies the AI suggests after a run and the "Asks you" flag cover it like review threads. It holds what others
 * wrote there since your last word; a reply to it is posted as a new comment on the pull request.
 */
export const CONVERSATION_THREAD = 'conversation'

type ConversationSource = Pick<Discussion, 'viewer' | 'mine'> & Partial<Pick<Discussion, 'conversation' | 'omitted'>>

/** The conversation comments by others after your last word: your newest comment there, or your last submitted review. */
export function sinceYourLastWord(d: ConversationSource): Array<DiscussionComment> {
	const viewer = d.viewer
	if (!viewer) return []
	const said = (d.conversation ?? []).filter((c) => !c.pending)
	const reviewed = d.mine?.viewer === viewer ? d.mine.at : null
	return said
		.slice(said.findLastIndex((c) => c.author === viewer) + 1)
		.filter((c) => c.author !== viewer && !(reviewed && c.createdAt && c.createdAt <= reviewed))
}

/** The conversation as an open thread of what others said since your last word; null when nothing is waiting. */
export function conversationThread(d: ConversationSource): DiscussionThread | null {
	const comments = sinceYourLastWord(d)
	if (!comments.length) return null
	return {
		id: CONVERSATION_THREAD,
		path: '',
		subject: 'file',
		side: null,
		resolved: false,
		resolvedBy: null,
		outdated: false,
		placed: null,
		unplaced: null,
		fileKey: null,
		originalLine: null,
		diffHunk: null,
		comments,
		commentsOmitted: d.omitted?.conversation ?? 0, // GitHub left some out: the last word may be among them
		url: comments.at(-1)!.url,
	}
}

/** A suggested reply as posted: in the conversation it starts by naming the person it answers (a bot is not called). */
export function replyText(r: Pick<ThreadReply, 'threadId' | 'reply' | 'last'>): string {
	const who = r.last.author
	if (r.threadId !== CONVERSATION_THREAD || !who || r.last.bot || r.reply.includes(`@${who}`)) return r.reply
	return `@${who} ${r.reply}`
}

/** A comment without its code, quoted lines and links, where a "?" or "@name" isn't asking anyone anything. */
export function prose(body: string): string {
	return body
		.replace(/^(```|~~~)[^\n]*\n[\s\S]*?(^\1[^\n]*$|(?![\s\S]))/gm, '')
		.replace(/`[^`\n]*`/g, '')
		.replace(/^\s*>.*$/gm, '')
		.replace(/\bhttps?:\/\/\S+/g, '')
}

/** A question mark ending a sentence, or "wdyt". `text` is prose, without code or quotes (see `prose`). */
export function isQuestion(text: string): boolean {
	return /\?(?=\s|$|[)"'\]*_])/.test(text) || /\bwdyt\b/i.test(text)
}
