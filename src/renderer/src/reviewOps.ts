import { findingCommentBody, findingLink } from '../../shared/findings.ts'
import type {
	Anchor,
	CommentDraft,
	DismissReason,
	Finding,
	FindingDecision,
	Review,
	ReviewComment,
	ReviewContext,
	ContextImage,
	TakenBackComment,
} from '../../shared/types.ts'

export { autoAddFindings, findingCommentBody } from '../../shared/findings.ts'

function now(): string {
	return new Date().toISOString()
}

export function sameAnchor(a: Anchor, b: Anchor): boolean {
	return a.fileKey === b.fileKey && a.side === b.side && a.startLine === b.startLine && a.endLine === b.endLine
}

/** Empty new-comment drafts are UI-only. Drafts created from a finding are kept even if emptied. */
export function isBlank(d: CommentDraft): boolean {
	return d.commentId === null && d.findingId === null && d.body.trim() === ''
}

/** Opens a draft at `anchor`, reusing an unfinished draft already there. An empty previously-active draft is dropped. */
export function startDraft(r: Review, anchor: Anchor, prevActive: string | null): { review: Review; id: string } {
	let drafts = r.drafts.filter((d) => !(d.id === prevActive && isBlank(d)))
	const existing = drafts.find((d) => d.commentId === null && sameAnchor(d.anchor, anchor))
	if (existing) return { review: { ...r, drafts }, id: existing.id }
	const d: CommentDraft = { id: crypto.randomUUID(), anchor, body: '', commentId: null, findingId: null, updatedAt: now() }
	drafts = [...drafts, d]
	return { review: { ...r, drafts }, id: d.id }
}

export function updateDraft(r: Review, id: string, patch: Partial<Pick<CommentDraft, 'body' | 'anchor'>>): Review {
	return { ...r, drafts: r.drafts.map((d) => (d.id === id ? { ...d, ...patch, updatedAt: now() } : d)) }
}

export function discardDraft(r: Review, id: string): Review {
	return { ...r, drafts: r.drafts.filter((d) => d.id !== id) }
}

export function submitDraft(r: Review, id: string): Review {
	const d = r.drafts.find((x) => x.id === id)
	if (!d || !d.body.trim()) return r
	const drafts = r.drafts.filter((x) => x.id !== id)
	const t = now()
	if (d.commentId && r.comments.some((c) => c.id === d.commentId)) {
		return {
			...r,
			drafts,
			comments: r.comments.map((c) => (c.id === d.commentId ? { ...c, body: d.body, anchor: d.anchor, updatedAt: t } : c)),
		}
	}
	const c: ReviewComment = {
		id: crypto.randomUUID(),
		anchor: d.anchor,
		body: d.body,
		createdAt: t,
		updatedAt: t,
		findingId: d.findingId,
		...(d.replyTo ? { replyTo: d.replyTo } : {}),
	}
	return { ...r, drafts, comments: [...r.comments, c] }
}

export function editComment(r: Review, commentId: string): { review: Review; id: string } {
	const existing = r.drafts.find((d) => d.commentId === commentId)
	if (existing) return { review: r, id: existing.id }
	const c = r.comments.find((x) => x.id === commentId)
	if (!c) return { review: r, id: '' }
	const d: CommentDraft = {
		id: crypto.randomUUID(),
		anchor: c.anchor,
		body: c.body,
		commentId,
		findingId: c.findingId,
		...(c.replyTo ? { replyTo: c.replyTo } : {}),
		updatedAt: now(),
	}
	return { review: { ...r, drafts: [...r.drafts, d] }, id: d.id }
}

export function deleteComment(r: Review, commentId: string): Review {
	return { ...r, comments: r.comments.filter((c) => c.id !== commentId), drafts: r.drafts.filter((d) => d.commentId !== commentId) }
}

export function setViewed(r: Review, fileKey: string, viewed: boolean): Review {
	const set = new Set(r.viewed)
	if (viewed) set.add(fileKey)
	else set.delete(fileKey)
	return { ...r, viewed: [...set] }
}

/** What gets persisted: empty new-comment drafts are UI-only. */
export function forSave(r: Review): Review {
	return { ...r, drafts: r.drafts.filter((d) => !isBlank(d)) }
}

/**
 * Adds a finding to the review as an editable draft. Returns the existing draft or comment instead when the finding
 * (or an equivalent finding from another run) was already added.
 */
export function acceptFinding(
	r: Review,
	f: Finding,
	roots: Map<string, string>,
): { review: Review; draftId: string | null; commentId: string | null; created: boolean } {
	const link = findingLink(r, roots, f, f.carried?.comment ?? null)
	if (link) return { review: r, draftId: link.draft?.id ?? null, commentId: link.comment?.id ?? null, created: false }
	const d: CommentDraft = {
		id: crypto.randomUUID(),
		anchor: f.anchor,
		body: findingCommentBody(f),
		commentId: null,
		findingId: f.id,
		...(f.replyTo ? { replyTo: f.replyTo } : {}),
		updatedAt: now(),
	}
	const findingDecisions = { ...r.findingDecisions }
	delete findingDecisions[f.id]
	return { review: { ...r, drafts: [...r.drafts, d], findingDecisions }, draftId: d.id, commentId: null, created: true }
}

