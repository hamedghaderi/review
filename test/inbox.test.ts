import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	canMarkSeen,
	diffInbox,
	homeCount,
	inboxStatus,
	keepSeen,
	requestCount,
	sortInbox,
	withSeen,
	type WatchedPr,
} from '../src/shared/inbox.ts'
import { GitHubService, ownChangesKey, type TokenStore } from '../src/main/github.ts'
import { InboxWatcher, type WatchEvent } from '../src/main/inboxWatch.ts'
import { ReviewService } from '../src/main/service.ts'
import { ReviewStore } from '../src/main/store.ts'
import type { CredentialStorageInfo, PrSummary, PrReviewer } from '../src/shared/types.ts'

const pr = (number: number, mine: Partial<PrReviewer> | null = null, over: Partial<PrSummary> = {}): PrSummary => ({
	number,
	title: `PR ${number}`,
	author: 'bob',
	state: 'open',
	headRef: `h${number}`,
	headOwner: 'o',
	baseRef: 'main',
	crossRepo: false,
	updatedAt: `2026-10-0${number % 9}T00:00:00Z`,
	url: `u${number}`,
	reviewRequested: null,
	reviewers: [],
	review: {
		decision: null,
		reviewers: mine ? [{ login: 'Me', verdict: 'commented', at: null, stale: false, behind: false, ...mine }] : [],
	},
	...over,
})

test('inbox status: new until looked at, re-requested after your review, new commits after your review', () => {
	assert.equal(inboxStatus(pr(1), 'me', true, false), 'new')
	assert.equal(inboxStatus(pr(1), 'me', true, true), 'waiting')
	assert.equal(inboxStatus(pr(1, {}), 'me', true, false), 're-requested', 'requested again after reviewing (login case ignored)')
	assert.equal(inboxStatus(pr(1, { stale: true, behind: true }), 'me', false, true), 'updated')
	assert.equal(
		inboxStatus(pr(1, { verdict: 'approved', stale: true, behind: false }), 'me', false, true),
		'reviewed',
		'an approval on an older commit, then a comment on the head: seen',
	)
	assert.equal(inboxStatus(pr(1, {}), 'me', false, true), 'reviewed')
	assert.equal(inboxStatus(pr(1), 'me', false, true), null, 'neither requested nor reviewed: not in the inbox')
	const sorted = sortInbox([
		{ ...pr(1), inbox: 'reviewed' },
		{ ...pr(2), inbox: 'new' },
		{ ...pr(3), inbox: 're-requested' },
		{ ...pr(4), inbox: 'new' },
	])
	assert.deepEqual(
		sorted.map((x) => x.number),
		[3, 4, 2, 1],
		'asked again first, then new (newest first), then reviewed',
	)
})

const w = (number: number, over: Partial<WatchedPr> = {}): WatchedPr => ({
	repo: 'Octo/App',
	number,
	title: `PR ${number}`,
	url: `u${number}`,
	author: 'bob',
	draft: false,
	reviewed: false,
	...over,
})

test('notifications: what changed since the last look; nothing on the first look; drafts wait until ready', () => {
	const first = diffInbox(null, [w(1), w(2, { draft: true })])
	assert.deepEqual(first.events, [], 'first look is a baseline')
	const next = diffInbox(first.state, [w(1), w(2), w(3), w(4, { draft: true }), w(5, { reviewed: true })])
	assert.deepEqual(
		next.events.map((e) => [e.kind, e.pr.number]),
		[
			['ready', 2],
			['requested', 3],
			['re-requested', 5],
		],
	)
	// Reviewed and asked again between two looks: still listed, now with your review.
	const again = diffInbox(next.state, [w(1, { reviewed: true })])
	assert.deepEqual(
		again.events.map((e) => [e.kind, e.pr.number]),
		[['re-requested', 1]],
	)
	assert.deepEqual(diffInbox(again.state, [w(1, { reviewed: true })]).events, [], 'no repeat')
})

