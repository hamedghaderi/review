import type {
	AiScope,
	PyImportRef,
	AiStartScope,
	McpServerInput,
	Anchor,
	BrowserState,
	CommentDraft,
	PrQuery,
	ReviewEvent,
	ReviewerChoice,
	ReviewTarget,
	ReviewTeam,
	CompareTarget,
	ConnectionPatch,
	FindingDecision,
	BudgetSettings,
	ModelPrice,
	ModelSelection,
	NewConnectionInput,
	Review,
	ReviewComment,
	NotificationPrefs,
	ReviewLimits,
	ReviewRule,
	UsagePeriod,
	OutcomeFilter,
	OutcomeGroup,
} from '../shared/types.ts'
import { PERSONA_IDS } from '../shared/personas.ts'
import { SOUND_EVENTS, SOUNDS, storedSounds, type SoundId, type SoundPrefs } from '../shared/sounds.ts'
import { MAX_STYLE_CHARS } from './ai/style.ts'
import {
	MAX_NOTE_PATH_CHARS,
	MAX_NOTE_PATHS,
	MAX_REVIEWER_NOTE_CHARS,
	MAX_STYLE_PRS,
	type FindingCategory,
	type NoteSuggestionAction,
	type ReviewerNoteEdit,
	type StylePr,
} from '../shared/types.ts'
import { CATEGORY_LABEL } from '../shared/findings.ts'
import { isImageType } from './contextImages.ts'
import { AppFail, isSha } from './git.ts'
import { REPO_RE } from './github.ts'
import {
	CONTEXT_LIMITS,
	DISMISS_REASONS,
	FINDING_LEVELS,
	REVIEW_RULES,
	type FindingLevel,
	type FindingLevelSettings,
	type ReviewContext,
} from '../shared/types.ts'

const LIMITS = { id: 128, path: 4096, body: 100_000, excerpt: 4000, items: 10_000 }

function bad(what: string): never {
	throw new AppFail('invalid-input', `Invalid ${what}.`)
}

function obj(v: unknown, what: string): Record<string, unknown> {
	if (!v || typeof v !== 'object' || Array.isArray(v)) bad(what)
	return v as Record<string, unknown>
}

export function str(v: unknown, what: string, max: number = LIMITS.path): string {
	if (typeof v !== 'string' || v.length === 0 || v.length > max) bad(what)
	return v
}

function text(v: unknown, what: string, max: number): string {
	if (typeof v !== 'string' || v.length > max) bad(what)
	return v
}

function strOrNull(v: unknown, what: string): string | null {
	return v === null ? null : str(v, what)
}

function line(v: unknown, what: string): number {
	if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 100_000_000) bad(what)
	return v
}

function iso(v: unknown, what: string): string {
	const s = str(v, what, 64)
	if (Number.isNaN(Date.parse(s))) bad(what)
	return s
}

function arr(v: unknown, what: string): Array<unknown> {
	if (!Array.isArray(v) || v.length > LIMITS.items) bad(what)
	return v
}

export function notificationPrefs(v: unknown): NotificationPrefs {
	const o = obj(v, 'notification settings')
	return { enabled: bool(o.enabled, 'notifications') }
}

export function soundPrefs(v: unknown): SoundPrefs {
	const o = obj(v, 'sounds')
	for (const e of SOUND_EVENTS) if (o[e] !== 'off' && !SOUNDS.includes(o[e] as SoundId)) bad('sound')
	return storedSounds(o)
}

/** Your edit to the review style note (see ai/style.ts for its size). */
export function reviewStyleEdit(v: unknown): { text: string; on: boolean } {
	const o = obj(v, 'review style')
	return { text: str(o.text, 'review style', MAX_STYLE_CHARS), on: bool(o.on, 'review style on') }
}

/** A reviewer notes key: "owner/name" (lower case), "local:<repo id>", or a wider home, "owner/*" or "*" (issue #448). */
export function notesKey(v: unknown): string {
	const k = str(v, 'repository', 300)
	if (k === '*') return k
	if (k.endsWith('/*')) {
		if (!/^[a-z0-9-]+$/.test(k.slice(0, -2))) bad('repository')
	} else if (k.startsWith('local:')) str(k.slice(6), 'repository', LIMITS.id)
	else if (!REPO_RE.test(k) || k !== k.toLowerCase()) bad('repository')
	return k
}

