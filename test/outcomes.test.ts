import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileRecords, summarizeOutcomes } from '../src/main/ai/outcomes.ts'
import type { RepoState } from '../src/main/store.ts'
import type { AiRun, Finding, OutcomeFilter, Review, RunMember } from '../src/shared/types.ts'

const NOW = new Date('2026-10-23T12:00:00Z')
const ALL: OutcomeFilter = { period: 'all', repoId: null, promptVersion: null, group: null, model: null }
const anchor = {
	repoId: 'r',
	baseSha: 'b',
	headSha: 'h',
	fileKey: 'a.ts',
	oldPath: null,
	newPath: 'a.ts',
	side: 'new',
	startLine: 1,
	endLine: 1,
	excerpt: '',
}

const finding = (id: string, more: Partial<Finding> = {}): Finding =>
	({
		id,
		runId: '',
		excerptId: 'E1',
		anchor,
		severity: 'should_fix',
		title: id,
		evidence: '',
		repeatOf: null,
		category: 'bug',
		...more,
	}) as Finding

const run = (id: string, findings: Array<Finding>, more: Partial<AiRun> = {}): AiRun =>
	({
		id,
		reviewId: 'rev1',
		repoId: 'r',
		provider: 'openai',
		providerLabel: 'OpenAI',
		connectionId: 'c1',
		connectionLabel: 'OpenAI',
		model: 'gpt',
		fixture: false,
		promptVersion: 'v2',
		startedAt: '2026-10-20T10:00:00Z',
		findings,
		cost: { usd: 1, estimated: false, unpriced: false },
		...more,
	}) as AiRun

const review = (id: string, more: Partial<Review> = {}): Review =>
	({ id, repoId: 'r', comments: [], drafts: [], findingDecisions: {}, ...more }) as Review

const repo = (reviews: Array<Review>, runs: Record<string, Array<AiRun>>): RepoState =>
	({
		repoId: 'r',
		root: '/x/shop',
		githubRepo: 'owner/shop',
		reviews: Object.fromEntries(reviews.map((r) => [r.id, r])),
		aiRuns: runs,
	}) as RepoState

const comment = (findingId: string) => ({ id: `c-${findingId}`, anchor, body: '', createdAt: '', updatedAt: '', findingId })
const dismissed = (reason: 'wrong' | 'intended' | null, at = '2026-10-21T00:00:00Z') => ({
	status: 'dismissed' as const,
	decidedAt: at,
	reason,
})

const member = (id: string, model: string, connectionId: string, usd: number | null): RunMember =>
	({
		id,
		role: id,
		connectionId,
		connectionLabel: connectionId,
		provider: 'x',
		model,
		rules: [],
		status: 'completed',
		cost: usd === null ? null : { usd, estimated: false, unpriced: false },
	}) as RunMember

test('outcomes: a problem raised again by a re-run counts once, with the decision made on either finding', () => {
	const runs = [
		run('run1', [finding('f1'), finding('f2'), finding('f3', { category: 'convention' })]),
		run('run2', [finding('f1b', { repeatOf: 'f1' }), finding('f2b', { repeatOf: 'f2' })], { startedAt: '2026-10-21T10:00:00Z' }),
	]
	const rev = review('rev1', { comments: [comment('f1b')], findingDecisions: { f2: dismissed('wrong') } })
	const s = summarizeOutcomes([repo([rev], { rev1: runs })], ALL, NOW)
	assert.equal(s.total.raised, 3)
	assert.equal(s.total.accepted, 1)
	assert.equal(s.total.dismissed.wrong, 1)
	assert.equal(s.total.undecided, 1)
	assert.deepEqual(
		s.groups.map((g) => [g.key, g.counts.raised]),
		[
			['defect', 2],
			['design', 1],
		],
	)
	assert.deepEqual(s.cost, { usd: 2, estimated: false, unpriced: false })
	assert.equal(s.models[0].label, 'gpt')
	assert.equal(s.repos[0].label, 'owner/shop')
})

