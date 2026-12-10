import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FileSource } from '../src/main/ai/context.ts'
import { closingText } from '../src/main/ai/conclusion.ts'
import { circlingFacts, circlingFiles, decisionFacts, earlierFacts } from '../src/main/ai/decisions.ts'
import { createFakeProvider, emptyEvaluation } from '../src/main/ai/fake.ts'
import { startRun } from '../src/main/ai/runner.ts'
import { reviewUpdate } from '../src/main/validate.ts'
import { setDismissNote, setFindingDecision } from '../src/renderer/src/reviewOps.ts'
import { blockingSummary, findingRoots } from '../src/shared/findings.ts'
import type { AiRun, ChangedFile, Comparison, EarlierLimitations, Finding, PastDecision, Review } from '../src/shared/types.ts'

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)

function review(): Review {
	return {
		id: `${BASE}..${HEAD}`,
		repoId: '/repo',
		baseRef: 'main',
		baseTipSha: BASE,
		baseSha: BASE,
		headSha: HEAD,
		headRef: 'topic',
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		comments: [],
		drafts: [],
		viewed: [],
		findingDecisions: {},
	}
}

test('a dismissal keeps its reason and note; restoring drops them; the note can be added later; bad reasons are refused', () => {
	let r = setFindingDecision(review(), 'f1', 'dismissed', { reason: 'handled-elsewhere' })
	assert.equal(r.findingDecisions.f1.reason, 'handled-elsewhere')
	assert.equal(r.findingDecisions.f1.note, null)
	r = setDismissNote(r, 'f1', '  Escaped by the template engine  ')
	assert.equal(r.findingDecisions.f1.note, 'Escaped by the template engine')
	assert.equal(setDismissNote(r, 'f2', 'no decision, no note'), r)

	const known = new Map([['f1', 'f1']])
	const saved = reviewUpdate(r, review(), known)
	assert.deepEqual(
		{ reason: saved.findingDecisions.f1.reason, note: saved.findingDecisions.f1.note },
		{ reason: 'handled-elsewhere', note: 'Escaped by the template engine' },
	)
	const restored = setFindingDecision(r, 'f1', 'open')
	assert.equal(restored.findingDecisions.f1.reason, undefined)
	assert.throws(
		() =>
			reviewUpdate(
				{ ...r, findingDecisions: { f1: { status: 'dismissed', decidedAt: new Date().toISOString(), reason: 'meh' } } },
				review(),
				known,
			),
		/dismiss reason/,
	)
})

test('dismissing again or restoring keeps the earlier decisions, and they survive saving', () => {
	let r = setFindingDecision(review(), 'f1', 'dismissed', { reason: 'wrong' })
	r = setDismissNote(r, 'f1', 'checked by the caller')
	r = setFindingDecision(r, 'f1', 'open')
	r = setFindingDecision(r, 'f1', 'dismissed', { reason: 'intended' })
	const d = r.findingDecisions.f1
	assert.equal(d.reason, 'intended')
	assert.deepEqual(
		d.history?.map((h) => [h.status, h.reason, h.note]),
		[
			['dismissed', 'wrong', 'checked by the caller'],
			['open', undefined, undefined],
		],
	)
	assert.ok(
		d.history?.every((h) => !('history' in h)),
		'history is flat',
	)

	const saved = reviewUpdate(r, review(), new Map([['f1', 'f1']]))
	assert.deepEqual(saved.findingDecisions.f1.history, d.history)

	for (let i = 0; i < 30; i++) r = setFindingDecision(r, 'f1', i % 2 ? 'open' : 'dismissed')
	assert.equal(r.findingDecisions.f1.history?.length, 20)
})

function changed(path: string): ChangedFile {
	return { key: path, status: 'modified', oldPath: path, newPath: path, additions: 1, deletions: 1, binary: false, similarity: null }
}

const SOURCES: Array<FileSource> = ['src/view.ts', 'src/other.ts'].map(
	(p) =>
		({
			file: changed(p),
			patch: {
				kind: 'text',
				hunks: [
					{
						oldStart: 1,
						oldLines: 1,
						newStart: 1,
						newLines: 1,
						section: '',
						lines: [
							{ kind: 'del', oldNo: 1, newNo: null, text: 'render(name)' },
							{ kind: 'add', oldNo: null, newNo: 1, text: 'render(user.name)' },
						],
					},
				],
			},
			fullText: null,
		}) as FileSource,
)

