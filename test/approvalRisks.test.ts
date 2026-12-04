import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newApprovalRisk } from '../src/renderer/src/approvalRisks.ts'
import type { HeadChecks } from '../src/shared/ci.ts'

const ci = (failed: Array<string>, pending: Array<string>): HeadChecks => ({
	sha: 'abc',
	failed: failed.map((name) => ({ name, at: null })),
	pending,
	passed: 0,
	omitted: 0,
	readAt: '',
})
const none = { ci: ci([], []), hidden: 0, unviewed: 0, fixups: 0 }

test('what Before approving already showed goes out without asking again (#370)', () => {
	const shown = { ci: ci(['Lint'], ['Unit']), hidden: 1, unviewed: 12, fixups: 1 }
	assert.equal(newApprovalRisk(shown, shown), false)
	assert.equal(newApprovalRisk(shown, { ...shown, ci: ci(['Lint'], []) }), false, 'a check finishing is not news')
	assert.equal(newApprovalRisk(shown, none), false)
})

test('something that appeared since you looked asks once more', () => {
	assert.equal(newApprovalRisk({ ...none, ci: ci([], ['Unit']) }, { ...none, ci: ci(['Unit'], []) }), true)
	assert.equal(newApprovalRisk({ ...none, ci: null }, { ...none, ci: ci([], ['Unit']) }), true)
	assert.equal(newApprovalRisk(none, { ...none, unviewed: 3 }), true, 'unviewed files read after the box drew')
	assert.equal(newApprovalRisk(none, { ...none, fixups: 1 }), true)
})