test('outcomes: your newest decision wins, and restoring a finding makes it undecided again', () => {
	const runs = [run('run1', [finding('f1'), finding('f2', { repeatOf: 'f1' })])]
	const rev = review('rev1', {
		findingDecisions: { f1: dismissed('wrong', '2026-10-21T00:00:00Z'), f2: { status: 'open', decidedAt: '2026-10-22T00:00:00Z' } },
	})
	const s = summarizeOutcomes([repo([rev], { rev1: runs })], ALL, NOW)
	assert.equal(s.total.undecided, 1)
	assert.equal(s.total.dismissed.wrong, 0)
})

test('outcomes: in a team, every member that reported the problem gets it once, also when folded under another', () => {
	const members = [member('m1', 'gpt', 'c1', 1), member('m2', 'claude', 'c2', 2), member('m3', 'gemini', 'c3', null)]
	const runs = [
		run(
			'run1',
			[
				finding('lead', { memberId: 'm1', alsoBy: ['m2'] }),
				finding('folded', { memberId: 'm3', mergedInto: 'lead' }),
				finding('own', { memberId: 'm2', category: 'misleading-name' }),
			],
			{ team: { id: 't1', name: 'Pair', members }, cost: null },
		),
	]
	const s = summarizeOutcomes([repo([review('rev1', { comments: [comment('lead')] })], { rev1: runs })], ALL, NOW)
	assert.equal(s.total.raised, 2)
	assert.equal(s.total.accepted, 1)
	const by = Object.fromEntries(s.models.map((m) => [m.label, [m.counts.raised, m.counts.accepted]]))
	assert.deepEqual(by, { gpt: [1, 1], claude: [2, 1], gemini: [1, 1] })
	assert.deepEqual(
		s.setups.map((x) => [x.label, x.detail, x.counts.raised]),
		[['Pair', 'Team', 2]],
	)
	// A member without a cost makes the team's cost a lower bound, not zero.
	assert.deepEqual(s.setups[0].cost, { usd: 3, estimated: false, unpriced: true })
	assert.deepEqual(s.models.find((m) => m.label === 'gemini')?.cost, { usd: 0, estimated: false, unpriced: true })
})

test('outcomes: carried findings and later snapshots are the same problem; only the run that raised it gets credit', () => {
	const from = { runId: 'run1', reviewId: 'rev1', headSha: 'h1' }
	const runs = {
		rev1: [run('run1', [finding('f1'), finding('f2')])],
		rev2: [
			run(
				'run2',
				[
					finding('f1', { carried: { from, decision: null, comment: null } }),
					finding('f2b', { previous: { from, findingId: 'f2', decision: null, comment: null, seen: [from] } }),
				],
				{ reviewId: 'rev2', model: 'claude', connectionId: 'c2', startedAt: '2026-10-22T10:00:00Z' },
			),
		],
	}
	// Decided in the newer snapshot only.
	const reviews = [review('rev1'), review('rev2', { findingDecisions: { f1: dismissed('intended') } })]
	const s = summarizeOutcomes([repo(reviews, runs)], ALL, NOW)
	assert.equal(s.total.raised, 2)
	assert.equal(s.total.dismissed.intended, 1)
	const by = Object.fromEntries(s.models.map((m) => [m.label, m.counts.raised]))
	assert.deepEqual(by, { gpt: 2, claude: 1 })
})

test('outcomes: probably fixed comes from a later snapshot, and a check that it still holds takes it back', () => {
	const from = { runId: 'run1', reviewId: 'rev1', headSha: 'h1' }
	const gone = (f: Finding, check?: 'holds' | 'wrong', state: 'fixed' | 'not-seen' = 'fixed') => ({
		finding: f,
		state,
		why: '',
		decision: null,
		comment: null,
		at: null,
		check: check ? { verdict: check, reason: '', level: null, checked: [], model: 'm' } : null,
	})
	const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => finding(id))
	const runs = {
		rev1: [run('run1', [a, b, c, d])],
		rev2: [
			run('run2', [], {
				reviewId: 'rev2',
				history: {
					from,
					baseMoved: false,
					rewritten: false,
					gone: [gone(a), gone(b, 'holds'), gone(c, 'wrong', 'not-seen'), gone(d, undefined, 'not-seen')],
				},
			}),
		],
	}
	const s = summarizeOutcomes([repo([review('rev1'), review('rev2')], runs)], ALL, NOW)
	assert.equal(s.total.raised, 4)
	assert.equal(s.total.fixed, 2) // a, and c once checked
})