/** Your edit to a reviewer note (issue #278). Paths are trimmed; blank ones are dropped. */
export function reviewerNoteEdit(v: unknown): ReviewerNoteEdit {
	const o = obj(v, 'reviewer note')
	const note = str(o.text, 'note', MAX_REVIEWER_NOTE_CHARS)
	if (!note.trim()) bad('note (it is empty)')
	const paths = arr(o.paths, 'paths')
		.map((p) => text(p, 'path', MAX_NOTE_PATH_CHARS).trim())
		.filter(Boolean)
	if (paths.length > MAX_NOTE_PATHS) bad(`paths (at most ${MAX_NOTE_PATHS})`)
	return {
		id: o.id === null ? null : str(o.id, 'note id', LIMITS.id),
		text: note.trim(),
		rule: o.rule === null ? null : oneOf<FindingCategory>(o.rule, Object.keys(CATEGORY_LABEL) as Array<FindingCategory>, 'rule'),
		paths: [...new Set(paths)],
		on: bool(o.on, 'note on'),
	}
}

/** Your answer to a suggested note; an accepted draft is checked like a note you write. */
export function noteSuggestionAction(v: unknown): NoteSuggestionAction {
	const o = obj(v, 'answer')
	const kind = oneOf(o.kind, ['accept', 'later', 'never', 'undo'] as const, 'answer')
	if (kind !== 'accept') return { kind }
	const { text, paths } = reviewerNoteEdit({ id: null, text: o.text, rule: null, paths: o.paths, on: true })
	return { kind, text, paths }
}

/** Search words or a pull request link, for finding pull requests you reviewed. */
export function reviewedPrQuery(v: unknown): string {
	return text(v, 'search', 512)
}

/** The pull requests you picked for your review style. */
export function stylePrList(v: unknown): Array<StylePr> {
	const list = arr(v, 'pull requests')
	if (list.length > MAX_STYLE_PRS) bad(`pick at most ${MAX_STYLE_PRS} pull requests`)
	const out = list.map((x) => {
		const o = obj(x, 'pull request')
		const repo = str(o.repo, 'repository', 200)
		if (!REPO_RE.test(repo)) bad('repository')
		if (!Number.isSafeInteger(o.number) || (o.number as number) <= 0) bad('pull request number')
		return { repo, number: o.number as number, title: text(o.title, 'title', 1000) }
	})
	if (new Set(out.map((p) => `${p.repo.toLowerCase()}#${p.number}`)).size !== out.length)
		bad('pull requests (a pull request is picked twice)')
	return out
}

export function bool(v: unknown, what: string): boolean {
	if (typeof v !== 'boolean') bad(what)
	return v
}

export function compareTarget(v: unknown): CompareTarget {
	const o = obj(v, 'comparison target')
	if (o.kind === 'target')
		return { kind: 'target', target: reviewTarget(o.target), from: o.from == null ? null : str(o.from, 'review id', 200) }
	if (o.kind === 'snapshot') return { kind: 'snapshot', reviewId: str(o.reviewId, 'review id', 200) }
	bad('comparison target')
}

export function branchRef(v: unknown, what = 'branch'): string {
	const s = str(v, what, 1024)
	if (s !== 'HEAD' && !/^refs\/(heads|remotes)\/[^\0\s~^:?*[\\]+$/.test(s)) bad(what)
	return s
}

export function reviewTarget(v: unknown): ReviewTarget {
	const o = obj(v, 'review target')
	if (o.kind === 'branch') return { kind: 'branch', headRef: branchRef(o.headRef), baseRef: branchRef(o.baseRef, 'base branch') }
	if (o.kind === 'pr') return { kind: 'pr', repo: githubRepo(o.repo), number: prNumber(o.number) }
	if (o.kind === 'commits')
		return {
			kind: 'commits',
			from: revision(o.from, 'from commit'),
			to: revision(o.to, 'to commit'),
			mergeBase: bool(o.mergeBase, 'merge base'),
		}
	bad('review target')
}

/** Something git resolves to a commit: a SHA, `HEAD~3`, `main^`, a branch or tag. Never an option or a path. */
function revision(v: unknown, what: string): string {
	const s = str(v, what, 200)
	if (s.startsWith('-') || !/^[^\0\s:\\]+$/.test(s)) bad(what)
	return s
}

export function githubRepo(v: unknown): string {
	const s = str(v, 'GitHub repository', 200)
	if (!REPO_RE.test(s)) bad('GitHub repository')
	return s
}

export function prNumber(v: unknown): number {
	if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 1e9) bad('pull request number')
	return v
}

const PR_FILTERS = ['inbox', 'open', 'review-requested', 'mine', 'drafts', 'merged', 'closed', 'all'] as const