function tokens(): TokenStore {
	const m = new Map<string, string>()
	const info: CredentialStorageInfo = { secure: true, backend: 'test', message: null }
	return {
		async save(id, secret) {
			m.set(id, secret)
			return 'saved'
		},
		async read(id) {
			const secret = m.get(id)
			return secret ? { state: 'saved', secret } : { state: 'none' }
		},
		peek: (id) => (m.has(id) ? 'saved' : 'none'),
		async remove(id) {
			m.delete(id)
		},
		storageInfo: () => info,
	}
}

test('notifications: new commits on a PR you reviewed, once per head commit; asked again after a review', () => {
	const reviewed = (head: string, over: Partial<WatchedPr> = {}) => w(1, { reviewed: true, requested: false, head, ...over })
	const base = diffInbox(null, [reviewed('a')])
	assert.deepEqual(base.events, [])
	assert.deepEqual(diffInbox(base.state, [reviewed('a')]).events, [], 'same head: nothing')
	const pushed = diffInbox(base.state, [reviewed('b', { stale: true })])
	assert.deepEqual(
		pushed.events.map((e) => [e.kind, e.pr.number]),
		[['updated', 1]],
	)
	assert.deepEqual(diffInbox(pushed.state, [reviewed('b', { stale: true })]).events, [], 'reported once per head commit')
	assert.deepEqual(
		diffInbox(pushed.state, [reviewed('c', { stale: true })]).events.map((e) => e.kind),
		['updated'],
		'another push is reported again',
	)
	assert.deepEqual(diffInbox(base.state, [reviewed('b', { stale: false })]).events, [], 'you reviewed the new head already')
	assert.deepEqual(diffInbox(base.state, [reviewed('b', { stale: true, draft: true })]).events, [], 'drafts stay quiet')
	// Reviewed, so listed only as reviewed; then the author asks again.
	assert.deepEqual(
		diffInbox(base.state, [w(1, { reviewed: true, requested: true, head: 'b', stale: true })]).events.map((e) => e.kind),
		['re-requested'],
	)
	// First sight (or state stored before heads were watched): no burst of old reviews.
	assert.deepEqual(diffInbox({}, [reviewed('b', { stale: true })]).events, [])
	assert.deepEqual(diffInbox({ 'octo/app#1': { draft: false, reviewed: true } }, [reviewed('b', { stale: true })]).events, [])
})

const node = (number: number, repo: string, reviewedByMe = false) => ({
	number,
	title: `PR ${number}`,
	url: `u${number}`,
	state: 'OPEN',
	isDraft: false,
	updatedAt: '2026-10-01T00:00:00Z',
	author: { login: 'bob' },
	repository: { nameWithOwner: repo },
	headRefName: `h${number}`,
	baseRefName: 'main',
	isCrossRepository: false,
	headRepositoryOwner: { login: 'octo' },
	reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'Team', slug: 'devs' } }] },
	headRefOid: 'head',
	reviewDecision: null,
	latestOpinionatedReviews: { nodes: [] },
	latestReviews: { nodes: reviewedByMe ? [{ author: { login: 'me' }, state: 'COMMENTED', submittedAt: 'x', commit: { oid: 'old' } }] : [] },
})

function fakeGitHub(answer: (q: string) => Array<ReturnType<typeof node>>) {
	const queries: Array<string> = []
	const gh = new GitHubService(tokens(), {
		base: 'http://gh.test',
		fetch: async (url, init) => {
			if (url.endsWith('/user')) return Response.json({ login: 'me' })
			const q = (JSON.parse(String(init.body)) as { variables: { q: string } }).variables.q
			queries.push(q)
			const nodes = answer(q)
			return Response.json({
				data: {
					viewer: { login: 'me' },
					search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes },
				},
			})
		},
	})
	return { gh, queries }
}

