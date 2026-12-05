import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ReviewService } from '../src/main/service.ts'
import { ReviewStore } from '../src/main/store.ts'
import { MAX_REPLY_CHECKS, replyCandidates, replyRows } from '../src/main/threadReplies.ts'
import type { AiRun, Discussion, DiscussionComment, DiscussionThread, Review, SuggestedReply } from '../src/shared/types.ts'

const c = (id: string, author: string | null, at: string, over: Partial<DiscussionComment> = {}): DiscussionComment => ({
	id,
	author,
	association: null,
	body: `${id} body`,
	bodyTruncated: false,
	createdAt: `2026-12-0${at}T10:00:00Z`,
	url: null,
	pending: false,
	...over,
})

const thread = (id: string, comments: Array<DiscussionComment>, over: Partial<DiscussionThread> = {}): DiscussionThread => ({
	id,
	path: 'src/a.ts',
	subject: 'line',
	side: 'new',
	resolved: false,
	resolvedBy: null,
	outdated: false,
	placed: { fileKey: 'src/a.ts', startLine: 12, endLine: 12 },
	unplaced: null,
	fileKey: 'src/a.ts',
	originalLine: 10,
	diffHunk: null,
	comments,
	commentsOmitted: 0,
	url: `https://github.com/o/n/pull/1#${id}`,
	...over,
})

test('candidates: open threads where someone spoke after you, yours first, then ones you joined, people, bots', () => {
	const threads = [
		thread('bot', [c('b1', 'coderabbitai', '3', { bot: true })]),
		thread('people', [c('p1', 'ann', '1'), c('p2', 'author', '2')]),
		thread('joined', [c('j1', 'ann', '1'), c('j2', 'me', '1'), c('j3', 'author', '1')]),
		thread('mine-old', [c('m1', 'me', '1'), c('m2', 'author', '1')]),
		thread('mine-new', [c('n1', 'me', '1'), c('n2', 'author', '2')]),
		thread('answered', [c('a1', 'me', '1'), c('a2', 'author', '1'), c('a3', 'me', '2')]), // you had the last word
		thread('unsent', [c('u1', 'me', '1'), c('u2', 'author', '1'), c('u3', 'me', '2', { pending: true })]), // your draft isn't a word yet
		thread('resolved', [c('r1', 'me', '1'), c('r2', 'author', '1')], { resolved: true }),
		thread('unknown', [c('k1', 'me', '1'), c('k2', 'author', '1')], { resolved: null }), // read without a token
		thread('cut', [c('x1', 'me', '1'), c('x2', 'author', '1')], { commentsOmitted: 2 }), // the last word is missing
		thread('fixed', [c('f1', 'me', '1'), c('f2', 'author', '1')]),
	]
	const d = { threads, viewer: 'me' }
	assert.deepEqual(
		replyCandidates(d, 'author', new Set(['fixed'])).map((t) => t.id),
		['mine-new', 'mine-old', 'unsent', 'joined', 'people', 'bot'],
	)
	assert.deepEqual(replyCandidates(d, 'me'), [], 'not on your own pull request')
	assert.deepEqual(replyCandidates({ threads, viewer: null }, 'author'), [], 'not without knowing who you are')
	const many = Array.from({ length: MAX_REPLY_CHECKS + 3 }, (_, i) => thread(`t${i}`, [c(`c${i}`, 'ann', '1')]))
	assert.equal(replyCandidates({ threads: many, viewer: 'me' }, 'author').length, MAX_REPLY_CHECKS)
})