export function prQuery(v: unknown): PrQuery {
	const o = obj(v, 'pull request query')
	return {
		filter: oneOf(o.filter, PR_FILTERS, 'filter'),
		text: text(o.text, 'search', 500),
		cursor: o.cursor === null ? null : str(o.cursor, 'page cursor', 400),
	}
}

export function reviewEvent(v: unknown): ReviewEvent {
	return oneOf(v, ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const, 'review action')
}

/** GitHub refuses pull request bodies over 65,536 characters. */
export function prDescriptionText(v: unknown, what = 'description'): string {
	return text(v, what, 65_536)
}

export function reviewBody(v: unknown): string {
	return text(v, 'review summary', 65_000)
}

export function githubToken(v: unknown): string {
	if (typeof v !== 'string') bad('GitHub token')
	const k = v.trim()
	if (k.length < 20 || k.length > 512 || !/^[A-Za-z0-9_]+$/.test(k)) bad('GitHub token (letters, digits and underscores)')
	return k
}

function selection(v: unknown): BrowserState['selected'] {
	if (v === null) return null
	const o = obj(v, 'selection')
	if (o.kind === 'pr') return { kind: 'pr', number: prNumber(o.number) }
	if (o.kind === 'branch') return { kind: 'branch', ref: branchRef(o.ref) }
	bad('selection')
}

/** Browser UI state. Bounded so a runaway renderer cannot bloat the store. */
export function browserState(v: unknown): BrowserState {
	const o = obj(v, 'browser state')
	const section = str(o.section, 'section', 300)
	if (!['prs', 'pinned', 'local'].includes(section) && !section.startsWith('remote:')) bad('section')
	const list = (x: unknown, what: string): Array<string> => {
		const a = arr(x, what)
		if (a.length > 2000) bad(what)
		return [...new Set(a.map((s) => str(s, what, 1100)))]
	}
	const scroll: Record<string, number> = {}
	for (const [k, n] of Object.entries(obj(o.scroll, 'scroll')).slice(0, 50)) {
		if (typeof n === 'number' && Number.isFinite(n) && n >= 0) scroll[str(k, 'scroll key', 300)] = Math.round(n)
	}
	return {
		view: o.view === 'review' ? 'review' : 'browse',
		section: section as BrowserState['section'],
		prFilter: oneOf(o.prFilter, PR_FILTERS, 'filter'),
		prQuery: text(o.prQuery, 'search', 500),
		branchQuery: text(o.branchQuery, 'search', 500),
		selected: selection(o.selected),
		baseRef: o.baseRef === null ? null : branchRef(o.baseRef, 'base branch'),
		expanded: list(o.expanded, 'expanded folders'),
		pinned: list(o.pinned, 'pinned branches').map((r) => branchRef(r)),
		scroll,
		prStacks: o.prStacks === true,
	}
}

export function anchor(v: unknown, review: Review): Anchor {
	const o = obj(v, 'anchor')
	if (o.repoId !== review.repoId || o.baseSha !== review.baseSha || o.headSha !== review.headSha) bad('anchor snapshot')
	const side = o.side
	if (side !== null && side !== 'old' && side !== 'new') bad('anchor side')
	const a: Anchor = {
		repoId: review.repoId,
		baseSha: review.baseSha,
		headSha: review.headSha,
		fileKey: str(o.fileKey, 'anchor file'),
		oldPath: strOrNull(o.oldPath, 'anchor old path'),
		newPath: strOrNull(o.newPath, 'anchor new path'),
		side,
		startLine: side === null ? null : line(o.startLine, 'anchor start line'),
		endLine: side === null ? null : line(o.endLine, 'anchor end line'),
		excerpt: text(o.excerpt, 'anchor excerpt', LIMITS.excerpt),
	}
	if (side !== null && (a.endLine as number) < (a.startLine as number)) bad('anchor range')
	if (side === 'old' && a.oldPath === null) bad('anchor side')
	if (side === 'new' && a.newPath === null) bad('anchor side')
	return a
}

function comment(v: unknown, review: Review): ReviewComment {
	const o = obj(v, 'comment')
	return {
		id: str(o.id, 'comment id', LIMITS.id),
		anchor: anchor(o.anchor, review),
		body: text(o.body, 'comment body', LIMITS.body),
		createdAt: iso(o.createdAt, 'comment date'),
		updatedAt: iso(o.updatedAt, 'comment date'),
		findingId: optionalId(o.findingId, 'comment finding id'),
		...replyTo(o.replyTo, 'comment thread'),
	}
}