test('outcomes: double-checks, failing tests and automatic reviews are counted apart', () => {
	const v = (verdict: 'holds' | 'wrong', error = false) => ({ verdict, reason: '', level: null, checked: [], model: 'm', error })
	const runs = [
		run('run1', [
			finding('f1', { verification: v('wrong') }),
			finding('f2', { verification: v('holds') }),
			finding('f3', { verification: v('wrong', true), reproducer: { path: 't.ts', code: 'x', asserts: '', model: 'm', at: '' } }),
		]),
		run('auto', [finding('f4')], { auto: true }),
		run('fixture', [finding('f5')], { fixture: true }),
	]
	const s = summarizeOutcomes([repo([review('rev1', { comments: [comment('f4')] })], { rev1: runs })], ALL, NOW)
	assert.equal(s.total.raised, 4)
	assert.equal(s.total.checked, 2)
	assert.equal(s.total.likelyWrong, 1)
	assert.equal(s.total.reproduced, 1)
	assert.equal(s.total.auto, 1)
	assert.equal(s.total.accepted, 0)
})

test('outcomes: the double-check is set against your decision, by the model that checked (issue #332)', () => {
	// The run's model is "gpt": "gpt-checker" is another model of its maker, "claude-other" another maker's.
	const v = (verdict: 'holds' | 'wrong' | 'unsure', model = 'gpt-checker', error = false) => ({
		verdict,
		reason: '',
		level: null,
		checked: [],
		model,
		error,
	})
	const runs = [
		run('run1', [
			finding('f1', { verification: v('holds') }), // accepted: both real
			finding('f2', { verification: v('holds') }), // dismissed as wrong: too lenient
			finding('f3', { verification: v('wrong') }), // accepted: too harsh
			finding('f4', { verification: v('wrong') }), // dismissed as intended: says nothing
			finding('f5', { verification: v('unsure', 'claude-other') }), // dismissed as wrong
			finding('f6', { verification: v('holds') }), // undecided
			finding('f7', { verification: v('wrong', 'gpt-checker', true) }), // failed check, accepted
			finding('f9', { verification: v('holds', 'gpt') }), // checked by the model that raised it, accepted
		]),
		run('auto', [finding('f8', { verification: v('holds') })], { auto: true }), // only an automatic review's comment
	]
	const rev = review('rev1', {
		comments: [comment('f1'), comment('f3'), comment('f7'), comment('f8'), comment('f9')],
		findingDecisions: { f2: dismissed('wrong'), f4: dismissed('intended'), f5: dismissed('wrong') },
	})
	const s = summarizeOutcomes([repo([rev], { rev1: runs })], ALL, NOW)
	const none = { real: 0, wrong: 0 }
	assert.deepEqual(s.judge, [
		{ model: 'gpt-checker', by: 'same-maker', cells: { holds: { real: 1, wrong: 1 }, unsure: none, wrong: { real: 1, wrong: 0 } } },
		{ model: 'claude-other', by: 'other-maker', cells: { holds: none, unsure: { real: 0, wrong: 1 }, wrong: none } },
		{ model: 'gpt', by: 'same-model', cells: { holds: { real: 1, wrong: 0 }, unsure: none, wrong: none } },
	])
})