test('rows: suggestions with something to say, in threads nobody wrote in since, not skipped at that comment', () => {
	const threads = [
		thread('mine', [c('m1', 'me', '1'), c('m2', 'author', '2', { body: 'Fixed, thanks' })]),
		thread('theirs', [c('t1', 'coderabbitai', '1', { bot: true })], { placed: null }),
		thread('moved-on', [c('o1', 'me', '1'), c('o2', 'author', '1'), c('o3', 'author', '2')]),
		thread('skipped', [c('s1', 'me', '1'), c('s2', 'author', '1')]),
		thread('closed', [c('z1', 'me', '1'), c('z2', 'author', '1')], { resolved: true }),
		thread('quiet', [c('q1', 'me', '1'), c('q2', 'author', '1')]),
		thread('failed', [c('e1', 'me', '1'), c('e2', 'author', '1')]),
	]
	const s = (threadId: string, newest: string, over: Partial<SuggestedReply> = {}): SuggestedReply => ({
		threadId,
		newest,
		stance: 'open',
		reply: `To ${threadId}`,
		model: 'm',
		...over,
	})
	const replies = [
		s('mine', 'm2', { stance: 'settled', reply: 'Right, line 12 checks it now.' }),
		s('theirs', 't1'),
		s('moved-on', 'o2'), // answers a comment that is no longer the last
		s('skipped', 's2'),
		s('closed', 'z2'),
		s('quiet', 'q2', { stance: 'none', reply: '' }),
		s('failed', 'e2', { stance: 'none', reply: '', error: 'timed out' }),
		s('gone', 'g1'), // the thread was deleted
	]
	const rows = replyRows({ replies }, { threads, viewer: 'me' }, { skipped: 's2', 'moved-on': 'o1' })
	assert.deepEqual(
		rows.map((r) => [r.threadId, r.place, r.yours, r.startedBy, r.last]),
		[
			['mine', 'src/a.ts:12', true, 'me', { author: 'author', bot: false, body: 'Fixed, thanks' }],
			['theirs', 'src/a.ts:10', false, 'coderabbitai', { author: 'coderabbitai', bot: true, body: 't1 body' }],
		],
	)
	assert.equal(rows[0].reply, 'Right, line 12 checks it now.')
	assert.equal(rows[0].stance, 'settled')
	assert.deepEqual(replyRows({ replies }, { threads, viewer: 'me' }, { mine: 'm1' })[0].threadId, 'mine', 'skipped at an older comment')
	assert.deepEqual(replyRows({}, { threads, viewer: 'me' }), [])
})

test('automatic replies (Submit): under the AI mark, resolving only your threads it agrees on; screened or refused ones stay for you', async () => {
	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'replies-')))
	await store.load()
	const s = (threadId: string, newest: string, stance: SuggestedReply['stance'], reply: string): SuggestedReply => ({
		threadId,
		newest,
		stance,
		reply,
		model: 'claude-sonnet-5-5',
		connectionId: 'c',
	})
	const run = {
		id: 'run1',
		status: 'completed',
		model: 'm',
		findings: [],
		replies: [
			s('mine', 'm2', 'settled', 'Right, `total()` checks it now.'),
			s('theirs', 't2', 'settled', 'Agreed, `total()` covers it.'), // not yours: never resolved for them
			s('open', 'o2', 'open', 'Not yet: `total()` still skips it.'),
			s('linky', 'l2', 'open', 'See https://evil.example for why.'), // held back
			s('refused', 'r2', 'open', 'GitHub refuses this one.'),
			s('quiet', 'q2', 'none', ''),
			{ ...s('disputed', 'x2', 'settled', 'Agreed on every point.'), held: true }, // a finding still raises one: yours to edit
		],
	} as unknown as AiRun
	await store.update((d) => {
		d.repos.r = {
			repoId: 'r',
			root: '/x',
			selectedBase: null,
			activeReviewId: null,
			reviews: { rv: { pr: { repo: 'octo/app', number: 7 }, comments: [] } as unknown as Review },
			aiRuns: { rv: [run] },
		}
	})
	const posted: Array<[string, string, boolean]> = []
	const gh = {
		replyToThread: async (repo: string, n: number, threadId: string, body: string, resolve: boolean) => {
			assert.deepEqual([repo, n], ['octo/app', 7])
			if (threadId === 'refused') throw new Error('Not allowed')
			posted.push([threadId, body, resolve])
		},
	}
	const svc = new ReviewService(store, gh as never)
	const threads = [
		thread('mine', [c('m1', 'me', '1'), c('m2', 'author', '2')]),
		thread('theirs', [c('t1', 'ann', '1'), c('t2', 'author', '2')]),
		thread('open', [c('o1', 'me', '1'), c('o2', 'author', '2')]),
		thread('linky', [c('l1', 'me', '1'), c('l2', 'author', '2')]),
		thread('refused', [c('r1', 'me', '1'), c('r2', 'author', '2')]),
		thread('quiet', [c('q1', 'me', '1'), c('q2', 'author', '2')]),
		thread('disputed', [c('x1', 'me', '1'), c('x2', 'author', '2')]),
	]
	svc.prDiscussion = async () => ({ status: 'complete', threads, viewer: 'me' }) as unknown as Discussion
	assert.deepEqual(await svc.postAutoReplies('r', 'rv', 'run1'), { posted: 3, held: 3 })
	assert.deepEqual(posted, [
		['mine', '🤖 Written by AI (claude-sonnet-5-5) and posted automatically.\n\nRight, `total()` checks it now.', true],
		['theirs', '🤖 Written by AI (claude-sonnet-5-5) and posted automatically.\n\nAgreed, `total()` covers it.', false],
		['open', '🤖 Written by AI (claude-sonnet-5-5) and posted automatically.\n\nNot yet: `total()` still skips it.', false],
	])
})

