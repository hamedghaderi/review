import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildBackground, CONVERSATION_MAX, issueRefs, ISSUES_MAX, NOTES_MAX } from '../src/main/ai/background.ts'
import type { LinkedIssue } from '../src/main/github.ts'
import type { Discussion, DiscussionComment, DiscussionThread } from '../src/shared/types.ts'

test('issue references: #n, owner/name#n and issue links, in order, without repeats, the PR itself or code', () => {
	const body = [
		'Fixes #12 and closes acme/api#3.',
		'See https://github.com/acme/web/issues/40 and #12 again.',
		'Not #7 (the PR itself), not `#99`, not &#38; entities, not path/to#anchor? path/to#5 is a repo ref.',
		'```',
		'#100 in a code block',
		'```',
		'Pull links are not issues: https://github.com/acme/web/pull/41',
	].join('\n')
	assert.deepEqual(issueRefs(body, 'acme/web', 7), [
		{ repo: 'acme/web', number: 12 },
		{ repo: 'acme/api', number: 3 },
		{ repo: 'acme/web', number: 40 },
		{ repo: 'path/to', number: 5 },
	])
	assert.deepEqual(issueRefs('', 'acme/web', 1), [])
})

const issue = (over: Partial<LinkedIssue> = {}): LinkedIssue => ({
	repo: 'acme/web',
	number: 12,
	title: 'Refunds',
	url: 'u',
	state: 'OPEN',
	body: 'Subtract refunds.',
	closes: true,
	commentsTotal: 0,
	comments: [],
	...over,
})

const comment = (body: string, over: Partial<DiscussionComment> = {}): DiscussionComment => ({
	id: body,
	author: 'a',
	association: null,
	body,
	bodyTruncated: false,
	createdAt: '2026-10-01T00:00:00Z',
	url: null,
	pending: false,
	...over,
})

const thread = (path: string, resolved: boolean | null, comments: Array<DiscussionComment>): DiscussionThread => ({
	id: path,
	path,
	subject: 'line',
	side: 'new',
	resolved,
	resolvedBy: null,
	outdated: false,
	placed: null,
	unplaced: null,
	fileKey: null,
	originalLine: 4,
	diffHunk: null,
	comments,
})

const discussion = (over: Partial<Discussion> = {}): Discussion => ({
	status: 'complete',
	reason: null,
	fetchedAt: '',
	prHead: null,
	threads: [],
	reviews: [],
	conversation: [],
	omitted: { threads: 0, comments: 0, reviews: 0, conversation: 0 },
	...over,
})

test('background: open threads come before resolved ones, your unsubmitted comments are left out, and the summary counts them', () => {
	const b = buildBackground({
		description: null,
		issues: [],
		discussion: discussion({
			threads: [
				thread('a.ts', true, [comment('done already')]),
				thread('b.ts', false, [comment('why is this async?')]),
				thread('c.ts', null, [comment('my draft', { pending: true })]),
			],
			reviews: [
				{
					id: 'r',
					author: 'lead',
					state: 'CHANGES_REQUESTED',
					body: 'Needs tests',
					bodyTruncated: false,
					submittedAt: '2026-10-02T00:00:00Z',
					url: null,
				},
			],
		}),
	})
	const text = b.sections[0].text
	assert.equal(b.sections[0].tag, 'CONVERSATION')
	assert.ok(text.indexOf('b.ts:4 (open)') < text.indexOf('a.ts:4 (resolved)'))
	assert.ok(!text.includes('my draft'))
	assert.ok(text.includes('@lead [no write access] (2026-10-02): [review: changes_requested] Needs tests'))
	assert.equal(b.summary, 'conversation: 2 threads (1 open), 1 comment')
})