test('outcomes: the near-miss check, by who checked, with your decision on the problems it raised (issue #435)', () => {
	const check = (
		verdict: 'safe' | 'problem' | 'unsure',
		memberId: string,
		model: string,
		more: { findingId?: string; error?: boolean } = {},
	) => ({
		verdict,
		reason: '',
		checked: [],
		model,
		memberId,
		findingId: null,
		...more,
	})
	const miss = (c?: ReturnType<typeof check>) => ({ fileKey: 'a.ts', line: 1, note: '', ...(c ? { check: c } : {}) })
	const team = {
		id: 't',
		name: 'Team',
		members: [member('m1', 'claude-opus', 'c1', 1), member('m2', 'gpt-5', 'c2', 1), member('m3', 'claude-sonnet', 'c1', 1)],
	}
	const evaluation = [
		{
			rule: 'bug',
			requests: 1,
			checkedBy: 'm1',
			nearMisses: [
				miss(check('problem', 'm2', 'gpt-5', { findingId: 'f1' })), // another maker; accepted
				miss(check('safe', 'm2', 'gpt-5')),
				miss(check('problem', 'm3', 'claude-sonnet', { findingId: 'f2' })), // same maker; dismissed as wrong
				miss(check('unsure', 'm2', 'gpt-5', { error: true })), // the check failed
				miss(), // never checked
			],
		},
		// Checked by the member whose near miss it was (nobody else was left); the finding is undecided.
		{ rule: 'security', requests: 1, checkedBy: 'm2', nearMisses: [miss(check('problem', 'm2', 'gpt-5', { findingId: 'f3' }))] },
	]
	const runs = [run('run1', [finding('f1'), finding('f2'), finding('f3')], { team, evaluation } as Partial<AiRun>)]
	const rev = review('rev1', { comments: [comment('f1')], findingDecisions: { f2: dismissed('wrong') } })
	const state = [repo([rev], { rev1: runs })]
	assert.deepEqual(summarizeOutcomes(state, ALL, NOW).nearMiss, [
		{ by: 'same-model', safe: 0, unsure: 0, problem: 1, accepted: 0, wrong: 0, failed: 0 },
		{ by: 'same-maker', safe: 0, unsure: 0, problem: 1, accepted: 0, wrong: 1, failed: 0 },
		{ by: 'other-maker', safe: 1, unsure: 0, problem: 1, accepted: 1, wrong: 0, failed: 1 },
	])
	// The model filter is the reviewer whose near miss it was; only correctness rules are checked.
	assert.deepEqual(
		summarizeOutcomes(state, { ...ALL, model: 'c2\u0000gpt-5' }, NOW).nearMiss.map((r) => r.by),
		['same-model'],
	)
	assert.deepEqual(summarizeOutcomes(state, { ...ALL, group: 'design' }, NOW).nearMiss, [])
})

test('outcomes: by level, a problem counts at the level its lead finding was shown at, most severe first', () => {
	const runs = [
		run('run1', [
			finding('f1', { severity: 'nit' }),
			finding('f2', { severity: 'blocking' }),
			finding('f3', { severity: 'blocking' }),
			finding('f4', { severity: 'high' }),
		]),
		// A re-run raising f2 again at another level is still the one problem, at its first level.
		run('run2', [finding('f2b', { severity: 'should_fix', repeatOf: 'f2' })], { startedAt: '2026-10-21T10:00:00Z' }),
	]
	const rev = review('rev1', {
		findingDecisions: { f2: dismissed(null), f3: { status: 'dismissed', decidedAt: '2026-10-21T00:00:00Z', reason: 'not-worth-it' } },
	})
	const s = summarizeOutcomes([repo([rev], { rev1: runs })], ALL, NOW)
	assert.deepEqual(
		s.levels.map((l) => [l.level, l.counts.raised]),
		[
			['blocking', 2],
			['nit', 1],
			['high', 1],
		],
	)
	assert.equal(s.levels[0].counts.dismissed['not-worth-it'], 1)
})

test('outcomes: filters by period, prompt version, group and model; a group filter leaves cost out', () => {
	const runs = [
		run('old', [finding('f1')], { startedAt: '2026-08-01T00:00:00Z', promptVersion: 'v1' }),
		run('new', [finding('f2'), finding('f3', { category: 'convention' })]),
		run('other', [finding('f4')], { model: 'claude', connectionId: 'c2' }),
	]
	const repos = [repo([review('rev1')], { rev1: runs })]
	assert.equal(summarizeOutcomes(repos, { ...ALL, period: '30d' }, NOW).total.raised, 3)
	assert.equal(summarizeOutcomes(repos, { ...ALL, promptVersion: 'v1' }, NOW).total.raised, 1)
	const design = summarizeOutcomes(repos, { ...ALL, group: 'design' }, NOW)
	assert.equal(design.total.raised, 1)
	assert.equal(design.cost, null)
	assert.ok(design.models.every((m) => m.cost === null))
	const claude = summarizeOutcomes(repos, { ...ALL, model: 'c2\u0000claude' }, NOW)
	assert.equal(claude.total.raised, 1)
	assert.deepEqual(
		claude.models.map((m) => m.label),
		['claude'],
	)
	assert.deepEqual(claude.cost, { usd: 1, estimated: false, unpriced: false })
	// The filter lists stay whole, so you can switch back.
	assert.equal(claude.allModels.length, 2)
	assert.deepEqual(claude.promptVersions, ['v2', 'v1'])
	assert.equal(summarizeOutcomes(repos, { ...ALL, repoId: 'elsewhere' }, NOW).total.raised, 0)
})