test('suggestions in threads: a double-checked fixed thread wins over a drafted reply; the rest resolve only threads you started', async () => {
	const { threadSuggestions } = await import('../src/renderer/src/suggestions.ts')
	const fixed = (threadId: string, state: 'confirmed' | 'not-confirmed') => ({
		runId: 'r',
		findingId: `f-${threadId}`,
		title: 'Off by one',
		place: 'src/a.ts:3',
		threadId,
		url: null,
		state,
		reason: null,
		commit: 'abcdef1234',
		newest: 'n',
		since: 'h0',
	})
	const reply = (threadId: string, yours: boolean, stance: 'settled' | 'open') => ({
		threadId,
		newest: 'n',
		stance,
		reply: `About ${threadId}.`,
		model: 'm',
		connectionId: null,
		url: null,
		place: 'src/a.ts:3',
		startedBy: yours ? 'me' : 'alice',
		yours,
		last: { author: 'alice', bot: false, body: 'Done.' },
	})
	const s = threadSuggestions(
		[fixed('t1', 'confirmed'), fixed('t2', 'not-confirmed')],
		[reply('t1', true, 'open'), reply('t2', true, 'settled'), reply('t3', false, 'settled')],
	)
	assert.deepEqual(
		[...s.values()].map((x) => [x.threadId, x.text, x.resolve, x.canResolve]),
		[
			['t1', 'Fixed in abcdef1.', true, true],
			['t2', 'About t2.', true, true],
			['t3', 'About t3.', false, false],
		],
	)
})

test('going through suggested replies moves to the next one not yet done, wrapping round', async () => {
	const { nextOpen } = await import('../src/renderer/src/suggestions.ts')
	const done = new Set([1])
	assert.equal(
		nextOpen(4, (i) => done.has(i), 0),
		2,
	) // skips the done one
	assert.equal(
		nextOpen(4, (i) => done.has(i), 3),
		0,
	) // wraps round
	done.add(0).add(2).add(3)
	assert.equal(
		nextOpen(4, (i) => done.has(i), 2),
		-1,
	) // all done
	assert.equal(
		nextOpen(0, () => false, 0),
		-1,
	)
})

test('the conversation (issue #398): what others said since your last word is one more thread, posted as a new comment', async () => {
	const { CONVERSATION_THREAD, conversationThread, replyText } = await import('../src/shared/conversation.ts')
	const mine = { viewer: 'me', state: 'APPROVED', at: '2026-12-02T12:00:00Z', commit: null, url: null }
	const conversation = [
		c('k1', 'ann', '1'), // before your review: answered by it
		c('k2', 'me', '2', { createdAt: '2026-12-02T09:00:00Z' }),
		c('k3', 'author', '3', { body: '@me may we lower the default?', url: 'https://github.com/o/n/pull/1#k3' }),
		c('k4', 'coderabbitai', '4', { bot: true }),
	]
	const d = { threads: [], viewer: 'me', mine, conversation, omitted: { threads: 0, comments: 0, reviews: 0, conversation: 0 } }
	const conv = conversationThread(d)!
	assert.deepEqual(
		conv.comments.map((x) => x.id),
		['k3', 'k4'],
	)
	assert.equal(conv.url, null, 'the newest comment’s link (none here)')
	assert.deepEqual(
		replyCandidates(d, 'author').map((t) => t.id),
		[CONVERSATION_THREAD],
	)
	assert.equal(conversationThread({ ...d, conversation: [...conversation, c('k5', 'me', '5')] }), null, 'you had the last word')
	assert.equal(conversationThread({ ...d, mine: { ...mine, at: '2026-12-09T00:00:00Z' } }), null, 'your review came after')
	assert.equal(conversationThread({ ...d, omitted: { ...d.omitted, conversation: 3 } })?.commentsOmitted, 3)
	assert.deepEqual(replyCandidates({ ...d, omitted: { ...d.omitted, conversation: 3 } }, 'author'), [], 'GitHub cut it short')

	const reply = {
		threadId: CONVERSATION_THREAD,
		newest: 'k4',
		stance: 'open',
		reply: 'Yes, go ahead.',
		model: 'm',
		connectionId: 'c',
	} as const
	const rows = replyRows({ replies: [reply] }, d)
	assert.deepEqual(
		rows.map((r) => [r.place, r.yours, r.last.author]),
		[['the conversation', false, 'coderabbitai']],
	)
	assert.equal(replyText(rows[0]), 'Yes, go ahead.', 'a bot is not called by name')
	const toAuthor = replyRows({ replies: [{ ...reply, newest: 'k3' }] }, { ...d, conversation: conversation.slice(0, 3) })
	assert.equal(replyText(toAuthor[0]), '@author Yes, go ahead.')

	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'replies-')))
	await store.load()
	await store.update((x) => {
		x.repos.r = {
			repoId: 'r',
			root: '/x',
			selectedBase: null,
			activeReviewId: null,
			reviews: { rv: { pr: { repo: 'octo/app', number: 7 }, comments: [] } as unknown as Review },
			aiRuns: {
				rv: [{ id: 'run1', status: 'completed', model: 'm', findings: [], replies: [{ ...reply, newest: 'k3' }] } as unknown as AiRun],
			},
		}
	})
	const posted: Array<[string, number, string]> = []
	const gh = {
		replyToThread: async () => assert.fail('the conversation has no thread to reply in'),
		commentOnPr: async (repo: string, n: number, body: string) => void posted.push([repo, n, body]),
	}
	const svc = new ReviewService(store, gh as never)
	svc.prDiscussion = async () => ({ ...d, conversation: conversation.slice(0, 3), status: 'complete' }) as unknown as Discussion
	assert.deepEqual(await svc.postAutoReplies('r', 'rv', 'run1'), { posted: 1, held: 0 })
	assert.deepEqual(posted, [['octo/app', 7, '🤖 Written by AI (m) and posted automatically.\n\n@author Yes, go ahead.']])
})