test('background: threads are labelled T1, T2… in the order sent, so a finding can name the one it raises again', () => {
	const b = buildBackground({
		description: null,
		issues: [],
		discussion: discussion({
			threads: [
				{ ...thread('a.ts', true, [comment('done already')]), url: 'https://github.com/acme/web/pull/7#discussion_r1' },
				thread('b.ts', false, [comment('why is this async?')]),
			],
		}),
	})
	const text = b.sections[0].text
	assert.ok(text.includes('Thread T1 on b.ts:4 (open):'))
	assert.ok(text.includes('Thread T2 on a.ts:4 (resolved):'))
	assert.doesNotMatch(text, /maintainer/, 'nobody’s word settles a point, only the code (issue #403)')
	assert.equal(b.threads.get('T1')?.id, 'b.ts')
	assert.deepEqual(b.threads.get('T2'), {
		id: 'a.ts',
		url: 'https://github.com/acme/web/pull/7#discussion_r1',
		path: 'a.ts',
	})
})

test('background: what others said in the conversation since your last word is C, marked, so a finding can raise it again (issue #403)', () => {
	const b = buildBackground({
		description: null,
		issues: [],
		discussion: discussion({
			viewer: 'me',
			conversation: [
				comment('Please look again.', { author: 'pat', createdAt: '2026-10-01T00:00:00Z' }),
				comment('Will do.', { author: 'me', createdAt: '2026-10-02T00:00:00Z' }),
				comment('I took the retry out again: out of scope.', { author: 'pat', createdAt: '2026-10-03T00:00:00Z', url: 'https://x/c3' }),
			],
		}),
	})
	const text = b.sections[0].text
	assert.match(text, /newest first \(C: the ones marked \[C\], said since your last word\):/)
	assert.match(text, /- \[C\] @pat \[no write access\] \(2026-10-03\): I took the retry out again/)
	assert.doesNotMatch(text, /\[C\] @pat[^\n]*Please look again/, 'before your last word')
	assert.deepEqual(b.threads.get('C'), { id: 'conversation', url: 'https://x/c3', path: '' })
	const none = buildBackground({ description: null, issues: [], discussion: discussion({ conversation: [comment('Hi')] }) })
	assert.equal(none.threads.get('C'), undefined, 'not without knowing who you are')
})

test('background: long resolved threads never push out the comments or the open threads; what is answered is sent near whole (issue #403)', () => {
	const resolved = Array.from({ length: 60 }, (_, i) =>
		thread(`old${i}.ts`, true, [comment(`${i} ${'r'.repeat(590)}`), comment(`fixed ${i}`)]),
	)
	const summary = `I took the retry and the guard out again, on purpose: ${'s'.repeat(2000)} END`
	const b = buildBackground({
		description: null,
		issues: [],
		discussion: discussion({
			viewer: 'me',
			threads: [...resolved, thread('open.ts', false, [comment(`why? ${'o'.repeat(1500)} OPEN-END`)])],
			conversation: [comment('LGTM', { author: 'me' }), comment(summary, { author: 'pat', createdAt: '2026-10-05T00:00:00Z' })],
		}),
	})
	const text = b.sections[0].text
	assert.ok(text.length <= CONVERSATION_MAX + 100, `conversation ${text.length}`)
	assert.match(text, /^Thread T1 on open\.ts:4 \(open\):\n[^\n]*OPEN-END/, 'open threads first, near whole')
	assert.match(text, /- \[C\] @pat [^\n]*END/, 'what was said since your last word, near whole')
	assert.ok(text.indexOf('[C] @pat') < text.indexOf('(resolved)'), 'then the comments, then resolved threads')
	assert.match(text, /\(\d+ more not shown: over the size limit\)/, 'only resolved threads were left out')
	assert.equal(b.threads.get('T1')?.id, 'open.ts')
	// For the repeat check and the reviewers' argument: the comments on the whole pull request alone, your own marked.
	assert.match(b.comments, /@pat [^\n]*took the retry and the guard out again, on purpose[^\n]*END/)
	assert.match(b.comments, /- @me \[you\][^\n]*: LGTM/)
	assert.doesNotMatch(b.comments, /Thread T1/)
	assert.equal(buildBackground({ description: null, issues: [], discussion: null }).comments, '')
})