test('outcomes: after merge, a problem takes its strongest result across re-runs, and only reverts and changes are listed', () => {
	const runs = [
		run('run1', [finding('f1'), finding('f2'), finding('f3'), finding('f4')]),
		run('run2', [finding('f1b', { repeatOf: 'f1' })], { startedAt: '2026-10-21T10:00:00Z' }),
	]
	const commit = (sha: string, at: string) => ({ sha, subject: `commit ${sha}`, at })
	const s = summarizeOutcomes(
		[
			{
				...repo([review('rev1')], { rev1: runs }),
				followedAt: '2026-10-22T00:00:00Z',
				merged: {
					'7': {
						repo: 'owner/shop',
						title: 'Pull request',
						mergeCommit: 'm',
						mergedAt: '2026-10-01T00:00:00Z',
						baseRef: 'main',
						until: '2026-10-22T00:00:00Z',
						done: false,
						findings: {
							f1: { state: 'untouched', commit: null, reason: null },
							f1b: { state: 'changed', commit: commit('aaa', '2026-10-04T12:00:00Z'), reason: null },
							f2: { state: 'reverted', commit: commit('bbb', '2026-10-10T00:00:00Z'), reason: null },
							f3: { state: 'unknown', commit: null, reason: 'rewritten' },
						},
					},
					'8': null,
				},
			},
		],
		ALL,
		NOW,
	)
	assert.equal(s.total.raised, 4)
	assert.equal(s.total.followed, 2, 'unknown and never followed are left out')
	assert.equal(s.total.changedAfterMerge, 1, 'f1 counts once, as changed')
	assert.equal(s.total.reverted, 1)
	assert.deepEqual(
		s.afterMerge.map((i) => [i.state, i.commit.sha, i.days, i.number]),
		[
			['reverted', 'bbb', 9, 7],
			['changed', 'aaa', 3, 7],
		],
	)
	assert.equal(s.followedAt, '2026-10-22T00:00:00Z')
})

test('outcomes: asked first counts findings you asked the AI about before your first decision (issue #425)', () => {
	const ask = (at: string) => ({ thread: [{ id: `q${at}`, role: 'you' as const, text: 'what do you mean?', at }] })
	const runs = [
		run('run1', [
			finding('before-dismiss', ask('2026-10-20T12:00:00Z')),
			finding('after-dismiss', ask('2026-10-22T00:00:00Z')),
			finding('before-accept', { ...ask('2026-10-20T12:00:00Z'), category: 'convention' }),
			finding('undecided', ask('2026-10-20T12:00:00Z')),
			finding('reopened', ask('2026-10-20T12:00:00Z')),
		]),
		run('auto', [finding('auto', ask('2026-10-20T12:00:00Z'))], { auto: true }),
	]
	const rev = review('rev1', {
		comments: [{ ...comment('before-accept'), createdAt: '2026-10-21T00:00:00Z' }, comment('auto')],
		findingDecisions: {
			'before-dismiss': dismissed('wrong'),
			'after-dismiss': dismissed('wrong'),
			// First dismissed before the question, restored, then dismissed again after it: the first decision counts.
			reopened: { ...dismissed('intended'), history: [dismissed('intended', '2026-10-20T11:00:00Z')] },
		},
	})
	const s = summarizeOutcomes([repo([rev], { rev1: runs })], ALL, NOW)
	assert.equal(s.total.askedFirst, 2, 'only before-dismiss and before-accept')
	assert.deepEqual(
		s.rules.map((r) => [r.key, r.counts.askedFirst]),
		[
			['bug', 1],
			['convention', 1],
		],
	)
})