/** The GitHub thread a comment goes in as a reply (issue #373); kept only when set. */
function replyTo(v: unknown, what: string): { replyTo?: string } {
	const id = optionalId(v, what)
	return id ? { replyTo: id } : {}
}

function optionalId(v: unknown, what: string): string | null {
	return v === null || v === undefined ? null : str(v, what, LIMITS.id)
}

function draft(v: unknown, review: Review): CommentDraft {
	const o = obj(v, 'draft')
	return {
		id: str(o.id, 'draft id', LIMITS.id),
		anchor: anchor(o.anchor, review),
		body: text(o.body, 'draft body', LIMITS.body),
		commentId: o.commentId === null ? null : str(o.commentId, 'draft comment id', LIMITS.id),
		findingId: optionalId(o.findingId, 'draft finding id'),
		...replyTo(o.replyTo, 'draft thread'),
		updatedAt: iso(o.updatedAt, 'draft date'),
	}
}

/**
 * Accepts only user-editable review content; snapshot identity always comes from the stored review.
 * `knownFindings` maps the ids of findings produced by this review's AI runs to their original finding.
 */
export function reviewUpdate(
	v: unknown,
	stored: Review,
	knownFindings: ReadonlyMap<string, string>,
): Pick<Review, 'comments' | 'drafts' | 'viewed' | 'findingDecisions' | 'context'> {
	const o = obj(v, 'review')
	if (o.id !== stored.id || o.repoId !== stored.repoId) bad('review identity')
	const viewed = arr(o.viewed, 'viewed files').map((f) => str(f, 'viewed file'))
	// Where a comment was carried from is recorded by the main process; the renderer can keep it but not change it.
	const carried = new Map(stored.comments.filter((c) => c.carried).map((c) => [c.id, c.carried]))
	const comments = arr(o.comments, 'comments').map((c) => {
		const x = comment(c, stored)
		return carried.has(x.id) ? { ...x, carried: carried.get(x.id) } : x
	})
	const drafts = arr(o.drafts, 'drafts').map((d) => draft(d, stored))
	const findingDecisions = decisions(o.findingDecisions ?? {}, knownFindings)
	const published = new Set(comments.filter((c) => stored.publication?.comments[c.id] || c.carried?.published).map((c) => c.id))
	checkFindingLinks(comments, drafts, knownFindings, published)
	return { comments, drafts, viewed: [...new Set(viewed)], findingDecisions, context: reviewContext(o.context) }
}

/** Notes and text files for the AI reviewer; empty context is stored as none. */
function reviewContext(v: unknown): ReviewContext | undefined {
	if (v === undefined || v === null) return undefined
	const o = obj(v, 'review context')
	const notes = o.notes === undefined ? '' : text(o.notes, 'context notes', CONTEXT_LIMITS.notes)
	const list = arr(o.files ?? [], 'context files')
	if (list.length > CONTEXT_LIMITS.files) bad('context files (too many)')
	const files = list.map((f) => {
		const x = obj(f, 'context file')
		const body = text(x.text, 'context file text', CONTEXT_LIMITS.fileChars)
		if (body.includes('\u0000')) bad('context file (not text)')
		return {
			id: str(x.id, 'context file id', LIMITS.id),
			name: str(x.name, 'context file name', 255),
			text: body,
			addedAt: iso(x.addedAt, 'context file date'),
		}
	})
	if (new Set(files.map((f) => f.id)).size !== files.length) bad('context files (repeated id)')
	const shots = arr(o.images ?? [], 'context images')
	if (shots.length > CONTEXT_LIMITS.images) bad('context images (too many)')
	const images = shots.map((v) => {
		const x = obj(v, 'context image')
		if (typeof x.id !== 'string' || !/^[0-9a-f]{64}$/.test(x.id)) bad('context image id')
		if (!isImageType(x.mediaType)) bad('context image type')
		if (!Number.isSafeInteger(x.bytes) || (x.bytes as number) <= 0 || (x.bytes as number) > CONTEXT_LIMITS.imageBytes)
			bad('context image size')
		return {
			id: x.id,
			name: str(x.name, 'context image name', 255),
			mediaType: x.mediaType,
			bytes: x.bytes as number,
			addedAt: iso(x.addedAt, 'context image date'),
		}
	})
	if (new Set(images.map((i) => i.id)).size !== images.length) bad('context images (repeated image)')
	return notes.trim() || files.length || images.length ? { notes, files, ...(images.length ? { images } : {}) } : undefined
}

