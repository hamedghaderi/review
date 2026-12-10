import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findingState, takeBackFinding } from '../src/shared/findings.ts'
import type { Anchor, Finding, Review } from '../src/shared/types.ts'

const anchor = { fileKey: 'a.ts', oldPath: 'a.ts', newPath: 'a.ts', side: 'new', startLine: 3, endLine: 3 } as Anchor
const f = { id: 'f1', anchor, title: 'Off by one', replyTo: null } as unknown as Finding
const byId = new Map([[f.id, f]])
const roots = new Map<string, string>()
const comment = { id: 'c1', anchor, body: 'x', createdAt: '', updatedAt: '', findingId: 'f1' }
const editDraft = { id: 'd1', anchor, body: 'x2', commentId: 'c1', findingId: 'f1' }
const base = { comments: [comment], drafts: [editDraft], findingDecisions: {} } as unknown as Review

test('an added finding not on GitHub yet can be taken back: its comment and drafts go, and it is open again', () => {
	assert.equal(findingState(base, roots, f, byId), 'accepted')
	const out = takeBackFinding(base, roots, f, byId)!
	assert.deepEqual(out.comments, [])
	assert.deepEqual(out.drafts, [])
	assert.equal(findingState(out, roots, f, byId), 'open')
	const draftOnly = { ...base, comments: [], drafts: [{ ...editDraft, commentId: null }] } as unknown as Review
	assert.deepEqual(takeBackFinding(draftOnly, roots, f, byId)!.drafts, [])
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