test('outcomes: author asked counts posted findings whose PR author asked what they mean, of posted (issue #428)', () => {
	const pub = (id: string) => ({ githubId: `g-${id}`, url: `u-${id}`, reviewId: 'g', body: '', at: '' })
	const ask = (findingId: string, asked: boolean) => ({
		threadId: `T-${findingId}`,
		findingId,
		reply: 'r',
		asked,
		reason: '',
		model: 'm',
		at: '',
	})
	const runs = [run('run1', [finding('asked'), finding('scope'), finding('quiet'), finding('draft')])]
	const rev = review('rev1', {
		comments: ['asked', 'scope', 'quiet', 'draft'].map(comment),
		publication: {
			repo: 'o/n',
			number: 1,
			reviews: [],
			comments: { 'c-asked': pub('asked'), 'c-scope': pub('scope'), 'c-quiet': pub('quiet') },
		},
		authorAsks: { 'T-asked': ask('asked', true), 'T-scope': ask('scope', false) },
	})
	const s = summarizeOutcomes([repo([rev], { rev1: runs })], ALL, NOW)
	assert.equal(s.total.posted, 3, 'the draft was never posted')
	assert.equal(s.total.authorAsked, 1, 'a question about scope does not count')
})

test('outcomes: a problem the model picked for second looks found counts under that model, not the reviewer', () => {
	const checker = { model: 'gemini-pro', connectionId: 'c9', connectionLabel: 'Google' }
	const found = finding('f1', { bySkeptic: true, fromNearMiss: { rule: 'bug', note: 'fine', memberId: null } })
	// Its own double-check went to the reviewer ("gpt"), another maker's model next to the one that raised it.
	found.verification = { verdict: 'holds', reason: '', level: null, checked: [], model: 'gpt' }
	const runs = [run('run1', [found, finding('f2')], { checker } as Partial<AiRun>)]
	const rev = review('rev1', { comments: [comment('f1')] })
	const s = summarizeOutcomes([repo([rev], { rev1: runs })], ALL, NOW)
	assert.deepEqual(s.models.map((m) => [m.label, m.detail, m.counts.raised, m.counts.accepted]).sort(), [
		['gemini-pro', 'Google', 1, 1],
		['gpt', 'OpenAI', 1, 0],
	])
	assert.ok(s.allModels.some((m) => m.label === 'gemini-pro' && m.detail === 'Google'))
	assert.deepEqual(
		s.judge.map((j) => [j.model, j.by]),
		[['gpt', 'other-maker']],
	)
})

test('outcomes: clean runs on merged pull requests, one per pull request, by the setup that ran (issue #446)', () => {
	const pr = (title: string, clean: unknown) => ({ repo: 'owner/shop', title, mergedAt: `2026-10-2${title.length % 9}T00:00:00Z`, clean })
	const team = { id: 't1', name: 'Trio', members: [member('a', 'gpt', 'c1', 1), member('b', 'claude', 'c2', 1)] }
	const s: RepoState = {
		...repo([review('rev1'), review('rev2')], { rev1: [run('solo', [])], rev2: [run('team', [], { reviewId: 'rev2', team })] }),
		merged: {
			1: pr('held up', { reviewId: 'rev1', runId: 'solo', last: true, looked: true, miss: null }),
			2: pr('nobody looked', { reviewId: 'rev1', runId: 'solo', last: true, looked: false, miss: null }),
			3: pr('caught', {
				reviewId: 'rev2',
				runId: 'team',
				last: false,
				looked: true,
				miss: { by: 'bot', what: 'a.ts:4', url: 'https://github.com/u' },
			}),
			4: pr('no clean run', null),
			5: pr('run is gone', { reviewId: 'rev1', runId: 'cleared', last: true, looked: true, miss: null }),
			6: null,
		},
	} as unknown as RepoState
	const { clean } = summarizeOutcomes([s], ALL, NOW)
	const none = { you: 0, person: 0, bot: 0, run: 0, revert: 0 }
	assert.deepEqual(clean.rows, [
		{ key: 'model:c1\u0000gpt', label: 'gpt', detail: 'OpenAI', prs: 2, looked: 1, heldUp: 1, missed: none },
		{ key: 'team:t1', label: 'Trio', detail: 'Team', prs: 1, looked: 1, heldUp: 0, missed: { ...none, bot: 1 } },
	])
	assert.deepEqual(clean.misses, [
		{ repo: 'owner/shop', number: 3, title: 'caught', setup: 'Trio', by: 'bot', what: 'a.ts:4', url: 'https://github.com/u' },
	])

	// The model filter keeps a team's run when that model was a member.
	const claude = summarizeOutcomes([s], { ...ALL, model: 'c2\u0000claude' }, NOW).clean
	assert.deepEqual(
		claude.rows.map((r) => r.label),
		['Trio'],
	)
	assert.equal(summarizeOutcomes([s], { ...ALL, promptVersion: 'v1' }, NOW).clean.rows.length, 0)
})