const DECISIONS: Array<PastDecision> = [
	{
		path: 'src/view.ts',
		line: 12,
		title: 'Name printed without escaping',
		category: 'security',
		reason: 'handled-elsewhere',
		note: 'The template engine escapes every value.',
		decidedAt: '2026-10-01T10:00:00.000Z',
	},
	{
		path: 'src/gone.ts',
		line: 3,
		title: 'Not in this change',
		category: 'bug',
		reason: 'wrong',
		note: null,
		decidedAt: '2026-10-01T09:00:00.000Z',
	},
]

test('a dismissal with only the reviewer’s own words reaches the next run as the reason', () => {
	const [own] = decisionFacts([{ ...DECISIONS[0], reason: null, note: 'Callers check this first.' }], SOURCES)
	assert.equal(
		own.text,
		'- "Name printed without escaping" near line 12 (in the version reviewed then), security: dismissed. Reviewer\'s note: "Callers check this first."',
	)
	const [bare] = decisionFacts([{ ...DECISIONS[0], reason: null, note: null }], SOURCES)
	assert.match(bare.text, /dismissed as not useful \(no reason given\)$/)
})

test('earlier dismissals reach the next run with the file they are about, in the reviewer’s words', async () => {
	const facts = decisionFacts(DECISIONS, SOURCES)
	assert.deepEqual(facts, [
		{
			kind: 'decisions',
			title: 'Findings the reviewer dismissed earlier on src/view.ts',
			text: '- "Name printed without escaping" near line 12 (in the version reviewed then), security: dismissed as handled elsewhere. Reviewer\'s note: "The template engine escapes every value."',
			fileKeys: ['src/view.ts'],
		},
	])

	const inputs: Array<string> = []
	const comparison: Comparison = {
		id: `${BASE}..${HEAD}`,
		repoId: '/repo',
		baseRef: 'main',
		baseTipSha: BASE,
		baseSha: BASE,
		headSha: HEAD,
		headRef: 'topic',
		target: null,
		pr: null,
		files: SOURCES.map((s) => s.file),
	}
	const run = await startRun(
		{
			reviewId: comparison.id,
			comparison,
			scope: { kind: 'all' },
			loadSources: async () => SOURCES,
			previousFindings: [],
			decisions: DECISIONS,
		},
		{
			provider: createFakeProvider({
				script: (req) => {
					inputs.push(req.input)
					return { findings: [], evaluation: emptyEvaluation(), unexplained_files: [], limitations: [] }
				},
			}),
			limits: { contextLines: 3, maxBatchChars: 100_000, maxRunChars: 1_000_000 },
			concurrency: 1,
			maxAttempts: 1,
			backoffMs: () => 0,
		},
		() => {},
	).done
	assert.equal(run.status, 'completed')
	assert.match(inputs[0], /## Findings the reviewer dismissed earlier on src\/view\.ts\n- "Name printed without escaping"/)
	assert.doesNotMatch(inputs[0], /Not in this change/, 'a file outside the change is not mentioned')
	assert.ok(
		run.coverage.facts!.some((f) => f.kind === 'decisions' && /1 finding you dismissed on earlier runs, on 1 changed file/.test(f.text)),
	)
})

const EARLIER: EarlierLimitations = {
	runId: 'r1',
	headSha: 'c'.repeat(40),
	items: [
		'Defects: whether view.ts escapes the name could not be read before the lookup limit.',
		'Defects: the code that reads this flag was not supplied.',
	],
}

test('what an earlier run could not settle reaches the next run, with the files it names, and the run records it', async () => {
	assert.deepEqual(earlierFacts(EARLIER, SOURCES), [
		{
			kind: 'earlier',
			title: 'Questions an earlier run could not settle (it reviewed commit ccccccc)',
			text: '- Defects: whether view.ts escapes the name could not be read before the lookup limit.',
			fileKeys: ['src/view.ts'],
		},
		{
			kind: 'earlier',
			title: 'Questions an earlier run could not settle (it reviewed commit ccccccc)',
			text: '- Defects: the code that reads this flag was not supplied.',
			fileKeys: null,
		},
	])
	assert.deepEqual(earlierFacts(null, SOURCES), [])

	const inputs: Array<string> = []
	const comparison: Comparison = {
		id: `${BASE}..${HEAD}`,
		repoId: '/repo',
		baseRef: 'main',
		baseTipSha: BASE,
		baseSha: BASE,
		headSha: HEAD,
		headRef: 'topic',
		target: null,
		pr: null,
		files: SOURCES.map((s) => s.file),
	}
	const run = await startRun(
		{
			reviewId: comparison.id,
			comparison,
			scope: { kind: 'all' },
			loadSources: async () => SOURCES,
			previousFindings: [],
			earlier: EARLIER,
		},
		{
			provider: createFakeProvider({
				script: (req) => {
					inputs.push(req.input)
					return { findings: [], evaluation: emptyEvaluation(), unexplained_files: [], limitations: [] }
				},
			}),
			limits: { contextLines: 3, maxBatchChars: 100_000, maxRunChars: 1_000_000 },
			concurrency: 1,
			maxAttempts: 1,
			backoffMs: () => 0,
		},
		() => {},
	).done
	assert.equal(run.status, 'completed')
	assert.match(
		inputs[0],
		/## Questions an earlier run could not settle \(it reviewed commit ccccccc\)\n- Defects: whether view\.ts escapes/,
	)
	assert.match(inputs[0], /the code that reads this flag/)
	assert.deepEqual(run.earlier, EARLIER, 'kept on the run, so a retry rebuilds the same requests')
	assert.ok(
		run.coverage.facts!.some((f) => f.kind === 'earlier' && /2 questions the run on ccccccc could not settle were given/.test(f.text)),
	)
})

test('the publish summary counts each blocking finding once: added, undecided (with the double-check), dismissed', () => {
	const mk = (id: string, over: Partial<Finding> = {}): Finding =>
		({
			id,
			runId: 'r',
			excerptId: 'E1',
			anchor: {
				repoId: '/repo',
				baseSha: BASE,
				headSha: HEAD,
				fileKey: 'a.ts',
				oldPath: 'a.ts',
				newPath: 'a.ts',
				side: 'new',
				startLine: 1,
				endLine: 1,
				excerpt: '',
			},
			severity: 'blocking',
			title: id,
			evidence: 'x',
			repeatOf: null,
			...over,
		}) as Finding
	const verified = (verdict: 'holds' | 'wrong') => ({ verification: { verdict, reason: '', level: null, checked: [], model: 'm' } })
	const first = { id: 'r1', findings: [mk('a'), mk('b'), mk('c')] } as AiRun
	const second = {
		id: 'r2',
		findings: [
			mk('a2', { repeatOf: 'a', ...verified('holds') }), // the same as a, newer: its double-check counts
			mk('d', verified('wrong')),
			mk('e', { severity: 'should_fix' }),
			mk('f', { mergedInto: 'd' }),
			mk('g', { heldBack: 'over the limit' }),
		],
	} as AiRun
	const runs = [first, second]
	const roots = findingRoots(runs)
	let r = setFindingDecision(review(), 'b', 'dismissed', { reason: 'wrong' })
	r = { ...r, comments: [{ id: 'k', findingId: 'c' } as Review['comments'][number]] }
	assert.deepEqual(blockingSummary(r, runs, roots), { added: 1, open: 2, openHolds: 1, openWrong: 1, dismissed: 1 })
})

test('the next run is told what the newest finished run of the same pull request left unsettled, not other runs', async () => {
	const { mkdtempSync } = await import('node:fs')
	const { tmpdir } = await import('node:os')
	const { join } = await import('node:path')
	const { ReviewStore } = await import('../src/main/store.ts')
	const { ReviewService } = await import('../src/main/service.ts')
	const store = ReviewStore.in(mkdtempSync(join(tmpdir(), 'review-earlier-')))
	await store.load()
	const pr = { kind: 'pr' as const, repo: 'o/r', number: 7 }
	const snap = (head: string, target: Review['target']): Review => ({ ...review(), id: `${BASE}..${head}`, headSha: head, target })
	const old = snap('1'.repeat(40), pr)
	const now = snap('2'.repeat(40), pr)
	const other = snap('3'.repeat(40), { ...pr, number: 8 })
	const run = (id: string, head: string, finishedAt: string | null, limitations: Array<string>, extra: Partial<AiRun> = {}) =>
		({ id, headSha: head, status: 'completed', fixture: false, finishedAt, limitations, findings: [], ...extra }) as unknown as AiRun
	await store.update((d) => {
		d.repos['/repo'] = {
			repoId: '/repo',
			root: '/repo',
			selectedBase: null,
			activeReviewId: null,
			reviews: { [old.id]: old, [now.id]: now, [other.id]: other },
			aiRuns: {
				[old.id]: [
					run('a', old.headSha, '2026-10-15T08:00:00.000Z', ['first look']),
					run('b', old.headSha, '2026-10-15T08:05:00.000Z', ['newer look']),
				],
				[now.id]: [
					run('c', now.headSha, '2026-10-15T08:09:00.000Z', ['a fixture'], { fixture: true }),
					run('d', now.headSha, null, ['still running'], { status: 'running' }),
				],
				[other.id]: [run('e', other.headSha, '2026-10-15T09:00:00.000Z', ['another pull request'])],
			},
		}
	})
	const svc = new ReviewService(store, null)
	const earlier = (c: Review) => svc['earlierLimitations']('/repo', { ...c, pr: null, files: [] } as unknown as Comparison)
	assert.deepEqual(earlier(now), { runId: 'b', headSha: old.headSha, items: ['newer look'] })
	await store.update((d) => {
		d.repos['/repo'].aiRuns[now.id].push(run('f', now.headSha, '2026-10-15T08:10:00.000Z', []))
	})
	assert.equal(earlier(now), null, 'the newest run settled everything, so older notes are stale')
})

test('a file where three earlier rounds each found new problems in code the base lacks is told to the next run', async () => {
	const finding = (id: string, title: string, evidence: string, over: Partial<Finding> = {}): Finding =>
		({
			id,
			runId: 'r',
			excerptId: 'E1',
			anchor: { side: 'new', newPath: 'src/orders.ts', oldPath: 'src/orders.ts', fileKey: 'k', startLine: 1, endLine: 1 },
			severity: 'should_fix',
			title,
			evidence,
			repeatOf: null,
			...over,
		}) as Finding
	const round = (sha: string, at: string, findings: Array<Finding>, over: Partial<AiRun> = {}): AiRun =>
		({ id: sha, headSha: sha.repeat(40), status: 'completed', fixture: false, finishedAt: at, findings, ...over }) as AiRun
	const base = 'export function load(file) {\n\treturn read(file)\n}'
	const runs = [
		round('3', '2026-01-03', [finding('c', 'Stale reservation is never released', 'releaseReservation(file)')]),
		round('1', '2026-01-01', [finding('a', 'Reservation hides a re-upload', 'reserve(file)')]),
		round('2', '2026-01-02', [
			finding('b', 'Recovered reservation skips newer files', 'recover(file)'),
			// Same problem as round 1, still open: not a new problem this round.
			finding('b2', 'Reservation hides a re-upload', 'reserve(file)', { previous: {} as Finding['previous'] }),
		]),
		// Old code the base already has does not count, nor does a fixture run.
		round('4', '2026-01-04', [finding('d', 'Read can throw', '\treturn read(file)')]),
		round('5', '2026-01-05', [finding('e', 'Fixture', 'reserve2(file)')], { fixture: true }),
	]
	const [file] = await circlingFiles(runs, 'f'.repeat(40), async () => base)
	assert.deepEqual(
		file.rounds.map((r) => r.titles),
		[['Reservation hides a re-upload'], ['Recovered reservation skips newer files'], ['Stale reservation is never released']],
	)
	// Two rounds are normal back-and-forth; the current head's own runs are not an earlier round.
	assert.deepEqual(await circlingFiles(runs.slice(0, 2), 'f'.repeat(40), async () => base), [])
	assert.deepEqual(await circlingFiles(runs, '3'.repeat(40), async () => base), [])
	// A file the base does not have counts whatever its evidence.
	assert.equal((await circlingFiles(runs, 'f'.repeat(40), async () => null))[0].rounds.length, 4)

	const source = { file: { key: 'k', newPath: 'src/orders.ts', oldPath: 'src/orders.ts' } } as FileSource
	const [fact] = circlingFacts([file], [source])
	assert.deepEqual(fact.fileKeys, ['k'])
	assert.match(fact.text, /Round on commit 1111111: "Reservation hides a re-upload"/)
	assert.deepEqual(circlingFacts([file], []), [])

	const text = closingText({
		run: { ...runs[0], circling: [file], limitations: [] },
		decisions: {},
		explanation: null,
		history: [],
		question: null,
	} as never)
	assert.match(text, /# Code that kept drawing new findings in earlier rounds[^\n]*\n- src\/orders.ts, round on 1111111/)
})