function decisions(v: unknown, known: ReadonlyMap<string, string>): Record<string, FindingDecision> {
	const o = obj(v, 'finding decisions')
	const out: Record<string, FindingDecision> = {}
	const entries = Object.entries(o)
	if (entries.length > LIMITS.items) bad('finding decisions')
	for (const [id, raw] of entries) {
		if (!known.has(id)) bad('finding decision (unknown finding)')
		out[id] = decision(raw)
		const history = obj(raw, 'finding decision').history
		if (history !== undefined) {
			const list = arr(history, 'decision history')
			if (list.length > 20) bad('decision history')
			out[id].history = list.map(decision)
		}
	}
	return out
}

function decision(raw: unknown): FindingDecision {
	const d = obj(raw, 'finding decision')
	if (d.status !== 'accepted' && d.status !== 'dismissed' && d.status !== 'open') bad('finding decision status')
	const out: FindingDecision = { status: d.status, decidedAt: iso(d.decidedAt, 'decision date') }
	if (d.status === 'dismissed') {
		if (d.reason !== undefined && d.reason !== null) out.reason = oneOf(d.reason, DISMISS_REASONS, 'dismiss reason')
		if (d.note !== undefined && d.note !== null) out.note = text(d.note, 'dismiss note', 500).trim() || null
		if (d.comment !== undefined) {
			const c = obj(d.comment, 'dismissed comment')
			if (typeof c.saved !== 'boolean') bad('dismissed comment saved')
			out.comment = { body: text(c.body, 'dismissed comment body', LIMITS.body), saved: c.saved }
		}
	}
	return out
}

/**
 * A finding can be added to the review once: one comment, or one new draft if no comment exists yet. Repeats of a
 * finding from later runs count as the same finding (`roots` maps every known finding id to its original). A comment
 * already on GitHub (`published`) doesn't count: a repeat raised again may answer it or go elsewhere (issue #373).
 */
export function checkFindingLinks(
	comments: Array<ReviewComment>,
	drafts: Array<CommentDraft>,
	roots: ReadonlyMap<string, string>,
	published: ReadonlySet<string> = new Set(),
): void {
	const linked = new Set<string>()
	for (const c of comments) {
		if (!c.findingId) continue
		const root = roots.get(c.findingId)
		if (!root) bad('comment finding link')
		if (published.has(c.id)) continue
		if (linked.has(root)) bad('comment finding link (finding added twice)')
		linked.add(root)
	}
	for (const d of drafts) {
		if (!d.findingId) continue
		const root = roots.get(d.findingId)
		if (!root) bad('draft finding link')
		if (d.commentId !== null) {
			const target = comments.find((c) => c.id === d.commentId)
			if (target && target.findingId !== d.findingId) bad('draft finding link')
			continue
		}
		if (linked.has(root)) bad('draft finding link (finding added twice)')
		linked.add(root)
	}
}

/** A scope, or only the files changed since the last finished run (the service works out which). */
export function aiStartScope(v: unknown, fileKeys: ReadonlySet<string>): AiStartScope {
	return obj(v, 'AI review scope').kind === 'changed' ? { kind: 'changed' } : aiScope(v, fileKeys)
}

export function aiScope(v: unknown, fileKeys: ReadonlySet<string>): AiScope {
	const o = obj(v, 'AI review scope')
	if (o.kind === 'all') return { kind: 'all' }
	if (o.kind === 'file') {
		const key = str(o.fileKey, 'file')
		if (!fileKeys.has(key)) bad('file (not part of this comparison)')
		return { kind: 'file', fileKey: key }
	}
	if (o.kind === 'files') {
		const keys = [...new Set(arr(o.fileKeys, 'files').map((k) => str(k, 'file')))]
		if (!keys.length) bad('files (at least one)')
		if (keys.some((k) => !fileKeys.has(k))) bad('file (not part of this comparison)')
		return { kind: 'files', fileKeys: keys }
	}
	bad('AI review scope')
}

/** A file path from the repository root: no absolute paths, no ".." parts. */
export function repoPath(v: unknown): string {
	const s = str(v, 'path')
	if (s.startsWith('/') || s.includes('\\') || s.includes('\0') || /^[A-Za-z]:/.test(s) || s.split('/').some((x) => x === '..' || x === ''))
		bad('path')
	return s
}

/** Up to 200 repository paths, without repeats. */
export function repoPaths(v: unknown): Array<string> {
	const list = arr(v, 'paths')
	if (list.length > 200) bad('paths (at most 200)')
	return [...new Set(list.map(repoPath))]
}