test('file records: only defects you accepted that were then fixed or reverted, on other changes, in the last 180 days', () => {
	const KEY = 'owner/shop'
	const at = (path: string) => ({ anchor: { ...anchor, fileKey: path, newPath: path } })
	const gone = (f: Finding) => ({ finding: f, state: 'fixed', why: '', decision: null, comment: null, at: null, check: null })
	// One pull request: a run that raised `findings`, all accepted unless in `open`, then one where `fixed` were gone.
	const change = (id: string, findings: Array<Finding>, fixed: Array<Finding>, more: Partial<AiRun> = {}, open: Array<string> = []) => ({
		review: review(id, { comments: findings.filter((f) => !open.includes(f.id)).map((f) => comment(f.id)) }),
		runs: [
			run(`${id}-1`, findings, { reviewId: id, ...more }),
			run(`${id}-2`, [], {
				reviewId: id,
				...more,
				history: { from: { runId: `${id}-1`, reviewId: id, headSha: 'h' }, baseMoved: false, rewritten: false, gone: fixed.map(gone) },
			} as Partial<AiRun>),
		],
	})
	const state = (changes: Array<ReturnType<typeof change>>, more: Partial<RepoState> = {}): RepoState => ({
		...repo(
			changes.map((c) => c.review),
			Object.fromEntries(changes.map((c) => [c.review.id, c.runs])),
		),
		...more,
	})
	const never = () => false
	const f = (id: string, path: string, more: Partial<Finding> = {}) => finding(id, { ...at(path), ...more })

	const fixed = f('fixed', 'a.ts')
	const again = f('again', 'a.ts', { repeatOf: 'fixed' })
	const design = f('design', 'design.ts', { category: 'convention' })
	const undecided = f('undecided', 'undecided.ts')
	const wrong = f('wrong', 'wrong.ts')
	const one = change(
		'one',
		[fixed, again, design, undecided, wrong, f('reverted', 'reverted.ts'), f('changed', 'changed.ts'), f('kept', 'kept.ts')],
		[fixed, again, design, undecided, wrong],
		{},
		['undecided', 'wrong'],
	)
	one.review.findingDecisions = { wrong: dismissed('wrong') }
	const auto = f('auto', 'auto.ts')
	const old = f('old', 'old.ts')
	const commit = { sha: 'c', subject: 's', at: '2026-10-10T00:00:00Z' }
	const shop = state(
		[one, change('auto', [auto], [auto], { auto: true }), change('old', [old], [old], { startedAt: '2026-04-01T10:00:00Z' })],
		{
			merged: {
				'7': {
					repo: 'owner/shop',
					title: '',
					mergeCommit: 'm',
					mergedAt: '2026-10-01T00:00:00Z',
					baseRef: 'main',
					until: '2026-10-22T00:00:00Z',
					done: false,
					findings: {
						reverted: { state: 'reverted', commit, reason: null },
						changed: { state: 'changed', commit, reason: null },
					},
				},
			},
		},
	)
	assert.deepEqual(
		[...fileRecords([shop], KEY, never, NOW)],
		[
			['a.ts', 1],
			['reverted.ts', 1],
		],
	)

	// Another clone of the same GitHub repository adds to it, whatever the case of its name; another repository doesn't.
	const two = f('two', 'a.ts')
	const clone = state([change('two', [two], [two])], { repoId: 'r2', githubRepo: 'Owner/Shop' })
	const other = state([change('two', [two], [two])], { repoId: 'r3', githubRepo: 'owner/other' })
	assert.equal(fileRecords([shop, clone, other], KEY, never, NOW).get('a.ts'), 2)

	// The change under review doesn't count towards its own files.
	assert.deepEqual([...fileRecords([shop, clone], KEY, (r) => r.id === 'one', NOW)], [['a.ts', 1]])
})
