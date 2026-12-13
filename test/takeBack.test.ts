import assert from 'node:assert/strict'
import { test } from 'node:test'
import { restoreFinding, setFindingDecision } from '../src/renderer/src/reviewOps.ts'
import { findingState, takeBackFinding, withoutFindings } from '../src/shared/findings.ts'
import type { Anchor, Finding, Review } from '../src/shared/types.ts'

const anchor = { fileKey: 'a.ts', oldPath: 'a.ts', newPath: 'a.ts', side: 'new', startLine: 3, endLine: 3 } as Anchor
const f = { id: 'f1', anchor, title: 'Off by one', body: 'b', severity: 'nit', replyTo: null } as unknown as Finding
const byId = new Map([[f.id, f]])
const roots = new Map<string, string>()
const comment = { id: 'c1', anchor, body: 'saved text', createdAt: '', updatedAt: '', findingId: 'f1' }
const editDraft = { id: 'd1', anchor, body: 'edited text', commentId: 'c1', findingId: 'f1', updatedAt: '' }
const base = { comments: [comment], drafts: [editDraft], findingDecisions: {} } as unknown as Review

test('an added finding not on GitHub yet can be taken back: its comment and drafts go, and its latest text is kept', () => {
	assert.equal(findingState(base, roots, f, byId), 'accepted')
	const out = takeBackFinding(base, roots, f, byId)!
	assert.deepEqual(out.review.comments, [])
	assert.deepEqual(out.review.drafts, [])
	assert.equal(findingState(out.review, roots, f, byId), 'open')
	assert.deepEqual(out.comment, { body: 'edited text', saved: false }, 'an unsaved edit is newer than the saved comment')
	assert.deepEqual(takeBackFinding({ ...base, drafts: [] }, roots, f, byId)!.comment, { body: 'saved text', saved: true })
	const draftOnly = { ...base, comments: [], drafts: [{ ...editDraft, commentId: null }] } as unknown as Review
	assert.deepEqual(takeBackFinding(draftOnly, roots, f, byId)!.review.drafts, [])
})

test('an added finding whose comment is on GitHub cannot be taken back', () => {
	const posted = {
		...base,
		publication: { repo: 'o/n', number: 1, reviews: [], comments: { c1: { githubId: 'g', url: '', reviewId: 'r', body: 'x', at: '' } } },
	} as unknown as Review
	assert.equal(takeBackFinding(posted, roots, f, byId), null)
	const carried = { ...base, comments: [{ ...comment, carried: { published: true } }] } as unknown as Review
	assert.equal(takeBackFinding(carried, roots, f, byId), null)
})

test('restoring a finding dismissed after it was added brings its comment back as it was', () => {
	const dismiss = (r: Review): Review => {
		const taken = takeBackFinding(r, roots, f, byId)!
		return setFindingDecision(taken.review, f.id, 'dismissed', { reason: 'wrong', comment: taken.comment })
	}
	const saved = restoreFinding(dismiss({ ...base, drafts: [] }), f, roots)
	assert.deepEqual(
		saved.review.comments.map((c) => c.body),
		['saved text'],
	)
	assert.deepEqual(saved.review.drafts, [])
	assert.equal(saved.draftId, null)
	assert.equal(findingState(saved.review, roots, f, byId), 'accepted')

	const draft = restoreFinding(dismiss(base), f, roots)
	assert.deepEqual(draft.review.comments, [])
	assert.deepEqual(
		draft.review.drafts.map((d) => [d.id, d.body]),
		[[draft.draftId, 'edited text']],
	)

	const plain = restoreFinding(setFindingDecision({ ...base, comments: [], drafts: [] }, f.id, 'dismissed'), f, roots)
	assert.deepEqual([plain.review.comments, plain.review.drafts, plain.draftId], [[], [], null], 'never added: nothing comes back')

	const reopened = setFindingDecision(dismiss(base), f.id, 'open')
	assert.equal(reopened.findingDecisions.f1.history?.[0].comment, undefined, 'history keeps no comment text')
})

test('clearing findings drops what was made from them unless it is on GitHub, in every snapshot', () => {
	const plain = { ...comment, id: 'c2', findingId: null }
	const sent = { ...comment, id: 'c3' }
	const other = { ...comment, id: 'c4', findingId: 'kept' }
	const first = {
		id: 'r1',
		comments: [comment, plain, sent, other],
		drafts: [editDraft, { ...editDraft, id: 'd2', commentId: 'c3' }, { ...editDraft, id: 'd3', commentId: null }],
		findingDecisions: { f1: { status: 'dismissed' }, kept: { status: 'dismissed' } },
		publication: { comments: { c3: {} } },
	} as unknown as Review
	// The next snapshot got copies of the comments as plain ones; the posted one is marked as published.
	const copy = (id: string, of: string, published: boolean) => ({
		...comment,
		id,
		findingId: null,
		carried: { originId: of, published: published ? { url: 'u' } : null },
	})
	const second = {
		id: 'r2',
		comments: [copy('k1', 'c1', false), copy('k2', 'c2', false), copy('k3', 'c3', true)],
		drafts: [],
		findingDecisions: {},
	} as unknown as Review
	const [a, b] = withoutFindings([first, second], new Set(['f1']))
	assert.deepEqual(
		a.comments.map((c) => [c.id, c.findingId]),
		[
			['c2', null],
			['c3', null],
			['c4', 'kept'],
		],
		'the posted comment stays as a plain comment; another finding is untouched',
	)
	assert.deepEqual(
		a.drafts.map((d) => [d.id, d.findingId]),
		[['d2', null]],
		'only the edit of the comment that stays is kept',
	)
	assert.deepEqual(Object.keys(a.findingDecisions), ['kept'])
	assert.deepEqual(
		b.comments.map((c) => c.id),
		['k2', 'k3'],
		'the carried copy of an unposted finding comment goes too',
	)
})