/** "This is wrong" with an optional note, or null to take it back. */
export function flagInput(v: unknown): { note: string | null } | null {
	if (v === null) return null
	const o = obj(v, 'flag')
	if (o.note !== null && typeof o.note !== 'string') bad('note')
	return { note: o.note === null ? null : text(o.note, 'note', 2000) }
}

/** One identifier, as go to definition reads it from the code. */
export function symbolName(v: unknown): string {
	const s = str(v, 'name', 200)
	if (!/^[A-Za-z_$][\w$]*$/.test(s)) bad('name')
	return s
}

/** A Python import's module path, as the renderer read it from the clicked line. */
export function pyImportRef(v: unknown): PyImportRef {
	const o = obj(v, 'import')
	const level = o.level
	if (typeof level !== 'number' || !Number.isInteger(level) || level < 0 || level > 32) bad('import level')
	const parts = arr(o.parts, 'import path')
	if (parts.length < 1 || parts.length > 64) bad('import path')
	return {
		level,
		parts: parts.map((p) => {
			const s = str(p, 'import path', 200)
			if (!/^[A-Za-z_]\w*$/.test(s)) bad('import path')
			return s
		}),
		name: bool(o.name, 'import name'),
	}
}

export function commitSha(v: unknown): string {
	if (!isSha(v)) bad('commit')
	return v
}

export function comparisonId(v: unknown): string {
	const s = str(v, 'comparison id', 200)
	const [a, b, extra] = s.split('..')
	if (extra !== undefined || !isSha(a) || !isSha(b)) bad('comparison id')
	return s
}

const PROVIDER_KINDS = ['openai', 'anthropic', 'gemini', 'openrouter', 'custom', 'claude-code', 'codex', 'fixture'] as const
const PROTOCOLS = [
	'openai-responses',
	'openai-chat',
	'anthropic-messages',
	'gemini-generate',
	'claude-cli',
	'codex-cli',
	'fixture',
] as const
const AUTH_METHODS = ['api-key', 'none'] as const

function oneOf<T extends string>(v: unknown, allowed: ReadonlyArray<T>, what: string): T {
	if (typeof v !== 'string' || !(allowed as ReadonlyArray<string>).includes(v)) bad(what)
	return v as T
}

function optional<T>(o: Record<string, unknown>, key: string, parse: (v: unknown) => T): T | undefined {
	return o[key] === undefined ? undefined : parse(o[key])
}

function contextWindow(v: unknown): number | null {
	if (v === null) return null
	if (typeof v !== 'number' || !Number.isInteger(v) || v < 1024 || v > 10_000_000) bad('context window (1,024 – 10,000,000 tokens)')
	return v
}

export function connectionId(v: unknown): string {
	const s = str(v, 'connection id', 64)
	if (!/^[0-9a-f-]{36}$/.test(s)) bad('connection id')
	return s
}

export function modelId(v: unknown): string {
	return str(v, 'model id', 200).trim()
}

export function newConnection(v: unknown): NewConnectionInput {
	const o = obj(v, 'connection')
	return {
		kind: oneOf(o.kind, PROVIDER_KINDS, 'provider'),
		label: optional(o, 'label', (x) => text(x, 'label', 80)),
		preset: optional(o, 'preset', (x) => (x === null ? null : str(x, 'preset', 40))),
		baseUrl: optional(o, 'baseUrl', (x) => str(x, 'endpoint URL', 2000)),
		protocol: optional(o, 'protocol', (x) => oneOf(x, PROTOCOLS, 'protocol')),
		auth: optional(o, 'auth', (x) => oneOf(x, AUTH_METHODS, 'authentication')),
		contextWindow: optional(o, 'contextWindow', contextWindow),
	}
}

export function connectionPatch(v: unknown): ConnectionPatch {
	const o = obj(v, 'connection settings')
	return {
		label: optional(o, 'label', (x) => text(x, 'label', 80)),
		baseUrl: optional(o, 'baseUrl', (x) => str(x, 'endpoint URL', 2000)),
		protocol: optional(o, 'protocol', (x) => oneOf(x, PROTOCOLS, 'protocol')),
		auth: optional(o, 'auth', (x) => oneOf(x, AUTH_METHODS, 'authentication')),
		contextWindow: optional(o, 'contextWindow', contextWindow),
		defaultModel: optional(o, 'defaultModel', (x) => (x === null ? null : modelId(x))),
	}
}