test('background: the newest comments go through near whole even after your last word, so an author’s summary keeps its reasons', () => {
	const long = (tag: string) => `${tag} ${'w'.repeat(1500)} ${tag}-END`
	const at = (day: number) => `2026-10-0${day}T00:00:00Z`
	const b = buildBackground({
		description: null,
		issues: [],
		discussion: discussion({
			viewer: 'me',
			conversation: [
				comment(long('oldest'), { author: 'pat', createdAt: at(1) }),
				comment(long('summary'), { author: 'pat', createdAt: at(2) }),
				comment(long('other'), { author: 'kim', createdAt: at(3) }),
				comment('LGTM', { author: 'me', createdAt: at(4) }),
			],
		}),
	})
	const text = b.sections[0].text
	assert.match(text, /summary-END/, 'answered by your LGTM, still one of the newest three')
	assert.match(text, /other-END/)
	assert.doesNotMatch(text, /oldest-END/, 'older ones keep the short limit')
})

test('background: a resolved thread keeps its replies, where the decision is, over its long opening comment', () => {
	const b = buildBackground({
		description: null,
		issues: [],
		discussion: discussion({
			threads: [thread('a.ts', true, [comment(`${'o'.repeat(500)} OPENING-END`), comment(`${'r'.repeat(500)} REPLY-END`)])],
		}),
	})
	const text = b.sections[0].text
	assert.doesNotMatch(text, /OPENING-END/, 'the opening comment is cut to 300')
	assert.match(text, /REPLY-END/, 'the answer keeps 600')
})

test('background: your own comments are marked [you], so a choice you agreed to reads as decided (issue #403)', () => {
	const b = buildBackground({
		description: null,
		issues: [],
		discussion: discussion({
			viewer: 'me',
			threads: [thread('a.ts', true, [comment('Add a transaction?', { author: 'me' }), comment('Out on purpose.', { author: 'pat' })])],
			conversation: [comment('Makes sense, LGTM', { author: 'me', createdAt: '2026-10-02T00:00:00Z' })],
		}),
		pr: { login: 'pat', association: 'MEMBER' },
	})
	const text = b.sections[0].text
	assert.match(text, /- @me \[you\]: Add a transaction\?\n- @pat \[PR author\]: Out on purpose\./)
	assert.match(text, /- @me \[you\] \(2026-10-02\): Makes sense, LGTM/, 'your last word, so not part of C')
})

test('background: issues and the conversation stay within their budgets and say what was cut', () => {
	const long = 'x'.repeat(5000)
	const b = buildBackground({
		description: 'd',
		issues: [1, 2, 3].map((n) =>
			issue({
				number: n,
				body: long,
				commentsTotal: 80,
				comments: Array.from({ length: 20 }, (_, i) => ({ author: 'u', body: `${i} ${long}`, createdAt: null })),
			}),
		),
		discussion: discussion({ conversation: Array.from({ length: 200 }, (_, i) => comment(`note ${i} ${'y'.repeat(300)}`)) }),
	})
	const issues = b.sections.find((s) => s.tag === 'ISSUES')!.text
	const conversation = b.sections.find((s) => s.tag === 'CONVERSATION')!.text
	assert.ok(issues.length <= ISSUES_MAX + 600, `issues ${issues.length}`)
	assert.ok(issues.includes('[cut]'))
	assert.ok(issues.includes('Comments (latest 20 of 80):'))
	assert.ok(conversation.length <= CONVERSATION_MAX + 100, `conversation ${conversation.length}`)
	assert.match(conversation, /\(\d+ more not shown: over the size limit\)/)
	assert.equal(
		b.summary,
		'description; issue #1 (closes, 80 comments); issue #2 (closes, 80 comments); issue #3 (closes, 80 comments); conversation: 0 threads, 200 comments',
	)
})