test('the Inbox combines requested and reviewed PRs; a team request counts as requested', async () => {
	const { gh, queries } = fakeGitHub((q) =>
		q.includes('review-requested:@me') ? [node(1, 'octo/app')] : [node(1, 'octo/app'), node(2, 'octo/app', true)],
	)
	await gh.setToken('t', false)
	const page = await gh.search('octo/app', { filter: 'inbox', text: '', cursor: null })
	assert.equal(queries.length, 2)
	assert.ok(queries.some((q) => q.startsWith('repo:octo/app is:pr is:open reviewed-by:@me -author:@me')))
	assert.deepEqual(
		page.items.map((x) => [x.number, x.reviewRequested]),
		[
			[1, 'you'],
			[2, 'others'], // reviewed by you, now waiting on a team
		],
	)
	assert.equal(page.items[1].review!.reviewers[0].stale, true, 'reviewed on an older commit')
})

test('the watcher notifies for every repository unless muted, and remembers what it saw across restarts', async () => {
	let open = [node(1, 'octo/app'), node(2, 'other/repo')]
	const { gh } = fakeGitHub(() => open)
	await gh.setToken('t', false)
	const dir = mkdtempSync(join(tmpdir(), 'inbox-'))
	const store = ReviewStore.in(dir)
	await store.load()
	const notified: Array<WatchEvent> = []
	const badges: Array<number> = []
	const make = (s: ReviewStore) =>
		new InboxWatcher({
			github: gh,
			store: s,
			known: () => new Map([['octo/app', 'repo-1']]),
			notify: (e) => notified.push(...e),
			badge: (n) => badges.push(n),
		})
	const watcher = make(store)
	try {
		await watcher.check()
		assert.deepEqual(notified, [], 'first check is a baseline')
		assert.deepEqual(badges, [2], 'badge counts every repository, opened in the app or not')
		open = [...open, node(3, 'octo/app'), node(4, 'other/repo'), node(5, 'octo/app', true)]
		await watcher.check()
	} finally {
		watcher.stop()
	}
	assert.deepEqual(
		notified.map((e) => [e.kind, e.pr.number, e.repoId]),
		[
			['requested', 3, 'repo-1'],
			['requested', 4, null], // no clone opened yet: clicking it asks for one
			['re-requested', 5, 'repo-1'],
		],
	)
	assert.deepEqual(
		store.read().inboxWatch?.prs?.map((p) => p.number),
		[1, 2, 3, 4, 5],
		'kept for the start page',
	)
	await store.flush()

	// After a restart, a request that arrived while the app was closed is reported.
	const reopened = ReviewStore.in(dir)
	await reopened.load()
	open = [...open, node(6, 'octo/app')]
	notified.length = 0
	const later = make(reopened)
	await later.check().finally(() => later.stop())
	assert.deepEqual(
		notified.map((e) => e.pr.number),
		[6],
	)

	// A muted repository neither notifies nor counts.
	await reopened.update((d) => void (d.mutedRepos = ['other/repo']))
	open = [...open, node(8, 'other/repo'), node(9, 'octo/app')]
	notified.length = 0
	const muted = make(reopened)
	await muted.check().finally(() => muted.stop())
	assert.deepEqual(
		notified.map((e) => e.pr.number),
		[9],
	)
	assert.equal(badges.at(-1), 5, '#1, #3, #5, #6 and #9 in octo/app')

	// Notifications off: still checked for the start page (and automatic review, which decides for itself), no badge.
	await gh.setNotifications({ enabled: false })
	open = [...open, node(7, 'octo/app')]
	const off = make(reopened)
	await off.check().finally(() => off.stop())
	assert.ok(reopened.read().inboxWatch?.prs?.some((p) => p.number === 7))
	assert.equal(badges.at(-1), 0, 'and the badge is cleared')
})