/** API keys: printable ASCII only, so control characters or pasted newlines never reach an HTTP header. */
export function apiKey(v: unknown): string {
	if (typeof v !== 'string') bad('API key')
	const k = v.trim()
	if (k.length < 8 || k.length > 4096 || !/^[\x21-\x7e]+$/.test(k)) bad('API key (8–4096 printable characters, no spaces)')
	return k
}

export function reviewerChoice(v: unknown): ReviewerChoice {
	const o = obj(v, 'reviewer')
	if (o.kind === 'model')
		return {
			kind: 'model',
			selection: modelSelection(o.selection),
			...(o.passes === undefined ? {} : { passes: bool(o.passes, 'focused passes setting') }),
			...(o.bugsOnly === undefined ? {} : { bugsOnly: bool(o.bugsOnly, 'bugs-only setting') }),
			...(o.persona == null ? {} : { persona: oneOf(o.persona, PERSONA_IDS, 'persona') }),
		}
	if (o.kind === 'team') return { kind: 'team', teamId: connectionId(o.teamId) }
	bad('reviewer')
}

export function reviewTeam(v: unknown): ReviewTeam {
	const o = obj(v, 'review team')
	const members = arr(o.members, 'team members')
	if (members.length < 1 || members.length > 8) bad('team members (1–8)')
	const team: ReviewTeam = {
		id: connectionId(o.id),
		name: str(text(o.name, 'team name', 80).trim(), 'team name', 80),
		members: members.map((m) => {
			const x = obj(m, 'team member')
			const rules = arr(x.rules, 'member rules').map((r) => oneOf(r, REVIEW_RULES, 'rule'))
			if (!rules.length) bad('member rules (at least one)')
			return {
				id: connectionId(x.id),
				role: str(text(x.role, 'role', 60).trim(), 'role name', 60),
				connectionId: connectionId(x.connectionId),
				modelId: modelId(x.modelId),
				rules: [...new Set(rules)],
				...(x.persona == null ? {} : { persona: oneOf(x.persona, PERSONA_IDS, 'persona') }),
				...(x.noWait != null && bool(x.noWait, 'wait setting') ? { noWait: true } : {}),
			}
		}),
		...(o.everyoneChecksBugs === undefined ? {} : { everyoneChecksBugs: bool(o.everyoneChecksBugs, 'everyone checks bugs setting') }),
	}
	if (new Set(team.members.map((m) => m.id)).size !== team.members.length) bad('team members (duplicate id)')
	return team
}

export function reviewRule(v: unknown): ReviewRule {
	return oneOf(v, REVIEW_RULES, 'rule')
}

export function reviewRules(v: unknown): Array<ReviewRule> {
	return arr(v, 'rules').map(reviewRule)
}

export function modelSelection(v: unknown): ModelSelection {
	const o = obj(v, 'model selection')
	return { connectionId: connectionId(o.connectionId), modelId: modelId(o.modelId) }
}

export function findingLevels(v: unknown): FindingLevelSettings {
	const o = obj(v, 'finding levels')
	const list = (x: unknown, what: string): Array<FindingLevel> => [
		...new Set(arr(x, what).map((l) => oneOf(l, FINDING_LEVELS, 'finding level'))),
	]
	const enabled = list(o.enabled, 'enabled levels')
	if (!enabled.length) bad('enabled levels (turn on at least one)')
	return { enabled, autoAdd: list(o.autoAdd, 'auto-added levels').filter((l) => enabled.includes(l)) }
}

export function reviewLimits(v: unknown): ReviewLimits {
	const o = obj(v, 'review limits')
	const n = (x: unknown, what: string, min: number, max: number): number => {
		if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max)
			bad(`${what} (${min.toLocaleString()}–${max.toLocaleString()})`)
		return x
	}
	return {
		contextLines: n(o.contextLines, 'context lines', 0, 500),
		maxBatchChars: n(o.maxBatchChars, 'characters per request', 8_000, 3_000_000),
		maxRunChars: n(o.maxRunChars, 'characters per run', 8_000, 50_000_000),
		relatedCode: o.relatedCode === undefined ? true : bool(o.relatedCode, 'related code setting'),
		lookups: o.lookups === undefined ? true : bool(o.lookups, 'lookups setting'),
		verify: o.verify === undefined ? true : bool(o.verify, 'double-check setting'),
		groupDuplicates: o.groupDuplicates === undefined ? false : bool(o.groupDuplicates, 'group duplicates setting'),
		narrate: o.narrate === undefined ? true : bool(o.narrate, 'narrate setting'),
	}
}

