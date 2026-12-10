import assert from 'node:assert/strict'
import { test } from 'node:test'
import { restoreFinding, setFindingDecision } from '../src/renderer/src/reviewOps.ts'
import { findingState, takeBackFinding } from '../src/shared/findings.ts'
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