test('the watcher reports new commits on a PR you reviewed, and tells open lists when anything changed', async () => {
	let head = 'h1'
	const { gh, queries } = fakeGitHub((q) => (q.includes('reviewed-by:@me') ? [{ ...node(9, 'octo/app', true), headRefOid: head }] : []))
	await gh.setToken('t', false)
	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'inbox-')))
	await store.load()
	const notified: Array<WatchEvent> = []
	const badges: Array<number> = []
	let changes = 0
	const watcher = new InboxWatcher({
		github: gh,
		store,
		known: () => new Map([['octo/app', 'repo-1']]),
		notify: (e) => notified.push(...e),
		badge: (n) => badges.push(n),
		changed: () => changes++,
	})
	await watcher.check()
	assert.ok(queries.some((q) => q.startsWith('is:pr is:open reviewed-by:@me -author:@me')))
	assert.equal(changes, 1, 'the first look counts as a change')
	await watcher.check()
	assert.equal(changes, 1, 'nothing changed')
	head = 'h2'
	await watcher.check()
	watcher.stop()
	assert.deepEqual(
		notified.map((e) => [e.kind, e.pr.number, e.repoId]),
		[['updated', 9, 'repo-1']],
	)
	assert.equal(changes, 2)
	assert.deepEqual(badges, [1, 1, 1], 'new commits since your review count, as on the start page')
})

test('marking new commits seen: only for a reviewed PR waiting because of them, at that head, until the next push', () => {
	const pr = w(1, { reviewed: true, requested: false, stale: true, head: 'h2' })
	assert.equal(canMarkSeen(pr), true)
	assert.equal(canMarkSeen({ ...pr, requested: true }), false, 'a request is answered by reviewing')
	assert.equal(canMarkSeen({ ...pr, stale: false }), false, 'nothing new')
	assert.equal(canMarkSeen({ ...pr, head: null }), false)
	const seen = { 'octo/app#1': 'h2' }
	assert.equal(withSeen(pr, seen).stale, false)
	assert.equal(withSeen({ ...pr, head: 'h3' }, seen).stale, true, 'a later push waits for you again')
	assert.equal(withSeen({ ...pr, requested: true }, seen).requested, true, 'a request still stands')
	assert.deepEqual(
		keepSeen({ 'octo/app#1': 'h2', 'octo/app#2': 'h9', 'octo/app#3': 'h1' }, [pr, w(2, { head: 'h10' })]),
		{
			'octo/app#1': 'h2',
		},
		'moved on or no longer watched: forgotten',
	)
})

test('the watcher neither notifies nor counts new commits you marked seen, and forgets the mark at the next push', async () => {
	let head = 'h1'
	const { gh } = fakeGitHub((q) => (q.includes('reviewed-by:@me') ? [{ ...node(9, 'octo/app', true), headRefOid: head }] : []))
	await gh.setToken('t', false)
	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'inbox-')))
	await store.load()
	const notified: Array<WatchEvent> = []
	const badges: Array<number> = []
	const watcher = new InboxWatcher({
		github: gh,
		store,
		known: () => new Map(),
		notify: (e) => notified.push(...e),
		badge: (n) => badges.push(n),
	})
	const svc = new ReviewService(store, gh)
	try {
		await watcher.check()
		assert.equal(badges.at(-1), 1)
		await assert.rejects(svc.markCommitsSeen('octo/app', 9, 'h0'), /newer commits/)
		await assert.rejects(svc.markCommitsSeen('octo/app', 8, 'h1'), /not waiting/)
		const home = await svc.markCommitsSeen('Octo/App', 9, 'h1')
		assert.deepEqual(home.prs, [], 'off the start page at once')
		await watcher.check()
		assert.equal(badges.at(-1), 0, 'and off the badge')
		assert.deepEqual(store.read().seenHeads, { 'octo/app#9': 'h1' })
		head = 'h2'
		await watcher.check()
	} finally {
		watcher.stop()
	}
	assert.deepEqual(
		notified.map((e) => [e.kind, e.pr.number]),
		[['updated', 9]],
	)
	assert.equal(badges.at(-1), 1, 'the next push waits for you again')
	assert.deepEqual(store.read().seenHeads, {})
})