/** Dollars; null for no budget. Connections are keyed by connection id. */
export function budgetSettings(v: unknown): BudgetSettings {
	const o = obj(v, 'budgets')
	const usd = (x: unknown, what: string): number | null => {
		if (x === null || x === undefined) return null
		if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 1_000_000) bad(`${what} ($0–$1,000,000)`)
		return x
	}
	const raw = o.connections === undefined ? {} : obj(o.connections, 'connection budgets')
	const connections: BudgetSettings['connections'] = {}
	for (const [id, c] of Object.entries(raw)) {
		const one = obj(c, 'connection budget')
		connections[connectionId(id)] = { daily: usd(one.daily, 'daily budget'), monthly: usd(one.monthly, 'monthly budget') }
	}
	return {
		perRun: usd(o.perRun, 'run budget'),
		daily: usd(o.daily, 'daily budget'),
		monthly: usd(o.monthly, 'monthly budget'),
		connections,
	}
}

export function usagePeriod(v: unknown): UsagePeriod {
	return oneOf(v, ['day', 'month'], 'usage period')
}

export function outcomeFilter(v: unknown): OutcomeFilter {
	const o = obj(v, 'outcome filter')
	const key = (x: unknown, what: string) => (x === null ? null : str(x, what, 512))
	return {
		period: oneOf(o.period, ['30d', '12m', 'all'], 'outcome period'),
		repoId: key(o.repoId, 'repository'),
		promptVersion: key(o.promptVersion, 'prompt version'),
		group: o.group === null ? null : oneOf<OutcomeGroup>(o.group, ['defect', 'design', 'uncategorised'], 'finding group'),
		model: key(o.model, 'model'),
	}
}

/** Dollars per million tokens; null clears your price. */
export function modelPrice(v: unknown): ModelPrice | null {
	if (v === null) return null
	const o = obj(v, 'model price')
	const n = (x: unknown, what: string): number => {
		if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 10_000) bad(`${what} price ($0–$10,000 per million tokens)`)
		return x
	}
	return {
		input: n(o.input, 'input'),
		cachedInput: o.cachedInput === null || o.cachedInput === undefined ? null : n(o.cachedInput, 'cached input'),
		cacheWrite: o.cacheWrite === null || o.cacheWrite === undefined ? null : n(o.cacheWrite, 'cache write'),
		output: n(o.output, 'output'),
	}
}

const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/

function stringMap(v: unknown, what: string, key: RegExp): Record<string, string> | null {
	if (v === null) return null
	const o = obj(v, what)
	const entries = Object.entries(o)
	if (entries.length > 50) bad(what)
	for (const [k, x] of entries) if (!key.test(k) || typeof x !== 'string' || x.length > 8000 || /[\r\n\0]/.test(x)) bad(`${what} "${k}"`)
	return o as Record<string, string>
}

export function mcpServerInput(v: unknown): McpServerInput {
	const o = obj(v, 'MCP server')
	const name = str(o.name, 'MCP server name', 40).trim()
	if (!MCP_NAME.test(name)) bad('MCP server name (letters, digits, spaces, "-", "_" or ".")')
	const transport = o.transport === 'stdio' || o.transport === 'http' || o.transport === 'sse' ? o.transport : bad('MCP transport')
	const command = text(o.command, 'command', 1000).trim()
	if (transport === 'stdio' && (!command || /[\0\r\n]/.test(command))) bad('command')
	if (!Array.isArray(o.args) || o.args.length > 100 || o.args.some((a) => typeof a !== 'string' || a.length > 4000 || a.includes('\0')))
		bad('arguments')
	const url = text(o.url, 'URL', 2000).trim()
	if (transport !== 'stdio' && !/^https?:\/\/\S+$/.test(url) && !/\$\{/.test(url)) bad('URL (it must start with https:// or http://)')
	return {
		name,
		transport,
		command,
		args: o.args as Array<string>,
		url,
		env: stringMap(o.env, 'environment variable', VAR_NAME),
		headers: stringMap(o.headers, 'header', HEADER_NAME),
		enabled: bool(o.enabled, 'enabled'),
	}
}

export function mcpToolNames(v: unknown): Array<string> | null {
	if (v === null) return null
	if (!Array.isArray(v) || v.length > 500 || v.some((n) => typeof n !== 'string' || n.length === 0 || n.length > 200)) bad('tool names')
	return v as Array<string>
}

export function mcpKeys(v: unknown): Array<string> {
	if (!Array.isArray(v) || v.length > 100 || v.some((n) => typeof n !== 'string' || n.length === 0 || n.length > 300))
		bad('servers to import')
	return v as Array<string>
}