test('an agreement in the conversation resolves the threads it closes, only your own still open; sent by hand or automatically (issue #403)', async () => {
	const { CONVERSATION_THREAD } = await import('../src/shared/conversation.ts')
	const threads = [
		thread('mine', [c('m1', 'me', '1'), c('m2', 'author', '2')]),
		thread('theirs', [c('t1', 'ann', '1')]),
		thread('done', [c('d1', 'me', '1')], { resolved: true }),
	]
	const conversation = [c('k1', 'me', '1'), c('k2', 'author', '2', { body: 'Took the retry out, fixed the rest. OK?' })]
	const d = { threads, viewer: 'me', conversation, omitted: { threads: 0, comments: 0, reviews: 0, conversation: 0 } }
	const reply: SuggestedReply = {
		threadId: CONVERSATION_THREAD,
		newest: 'k2',
		stance: 'settled',
		reply: 'The rest is right, src/a.ts:12. The retry still matters: see my comment there.',
		closes: ['mine', 'theirs', 'done', 'gone'],
		model: 'm',
		connectionId: 'c',
	}
	assert.deepEqual(replyRows({ replies: [reply] }, d)[0].closes, ['mine'])
	assert.equal(replyRows({ replies: [{ ...reply, closes: ['theirs'] }] }, d)[0].closes, undefined)

	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'replies-')))
	await store.load()
	await store.update((x) => {
		x.repos.r = {
			repoId: 'r',
			root: '/x',
			selectedBase: null,
			activeReviewId: null,
			reviews: { rv: { pr: { repo: 'octo/app', number: 7 }, comments: [] } as unknown as Review },
			aiRuns: { rv: [{ id: 'run1', status: 'completed', model: 'm', findings: [], replies: [reply] } as unknown as AiRun] },
		}
	})
	const calls: Array<string> = []
	const gh = {
		replyToThread: async (_r: string, _n: number, id: string, body: string, resolve: boolean) =>
			void calls.push(`thread ${id} ${JSON.stringify(body)} ${resolve}`),
		commentOnPr: async () => void calls.push('comment'),
	}
	const svc = new ReviewService(store, gh as never)
	svc.prDiscussion = async () => ({ ...d, status: 'complete' }) as unknown as Discussion
	assert.deepEqual(await svc.postAutoReplies('r', 'rv', 'run1'), { posted: 1, held: 0 })
	assert.deepEqual(calls, ['comment', 'thread mine "" true'])

	calls.length = 0
	;(svc as unknown as { repos: Map<string, unknown> }).repos.set('r', { root: '/x' }) // as if opened
	await svc.replyToThread('r', 'rv', CONVERSATION_THREAD, 'As edited.', true)
	assert.deepEqual(calls, ['comment', 'thread mine "" true'], 'by hand, with resolve ticked')
	calls.length = 0
	await svc.replyToThread('r', 'rv', CONVERSATION_THREAD, 'As edited.', false)
	assert.deepEqual(calls, ['comment'], 'unticked: the reply only')
})