test('own changes: a base merge moves line numbers and context, not what the author changed', () => {
	const at = (start: number, context: string, added = '+  return a + b') => ({
		filename: 'src/sum.ts',
		status: 'modified',
		patch: `@@ -${start},3 +${start},3 @@\n ${context}\n-  return a\n${added}\n }`,
	})
	const logo = { filename: 'logo.png', status: 'added', sha: 'b1' }
	const key = ownChangesKey([at(10, 'function sum(a, b) {'), logo])
	assert.equal(ownChangesKey([logo, at(42, 'export function sum(a, b) {')]), key, 'base moved it down and renamed the context')
	assert.notEqual(ownChangesKey([at(10, 'function sum(a, b) {', '+  return a - b'), logo]), key, 'the author changed a line')
	assert.notEqual(ownChangesKey([at(10, 'function sum(a, b) {'), { ...logo, sha: 'b2' }]), key, 'a binary file changed')
	assert.notEqual(ownChangesKey([at(10, 'function sum(a, b) {')]), key, 'a file dropped')
	assert.equal(ownChangesKey(Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}`, status: 'added', patch: '+x' }))), null)
})

test('the watcher stays quiet when a push only merges the base branch, and speaks up when the author changes something', async () => {
	const A = 'a'.repeat(40)
	const B = 'b'.repeat(40)
	const C = 'c'.repeat(40)
	let head = A
	const own: Record<string, string> = { [A]: '+  return a + b', [B]: '+  return a + b', [C]: '+  return a - b' }
	const compares: Array<string> = []
	const gh = new GitHubService(tokens(), {
		base: 'http://gh.test',
		fetch: async (url, init) => {
			if (url.endsWith('/user')) return Response.json({ login: 'me' })
			const m = /\/repos\/octo\/app\/compare\/main\.\.\.([0-9a-f]{40})$/.exec(url)
			if (m) {
				compares.push(m[1])
				// After the merge the author's hunk sits lower down; only the line numbers differ.
				const start = m[1] === A ? 10 : 40
				return Response.json({
					files: [{ filename: 'sum.ts', status: 'modified', patch: `@@ -${start},2 +${start},2 @@\n-  return a\n${own[m[1]]}` }],
				})
			}
			const q = (JSON.parse(String(init.body)) as { variables: { q: string } }).variables.q
			const nodes = q.includes('reviewed-by:@me')
				? [
						{
							...node(9, 'octo/app', true),
							headRefOid: head,
							latestReviews: {
								nodes: [{ author: { login: 'me' }, state: 'COMMENTED', submittedAt: '2026-11-01T00:00:00Z', commit: { oid: A } }],
							},
						},
					]
				: []
			return Response.json({
				data: { viewer: { login: 'me' }, search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } },
			})
		},
	})
	await gh.setToken('t', false)
	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'inbox-')))
	await store.load()
	const notified: Array<WatchEvent> = []
	const badges: Array<number> = []
	const watcher = new InboxWatcher({
		github: gh,
		store,
		known: () => new Map(),
		notify: (e) => notified.push(...e),
		badge: (n) => badges.push(n),
	})
	try {
		await watcher.check()
		assert.deepEqual([badges.at(-1), compares], [0, []], 'your review is on the head: nothing to compare')
		head = B
		await watcher.check()
		assert.deepEqual(notified, [], 'only the base branch came in')
		assert.equal(badges.at(-1), 0)
		assert.deepEqual(store.read().seenHeads, { 'octo/app#9': B })
		assert.deepEqual(compares.sort(), [A, B])
		await watcher.check()
		assert.equal(compares.length, 2, 'each head is compared once')
		head = C
		await watcher.check()
	} finally {
		watcher.stop()
	}
	assert.deepEqual(
		notified.map((e) => [e.kind, e.pr.number]),
		[['updated', 9]],
	)
	assert.equal(badges.at(-1), 1, 'the author changed a line since your review')
	assert.deepEqual(store.read().seenHeads, {})
})

test('tab request count: open, non-draft requests in that repository only, as the dock badge counts them', () => {
	const state = {
		'acme/web#1': { draft: false, reviewed: false, requested: true },
		'acme/web#2': { draft: false, reviewed: true }, // older state without `requested`: a request
		'acme/web#3': { draft: true, reviewed: false, requested: true },
		'acme/web#4': { draft: false, reviewed: true, requested: false }, // listed only because you reviewed it
		'acme/website#5': { draft: false, reviewed: false, requested: true }, // another repository with the same prefix
	}
	assert.equal(requestCount(state, 'Acme/Web'), 2)
	assert.equal(requestCount(state, 'acme/website'), 1)
	assert.equal(requestCount(state, 'acme/api'), 0)
})

test('the start page lists what waits for you in every repository, with its clone and whether it is muted', async () => {
	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'inbox-')))
	await store.load()
	let login = 'me'
	const gh = { status: () => ({ state: 'connected', login }) } as unknown as GitHubService
	const svc = new ReviewService(store, gh)
	assert.deepEqual(svc.homeInbox(), { state: 'ready', at: null, prs: [] }, 'before the first check')
	await store.update((d) => {
		d.repos['repo-1'] = {
			repoId: 'repo-1',
			root: '/x/app',
			selectedBase: null,
			activeReviewId: null,
			reviews: {},
			aiRuns: {},
			githubResolved: 'Octo/App',
		}
		d.inboxWatch = {
			login: 'me',
			state: {},
			at: '2026-10-19T10:00:00Z',
			prs: [
				w(1, { repo: 'octo/app' }),
				w(2, { repo: 'other/repo', draft: true }),
				w(3, { repo: 'octo/app', reviewed: true, requested: false, stale: true }), // new commits since your review
				w(4, { repo: 'octo/app', reviewed: true, requested: false }), // reviewed, nothing new: not waiting
			],
		}
	})
	const home = svc.homeInbox()
	assert.deepEqual(
		home.prs.map((p) => [p.number, p.repoId, p.muted]),
		[
			[1, 'repo-1', false],
			[2, null, false],
			[3, 'repo-1', false],
		],
	)
	assert.equal(homeCount(home.prs), 2, 'drafts are listed, not counted')
	const muted = await svc.setRepoMuted('Octo/App', true)
	assert.deepEqual(store.read().mutedRepos, ['octo/app'])
	assert.equal(homeCount(muted.prs), 0)
	assert.equal((await svc.setRepoMuted('octo/app', false)).prs[0].muted, false)
	login = 'someone-else'
	assert.deepEqual(svc.homeInbox().prs, [], "another account's last look is not shown")
})

test('each pull request’s newest AI review, over all its snapshots; branches and failed runs are left out', async () => {
	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'inbox-')))
	await store.load()
	const run = (startedAt: string, status = 'completed') => ({ status, startedAt, findings: [], coverage: {} })
	const pr = (number: number) => ({ repo: 'Octo/App', number })
	await store.update((d) => {
		d.repos.r = {
			repoId: 'r',
			root: '/x',
			reviews: {
				old: { id: 'old', headSha: 'h1', pr: pr(1) },
				new: { id: 'new', headSha: 'h2', pr: pr(1) },
				branch: { id: 'branch', headSha: 'h3', pr: null },
				failed: { id: 'failed', headSha: 'h4', pr: pr(2) },
			},
			aiRuns: { new: [run('2026-12-02')], old: [run('2026-12-01')], branch: [run('2026-12-03')], failed: [run('2026-12-03', 'failed')] },
		} as never
	})
	const all = new ReviewService(store, null as never).prAiReviews()
	assert.deepEqual(
		all.map((x) => [x.pr, x.headSha]),
		[['octo/app#1', 'h2']],
	)
})
