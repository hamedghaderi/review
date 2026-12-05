import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildRepeatRequest, parseRepeat, repeatCandidates } from '../src/main/ai/repeats.ts'
import { buildDebateRequest } from '../src/main/ai/debate.ts'
import type { DiscussionThread, Finding, RuleEvaluation } from '../src/shared/types.ts'

const finding = (over: Partial<Finding> = {}): Finding =>
	({
		id: 'f',
		memberId: 'm1',
		anchor: { fileKey: 'a.ts', oldPath: 'a.ts', newPath: 'a.ts', side: 'new', startLine: 30, endLine: 32, headSha: 'h', excerpt: '' },
		...over,
	}) as Finding

const thread = (id: string, over: Partial<DiscussionThread> = {}): DiscussionThread =>
	({ id, path: 'a.ts', side: 'new', placed: null, originalLine: null, comments: [], ...over }) as DiscussionThread

test('repeat candidates: every thread on its file, wherever it sits, or one cited near it by another reviewer', () => {
	const threads = [
		thread('here', { placed: { fileKey: 'a.ts', startLine: 31, endLine: 31 } }),
		thread('moved', { originalLine: 38 }), // outdated: its line is from an older commit
		// The same problem anchored elsewhere: a real run raised a thread 500 lines away again as new.
		thread('far', { placed: { fileKey: 'a.ts', startLine: 530, endLine: 530 } }),
		thread('cited', { path: 'c.ts', placed: { fileKey: 'c.ts', startLine: 200, endLine: 200 } }),
		thread('own', { path: 'c.ts', placed: { fileKey: 'c.ts', startLine: 300, endLine: 300 } }),
		thread('other-file', { path: 'b.ts', placed: { fileKey: 'b.ts', startLine: 31, endLine: 31 } }),
		thread('unsent', { placed: { fileKey: 'a.ts', startLine: 30, endLine: 30 } }), // never sent to the reviewers
	]
	const labels = ['here', 'moved', 'far', 'cited', 'own', 'other-file'].map((id, i) => [id, `T${i + 1}`] as const)
	const labelOf = new Map(labels)
	const idOf = new Map(labels.map(([id, l]) => [l, id]))
	const ev = (checkedBy: string, note: string, line = 31): RuleEvaluation => ({
		rule: 'bug',
		requests: 1,
		checkedBy,
		nearMisses: [{ fileKey: 'a.ts', line, note }],
		why: [],
	})
	const evaluation = [ev('m2', 'Raised in T4, answered as intended.'), ev('m1', 'My own: T5 settled it.'), ev('m2', 'T3, far away', 80)]
	assert.deepEqual(
		repeatCandidates(finding(), threads, labelOf, idOf, evaluation).map((t) => t.id),
		['here', 'moved', 'far', 'cited'],
	)
	const linked = finding({ raisedBefore: { threadId: 'here', url: null, path: 'a.ts', outcome: 'agreed', whyAgain: 'x' } })
	assert.deepEqual(repeatCandidates(linked, threads, labelOf, idOf, evaluation), [], 'it already says which thread')
})

test('repeat answers: only a label that was sent counts; an empty reason means nothing new, and no reply', () => {
	const labels = new Set(['T1', 'T4'])
	assert.deepEqual(parseRepeat({ thread: 't4', outcome: 'rejected', why_again: '  ', reply: 'Ignored.' }, labels), {
		label: 'T4',
		outcome: 'rejected',
		whyAgain: '',
		reply: '',
	})
	assert.equal(parseRepeat({ thread: 'T1', outcome: 'rejected', why_again: 'New.', reply: ' As a reply. ' }, labels)?.reply, 'As a reply.')
	assert.equal(parseRepeat({ thread: null, outcome: 'unclear', why_again: '', reply: '' }, labels), null)
	assert.equal(parseRepeat({ thread: 'T9', outcome: 'agreed', why_again: 'New.', reply: 'x' }, labels), null)
	assert.throws(() => parseRepeat({ nope: true }, labels), /did not match/)
})

test('the repeat check and the reviewers’ argument get the comments on the whole pull request: a fix taken out on purpose is said there', () => {
	const f = finding({ title: 'The guard is gone', body: 'Restore it.', evidence: 'x' } as Partial<Finding>)
	const comments = '- @pat [PR author]: I took the guard out again on purpose.\n- @me [you]: LGTM'
	const repeat = buildRepeatRequest({ finding: f, threads: [], excerpt: 'code', comments })
	assert.match(
		repeat.input,
		/# Comments on the pull request as a whole, newest first\n- @pat \[PR author\]: I took the guard out again on purpose\./,
	)
	assert.match(repeat.instructions, /comments on the pull request as a whole, when given below, count like the thread/)
	assert.doesNotMatch(buildRepeatRequest({ finding: f, threads: [], excerpt: 'code', comments: '' }).input, /as a whole/)
	const debate = buildDebateRequest({ side: 'agreement', finding: f, agreement: 'Fair.', thread: null, turns: [], excerpt: null, comments })
	assert.match(debate.input, /# Comments on the pull request as a whole, newest first\n- @pat/)
})