test('background: an unreadable discussion and an empty one add nothing; only the description is sent', () => {
	for (const d of [discussion({ status: 'unavailable', reason: 'offline' }), discussion(), null]) {
		const b = buildBackground({ description: '  Adds refunds  ', issues: [], discussion: d })
		assert.deepEqual(
			b.sections.map((s) => [s.tag, s.text]),
			[['DESCRIPTION', 'Adds refunds']],
		)
		assert.equal(b.summary, 'description')
	}
	assert.deepEqual(buildBackground({ description: null, issues: [], discussion: null }), {
		sections: [],
		chars: 0,
		summary: null,
		threads: new Map(),
		comments: '',
		outside: [],
		people: new Set(),
	})
})

test('background: your notes and files come right after the description; files share what the notes leave', () => {
	const file = (id: string, name: string, n: number) => ({ id, name, text: name[0].repeat(n), addedAt: '' })
	const b = buildBackground({
		description: 'd',
		context: {
			notes: 'Focus on rounding.',
			files: [file('1', 'log.txt', 30_000), file('2', 'spec.md', 500), file('3', 'trace.json', 30_000)],
		},
		issues: [issue()],
		discussion: null,
	})
	assert.deepEqual(
		b.sections.map((s) => s.tag),
		['DESCRIPTION', 'NOTES', 'ISSUES'],
	)
	const notes = b.sections[1].text
	assert.ok(notes.startsWith('Focus on rounding.\n\n--- File: log.txt ---\n'))
	assert.ok(notes.includes(`--- File: spec.md ---\n${'s'.repeat(500)}\n`), 'a short file is sent whole')
	assert.ok(notes.length <= NOTES_MAX + 200, `notes ${notes.length}`)
	assert.equal(notes.split('[cut]').length, 3, 'the two long files are cut, evenly')
	assert.equal(b.summary, 'description; your notes, 3 files (log.txt, spec.md, trace.json); issue #12 (closes)')

	const onlyFile = buildBackground({
		description: null,
		context: { notes: ' ', files: [file('1', 'a.md', 10)] },
		issues: [],
		discussion: null,
	})
	assert.equal(onlyFile.summary, '1 file (a.md)')
	assert.equal(buildBackground({ description: null, context: { notes: '  ', files: [] }, issues: [], discussion: null }).summary, null)
})

test('people: who opened the pull request and wrote its issues and comments, lowercased', () => {
	const b = buildBackground({
		description: null,
		issues: [
			{
				repo: 'o/r',
				number: 1,
				title: 't',
				url: 'u',
				state: 'OPEN',
				body: 'mention @nobody',
				closes: true,
				commentsTotal: 1,
				comments: [{ author: 'Reporter', body: 'x', createdAt: null }],
				author: 'opener',
			},
		],
		discussion: null,
		pr: { login: 'PR-Author', association: 'MEMBER' },
	})
	assert.deepEqual([...b.people].sort(), ['opener', 'pr-author', 'reporter'])
})

test('bots: named as bots whatever their role, and are not people a finding can mention', () => {
	const b = buildBackground({
		description: null,
		issues: [],
		discussion: discussion({
			threads: [
				thread('a.ts', false, [
					comment('Possible null dereference here.', { author: 'coderabbitai', association: 'NONE', bot: true }),
					// An app installed by the organization can show a member's role; it still doesn't speak for the repository.
					comment('Resolved in abc123.', { author: 'helper-app', association: 'MEMBER', bot: true }),
				]),
			],
			conversation: [comment('Walkthrough: 3 files changed.', { author: 'greptile-apps', bot: true }), comment('LGTM', { author: 'Lead' })],
		}),
		pr: { login: 'author', association: 'MEMBER' },
	})
	const text = b.sections[0].text
	assert.ok(text.includes('@coderabbitai [bot]: Possible null dereference here.'))
	assert.ok(text.includes('@helper-app [bot]: Resolved in abc123.'))
	assert.ok(text.includes('@greptile-apps [bot] (2026-10-01): Walkthrough'))
	assert.deepEqual([...b.people].sort(), ['author', 'lead'], 'mentioning a bot can make it answer')
})