export function setFindingDecision(
	r: Review,
	findingId: string,
	status: 'dismissed' | 'open',
	why: { reason?: DismissReason | null; note?: string | null; comment?: TakenBackComment | null } = {},
): Review {
	const { history = [], comment: _taken, ...prev } = r.findingDecisions[findingId] ?? {} // history keeps no comment text
	const d: FindingDecision = {
		status,
		decidedAt: now(),
		...(status === 'dismissed'
			? { reason: why.reason ?? null, note: why.note ?? null, ...(why.comment ? { comment: why.comment } : {}) }
			: {}),
	}
	// ponytail: keeps the last 20 earlier decisions per finding; enough to see a dismiss/restore pattern
	if (prev.status) d.history = [...history, prev as FindingDecision].slice(-20)
	return { ...r, findingDecisions: { ...r.findingDecisions, [findingId]: d } }
}

/**
 * Opens a dismissed finding again. One dismissed after it was added gets its comment back with the text it had, saved
 * or as a draft as it was; `draftId` is that draft, to open for editing.
 */
export function restoreFinding(r: Review, f: Finding, roots: Map<string, string>): { review: Review; draftId: string | null } {
	const d = r.findingDecisions[f.id]
	const taken = d?.status === 'dismissed' ? d.comment : undefined
	const open = setFindingDecision(r, f.id, 'open')
	if (!taken) return { review: open, draftId: null }
	const res = acceptFinding(open, f, roots)
	if (!res.created || !res.draftId) return { review: res.review, draftId: null }
	const back = updateDraft(res.review, res.draftId, { body: taken.body })
	return taken.saved ? { review: submitDraft(back, res.draftId), draftId: null } : { review: back, draftId: res.draftId }
}

/** Adds or changes the note on a dismissal, keeping its reason and date. */
export function setDismissNote(r: Review, findingId: string, note: string): Review {
	const d = r.findingDecisions[findingId]
	if (d?.status !== 'dismissed') return r
	return { ...r, findingDecisions: { ...r.findingDecisions, [findingId]: { ...d, note: note.trim() || null } } }
}

/** Context with nothing in it is stored as none, so an emptied box doesn't count as context. */
function withContext(r: Review, patch: Partial<ReviewContext>): Review {
	const { context: old, ...rest } = r
	const c = { notes: old?.notes ?? '', files: old?.files ?? [], images: old?.images ?? [], ...patch }
	if (!c.notes.trim() && !c.files.length && !c.images.length) return rest
	const { images, ...base } = c
	return { ...rest, context: images.length ? c : base }
}

export function setContextNotes(r: Review, notes: string): Review {
	return withContext(r, { notes })
}

export function addContextFiles(r: Review, files: Array<{ name: string; text: string }>): Review {
	const t = now()
	const added = files.map((f) => ({ id: crypto.randomUUID(), name: f.name, text: f.text, addedAt: t }))
	return withContext(r, { files: [...(r.context?.files ?? []), ...added] })
}

export function removeContextFile(r: Review, id: string): Review {
	return withContext(r, { files: (r.context?.files ?? []).filter((f) => f.id !== id) })
}

/** The same image (same bytes, so the same id) is kept once. */
export function addContextImages(r: Review, images: Array<ContextImage>): Review {
	const have = r.context?.images ?? []
	const fresh = images.filter((i, n) => !have.some((x) => x.id === i.id) && images.findIndex((x) => x.id === i.id) === n)
	return withContext(r, { images: [...have, ...fresh] })
}

export function removeContextImage(r: Review, id: string): Review {
	return withContext(r, { images: (r.context?.images ?? []).filter((i) => i.id !== id) })
}

/** Comments that publishing would send: never published, or edited since they were. */
export function unsentIds(r: Review): Set<string> {
	const sent = r.publication?.comments ?? {}
	// A comment carried from an earlier snapshot where it was already published is not sent again (see Publisher.item).
	return new Set(r.comments.filter((c) => (sent[c.id] ? sent[c.id].body !== c.body : !c.carried?.published)).map((c) => c.id))
}

export function unsentComments(r: Review): number {
	return unsentIds(r).size
}

export const COMMENT_FILTERS = ['all', 'you', 'ai', 'unsent', 'replied'] as const
export type CommentFilter = (typeof COMMENT_FILTERS)[number]

/**
 * The comments panel filter: who wrote it, whether it still has to be published, whether someone answered it on
 * GitHub, and words in its text or path.
 */
export function matchesComment(
	c: { id: string; body: string; findingId: string | null; anchor: Anchor },
	filter: CommentFilter,
	query: string,
	sets: { unsent: ReadonlySet<string>; replied: ReadonlySet<string> },
): boolean {
	if (filter === 'you' && c.findingId) return false
	if (filter === 'ai' && !c.findingId) return false
	if (filter === 'unsent' && !sets.unsent.has(c.id)) return false
	if (filter === 'replied' && !sets.replied.has(c.id)) return false
	const text = `${c.body}\n${c.anchor.newPath ?? ''}\n${c.anchor.oldPath ?? ''}`.toLowerCase()
	return query
		.toLowerCase()
		.split(/\s+/)
		.every((w) => text.includes(w))
}

/**
 * A comment body as a one-line preview: `<kbd>` labels (the level and rule the app writes for AI findings) become pills,
 * and other HTML, Markdown marks, level emoji and line breaks are dropped.
 */
export function plainPreview(body: string): { pills: Array<string>; text: string } {
	const pills: Array<string> = []
	const text = body
		.replace(/<kbd>([^<]{1,40})<\/kbd>/gi, (_, t: string) => {
			pills.push(t.trim())
			return ' '
		})
		.replace(/<details>[\s\S]*?<\/details>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/[*_~#>]+/g, '')
		.replace(/[🔴🟠🟡🔵🟢⚪🟣]/gu, '')
		.replace(/\s+/g, ' ')
		.trim()
	return { pills, text }
}
