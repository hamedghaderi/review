import { randomUUID } from 'node:crypto'
import {
	REVIEW_RULES,
	type AiRun,
	type AiScope,
	type AiUsage,
	type CarriedRun,
	type RecheckedFile,
	type Comparison,
	type BotThreadCheck,
	type Discussion,
	type DebateTurn,
	type DiscussionThread,
	type SuggestedReply,
	type FileCoverage,
	type Finding,
	type FindingLevel,
	type ReviewRule,
	type RuleEvaluation,
	type RunMember,
	type SuppliedExcerpt,
	type FindingVerification,
	type NearMissCheck,
	type PastDecision,
	type ReviewerNote,
	type CirclingFile,
	type EarlierLimitations,
	type ReviewContext,
	type RunBeat,
	type RunBeatBody,
	type RunStage,
	type Takeover,
} from '../../shared/types.ts'
import { createJourney, findingBeat, lookupBeat, verdictTone } from './journey.ts'
import { createNotebook, settleSuspicions, SUSPICION_INSTRUCTIONS, SUSPICION_TOOL, type Notebook } from './suspicions.ts'
import {
	buildHelperRequest,
	HELPER_INSTRUCTIONS,
	HELPER_TIMEOUT_MS,
	HELPER_TOOL,
	MAX_HELPER_QUESTIONS,
	MAX_QUESTION_CHECKS,
	parseHelperAnswer,
	questionCheck,
	type HelperAnswer,
} from './helper.ts'
import { addCost } from '../../shared/cost.ts'
import type { PersonaId } from '../../shared/personas.ts'
import type { LinkedIssue } from '../github.ts'
import type { RequestImage } from './provider.ts'
import type { ContextBatch, ContextExcerpt, ContextFact, ContextLimits, ContextPackage, FileSource } from './context.ts'
import { capacityChars, CHARS_PER_TOKEN, fitToModel, packContext, prepareChange, settleFiles } from './context.ts'
import { originalLineUrl } from '../takeover.ts'
import {
	holdRepeats,
	findingKey,
	InvalidOutputError,
	isDuplicate,
	reachLowered,
	sameQuote,
	validateBatchOutput,
	withKnownMentions,
	type ValidatedBatch,
} from './findings.ts'
import { buildBackground, type Background } from './background.ts'
import { buildInput, DEFAULT_LEVELS, instructionsFor, withExternalTools, PROMPT_VERSION, TAKEOVER_INSTRUCTIONS } from './prompt.ts'
import { modelMaker } from './catalog.ts'
import type { RelatedResult } from './related.ts'
import { classifyRisk } from './risk.ts'
import { routeFiles, unroutedReason } from './routing.ts'
import { buildEvidence, supportFor, uncoveredCi, type EvidenceIndex } from './evidence.ts'
import { buildBotClaimRequest, buildVerifyRequest, MAX_BOT_CHECKS, MAX_VERIFIED, parseVerification } from './verify.ts'
import { withoutBotMentions } from './reply.ts'
import { CONVERSATION_THREAD, conversationThread } from '../../shared/conversation.ts'
import { buildDebateRequest, MAX_DEBATES, MAX_ROUNDS, parseDebate, roundOutcome } from './debate.ts'
import { buildRepeatRequest, LABEL, MAX_REPEAT_CHECKS, parseRepeat, repeatCandidates, threadLines } from './repeats.ts'
import { replyCandidates } from '../threadReplies.ts'
import { buildNearMissRequest, parseNearMissCheck, pickNearMisses, type NearMissCandidate } from './nearMiss.ts'
import { buildMergeRequest, readGroups } from './merge.ts'
import { buildSameRequest, readSame, type SamePair } from './sameCause.ts'
import { circlingFacts, decisionFacts, earlierFacts } from './decisions.ts'
import { noteFacts, notesSummary } from './notes.ts'
import { recheckFacts } from './incremental.ts'
import { findingTexts, Seen, seenInBatch, unreadRefs, verificationTexts, withUnread } from './citations.ts'
import { NARRATED_JSON_SCHEMA, SCHEMA_NAME } from './schema.ts'
import { historyPairs, sameKey, traceFindings, type Baseline } from './history.ts'
import { importFacts, importSummary } from './imports.ts'
import { reachTestedCode } from './loosenedTests.ts'
import type { FactsResult } from './facts.ts'
import {
	addLookups,
	emptyLookups,
	lookupRoom,
	LOOKUP_RESERVE,
	mcpServers,
	TOOL_DEFINITIONS,
	type ExternalTools,
	type LookupBudget,
	type ReviewTools,
} from './lookup.ts'
import { outputBudget, ProviderError, redactSecrets, type ReviewProvider } from './provider.ts'

export interface RunnerOptions {
	provider: ReviewProvider
	limits: ContextLimits
	provenance?: { connectionId: string; connectionLabel: string; endpoint: string } // stored with the run; no secrets
	concurrency: number
	maxAttempts: number // per batch, including the first try
	backoffMs: (attempt: number, error: ProviderError) => number
	/** A review team: each member checks only its rules, all members run in parallel, results merge into one run. */
	team?: { id: string; name: string; members: Array<TeamRunMember> }
	persona?: PersonaId | null // single-model runs: the lens to review with; members carry their own
	levels?: Array<FindingLevel> // the severity levels the reviewer may use (settings)
	style?: string | null // your review style note, when it is on: how finding bodies are worded (issue #135)
	/**
	 * The most this run (or retry) may cost, in US dollars, and what it says when it gets there. Once reached, requests in
	 * flight finish, no new ones are sent, and the files not reached are skipped with `reason`.
	 */
	budget?: { usd: number; reason: string } | null
	/** How long linked issues, the conversation and a takeover's original may take to read (default BACKGROUND_TIMEOUT_MS). */
	backgroundTimeoutMs?: number
	/** The helper model (issue #408): reads the repository for the reviewers and does the simple steps. Needs lookups. */
	helper?: { provider: ReviewProvider; connectionId: string; timeoutMs?: number }
	/** The model picked for every second look (the Skeptic); absent: another member checks, or the reviewer itself. */
	checker?: { provider: ReviewProvider; connectionId: string; connectionLabel: string }
}

/**
 * Reading a pull request's background can fetch the commits of the one it takes over, which on a large repository
 * takes a while; past this the run goes on with the description alone rather than wait.
 */
export const BACKGROUND_TIMEOUT_MS = 120_000

/**
 * `p`, or a rejection with the signal's reason once `signal` aborts, whichever comes first. For loaders that can't
 * always stop what they started (a Git process that ignores the signal, a read that takes none): the caller moves on
 * and whatever they still do is dropped.
 */
export function settlesBy<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		p.catch(() => {})
		return Promise.reject(signal.reason)
	}
	return new Promise((resolve, reject) => {
		const stop = (): void => reject(signal.reason)
		signal.addEventListener('abort', stop, { once: true })
		p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
	})
}

export interface TeamRunMember {
	id: string
	role: string
	provider: ReviewProvider
	rules: Array<ReviewRule>
	persona?: PersonaId | null
	provenance: { connectionId: string; connectionLabel: string; endpoint: string }
	noWait?: boolean // the run finishes without it; its findings join when it is done (never on automatic runs)
}

/** Tokens one image is reserved, scaled to at most 1568px on its longest side (Anthropic counts up to ~3,300; OpenAI less). */
const IMAGE_TOKENS = 2500

interface Worker {
	id: string | null
	role: string | null
	provider: ReviewProvider
	rules: Array<ReviewRule>
	instructions: string
	member: RunMember | null
	stopped: boolean
	imagesRejected?: boolean // the model refused a request with images; its later requests go without them
	pkg?: ContextPackage // this reviewer's own requests, once built
	retryBatches?: Array<number> // a retry's requests to send: the ones that missed exactly this worker's rules
	late?: boolean // the run does not wait for it (see TeamRunMember.noWait)
}

export interface RunInput {
	reviewId: string
	comparison: Comparison
	scope: AiScope
	loadSources: () => Promise<Array<FileSource>>
	/** Set when other runs hold every slot: resolves once this run may start, rejects when it is cancelled first. */
	queue?: (signal: AbortSignal) => Promise<void>
	/** Definitions and uses of the change's names elsewhere in the repository (skipped when the limits turn it off). */
	loadRelated?: (sources: Array<FileSource>, signal: AbortSignal) => Promise<RelatedResult>
	/**
	 * Pull request runs: the commits on the base branch since it branched off that touch its files, or `used` (files of
	 * code the change uses, from the related code), as a fact for rule "drift" (issue #165). Null when there are none.
	 */
	loadDrift?: (used: Array<string>, signal: AbortSignal) => Promise<ContextFact | null>
	/** Linked issues and the conversation so far, for pull requests; the description is always included without it. */
	loadBackground?: (signal: AbortSignal) => Promise<{
		issues: Array<LinkedIssue>
		discussion: Discussion | null
		takeover?: Takeover | null
		takeoverFact?: ContextFact | null // what the original changed, for finding behaviour this one drops
		takeoverFiles?: Array<string>
		notes: Array<string>
	}>
	/** Notes and text files you gave the reviewer for this review. */
	context?: ReviewContext | null
	/** The images of that context, sent with every request to models that accept them. */
	images?: Array<RequestImage>
	/** Dependency range checks and CI results, computed or read by the app. */
	loadFacts?: (sources: Array<FileSource>, signal: AbortSignal) => Promise<FactsResult>
	/** Read-only lookups in the reviewed commits, offered to the reviewer when the limits allow; one set per request. `external`: false leaves out the MCP tools. */
	tools?: (budget: LookupBudget, external: boolean) => ReviewTools
	/** MCP tools offered with the lookups (already part of `tools`); described in the instructions and the run's record. */
	external?: ExternalTools | null
	/** An automatic review: nobody reads the findings before they are posted, so it never waits for a late member. */
	automatic?: boolean
	previousFindings: Array<Finding> // from earlier runs of the same review, used to mark repeats
	/** Findings the reviewer dismissed on earlier runs of the same pull request or branch, told to this run. */
	decisions?: Array<PastDecision>
	/** Per path, the findings on this repository's other changes that held up (issue #467); raises those files' risk. */
	fileRecords?: ReadonlyMap<string, number>
	/** Your reviewer notes for this repository that are on (issue #278), sent with the files they cover. */
	notes?: Array<ReviewerNote>
	/** What the newest finished run of the same pull request or branch could not settle; a retry passes its run's own. */
	earlier?: EarlierLimitations | null
	/** Files earlier runs of the same pull request or branch kept finding new problems in (issue #367); a retry passes its run's own. */
	circling?: Array<CirclingFile>
	/**
	 * Re-asks rules of a finished run, on the requests that did not cover them, and merges the answers into that run.
	 * `providers` holds each owning reviewer's provider, by member id (null for a single-model run); `options.team` is ignored.
	 */
	retry?: { run: AiRun; rules: Array<ReviewRule>; providers: ReadonlyMap<string | null, ReviewProvider> }
	/** An incremental run: the files not sent because an earlier run reviewed the same diff, and that run's findings on them. */
	carried?: { from: CarriedRun; files: Array<FileCoverage>; findings: Array<Finding>; recheck?: Array<RecheckedFile> } | null
	/** The newest finished run on an earlier snapshot, to tell which findings are new, still present or gone once this run finishes. */
	history?: Baseline | null
	/** A review of one commit of that review; recorded on the run. */
	commitOf?: AiRun['commitOf']
}

export interface RunHandle {
	run: AiRun
	/** Cancels a running run; once it has finished, stops a member it did not wait for, saying why (default: cancelled). */
	cancel: (why?: string) => void
	done: Promise<AiRun> // the run as finished: every member it waits for is done
	settled: Promise<AiRun> // and every member it did not wait for too (the same as `done` when there are none)
}

/**
 * 2 s, 4 s, 8 s… up to 30 s, or what the server asked for. Jittered so parallel reviewers that failed together
 * (a busy gateway shared with other tools) do not all come back at the same moment.
 */
export function defaultBackoff(attempt: number, error: ProviderError): number {
	if (error.retryAfterMs !== null) return Math.min(30_000, error.retryAfterMs)
	return Math.min(30_000, 2000 * 2 ** attempt) * (0.5 + Math.random() / 2)
}

/**
 * Runs one AI review. `onUpdate` receives a fresh snapshot after every change; after cancellation no further
 * results are merged, and responses that arrive late are dropped. `onBeat` receives each step of the run's journey as
 * it happens (lookups arrive between snapshots); the snapshots carry them all too.
 */
export function startRun(
	input: RunInput,
	options: RunnerOptions,
	onUpdate: (run: AiRun) => void,
	onBeat: (runId: string, beat: RunBeat) => void = () => {},
): RunHandle {
	const { provider } = options
	const retry = input.retry ?? null
	const levels = retry ? levelsOf(retry.run) : (options.levels ?? DEFAULT_LEVELS)
	// A retry repeats the original run's requests, so it offers lookups only if that run did.
	const lookups = !!input.tools && (retry ? retry.run.limitsUsed?.lookups === true : options.limits.lookups !== false)
	// A retry double-checks the new blocking findings it brings if the original run double-checked its own.
	const verify = retry ? retry.run.limitsUsed?.verify === true : options.limits.verify !== false
	const grouping = options.limits.groupDuplicates === true
	// Reviewers say what they suspect as they go and close each one (issue #299); it rides on the lookups, as a tool.
	const narrate = lookups && (retry ? retry.run.limitsUsed?.narrate === true : options.limits.narrate !== false)
	let notebooks = 0
	// Files an earlier run reviewed with the same diff: listed to the reviewer as such, never sent.
	const carriedKeys = new Set(
		(retry ? retry.run.coverage.files : (input.carried?.files ?? [])).filter((f) => f.state === 'carried').map((f) => f.fileKey),
	)
	const controller = new AbortController()
	const now = (): string => new Date().toISOString()
	const run: AiRun = retry
		? reopen(retry.run, retry.rules)
		: {
				id: randomUUID(),
				reviewId: input.reviewId,
				repoId: input.comparison.repoId,
				baseSha: input.comparison.baseSha,
				headSha: input.comparison.headSha,
				provider: provider.id,
				providerLabel: provider.label,
				model: provider.model,
				fixture: provider.fixture,
				connectionId: options.provenance?.connectionId ?? null,
				connectionLabel: options.provenance?.connectionLabel ?? null,
				protocol: provider.protocol,
				endpoint: options.provenance?.endpoint ?? null,
				limitsUsed: null,
				notices: [],
				promptVersion: PROMPT_VERSION,
				...(input.commitOf ? { commitOf: input.commitOf } : {}),
				scope: input.scope,
				status: 'running',
				startedAt: now(),
				finishedAt: null,
				coverage: { files: [], skippedRanges: [], supplied: [], batchesTotal: 0, batchesDone: 0, batchesFailed: 0, inputChars: 0 },
				findings: [],
				rejected: [],
				limitations: [],
				errors: [],
				usage: null,
				evaluation: REVIEW_RULES.map((rule) => ({ rule, requests: 0, answered: [], nearMisses: [], why: [], checkedBy: null })),
				unexplained: [],
				team: null,
				...(options.persona && !options.team ? { persona: options.persona } : {}),
				levels,
				earlier: input.earlier ?? null,
				...(input.circling?.length ? { circling: input.circling } : {}),
				...(input.carried ? { carriedFrom: input.carried.from } : {}),
				...(input.carried?.recheck?.length ? { rechecked: input.carried.recheck } : {}),
			}
	const description = input.comparison.pr?.body?.trim() || null
	const images = input.images ?? []
	// Images count against the context window as tokens, not characters; reserve their likely size as characters.
	const imageChars = images.length * IMAGE_TOKENS * CHARS_PER_TOKEN
	const pr = input.comparison.pr ? { login: input.comparison.pr.author ?? null, association: input.comparison.pr.authorAssociation } : null
	const automatic = input.automatic === true
	let background = buildBackground({ description, context: input.context ?? null, issues: [], discussion: null, pr })
	let discussion: Discussion | null = null // the PR's threads, once read, for checking the ones bots started
	let takeoverFact: ContextFact | null = null // what the pull request this one takes over changed (issue #168)
	let takeoverFiles = new Set<string>()
	let noteLabels = new Map<string, ReviewerNote>() // the reviewer notes sent, by the label the requests use
	const workers: Array<Worker> = retry
		? retryWorkers(run, retry.rules, retry.providers, lookups, options.style ?? null)
		: options.team
			? options.team.members.map((m) => ({
					id: m.id,
					role: m.role,
					provider: m.provider,
					rules: REVIEW_RULES.filter((r) => m.rules.includes(r)),
					instructions: instructionsFor(m.rules, m.role, levels, lookups, m.persona ?? null, options.style ?? null),
					stopped: false,
					late: m.noWait === true,
					member: {
						id: m.id,
						role: m.role,
						connectionId: m.provenance.connectionId,
						connectionLabel: m.provenance.connectionLabel,
						provider: m.provider.id,
						model: m.provider.model,
						rules: REVIEW_RULES.filter((r) => m.rules.includes(r)),
						...(m.persona ? { persona: m.persona } : {}),
						...(m.noWait ? { late: true } : {}),
						status: 'running',
						requestsDone: 0,
						requestsFailed: 0,
						requestsTotal: 0,
						usage: null,
						error: null,
					},
				}))
			: [
					{
						id: null,
						role: null,
						provider,
						rules: [...REVIEW_RULES],
						instructions: instructionsFor(null, null, levels, lookups, options.persona ?? null, options.style ?? null),
						member: null,
						stopped: false,
					},
				]
	// Not waiting for a member needs another to wait for, and nobody to read it: an automatic review posts what it has.
	if (automatic || workers.every((w) => w.late))
		for (const w of workers)
			if (w.late) {
				w.late = false
				if (w.member) delete w.member.late
			}
	if (options.team && !retry) {
		run.team = { id: options.team.id, name: options.team.name, members: workers.map((w) => w.member!) }
		run.providerLabel = options.team.name
		run.model = workers.length === 1 ? workers[0].provider.model : `${workers.length} reviewers`
		run.fixture = workers.every((w) => w.provider.fixture)
		// One entry per rule and member that checks it: a rule several members check ("bug" when everyone checks bugs) is
		// answered, counted and retried for each of them. A rule no reviewer owns (a bugs-only run) was not asked, so it
		// is left out rather than shown as missing and retried.
		run.evaluation = REVIEW_RULES.flatMap((rule) =>
			workers
				.filter((w) => w.rules.includes(rule))
				.map((w) => ({ rule, requests: 0, answered: [], nearMisses: [], why: [], checkedBy: w.id })),
		)
	}
	// Settled once the background is read: text from outsiders turns the MCP tools off.
	let external = lookups && input.external?.definitions.length ? input.external : null
	let toolChars = 0
	const offerExternal = (): void => {
		if (external && background.outside.length) {
			external = null
			notice(
				`MCP tools were not offered: this run includes text from people without write access to the repository (${background.outside.join(', ')}), which could tell the reviewer to call them.`,
			)
		}
		if (external) for (const w of workers) w.instructions = withExternalTools(w.instructions, external.servers)
		toolChars = lookups
			? JSON.stringify(TOOL_DEFINITIONS).length +
				(external ? JSON.stringify(external.definitions).length : 0) +
				(narrate ? JSON.stringify(SUSPICION_TOOL).length : 0) +
				(helper ? JSON.stringify(HELPER_TOOL).length : 0)
			: 0
		if (narrate) for (const w of workers) w.instructions += SUSPICION_INSTRUCTIONS
	}
	let settled = false
	// Once the run has finished without the members it does not wait for: they still review, and their answers still count.
	let lateOpen = false
	// Who answers the open threads, which ones, and what it said there, by thread id (issue #403): see pickAnswerer.
	let answerer: Worker | null = null
	let toAnswer: Array<DiscussionThread> = []
	type Answer = ValidatedBatch['replies'][number] & { model: string; connectionId: string | null; memberId: string | null }
	const answers = new Map<string, Answer>()
	const lateErrors = new Set<string>() // their failed requests, which never make the run partial
	const open = (): boolean => run.status === 'running' || lateOpen
	let settle: (r: AiRun) => void = () => {}
	const settledLate = new Promise<AiRun>((resolve) => (settle = resolve))
	// A retry is measured from what the run had already cost.
	const costBefore = run.cost?.usd ?? 0
	let overBudget: string | null = null
	let evidence: EvidenceIndex | null = null // CI messages and test imports that findings are checked against
	const journey = createJourney((run.journey ??= []), (beat) => onBeat(run.id, beat))
	const stage = (s: RunStage, text: string): void => journey.add(null, { kind: 'stage', stage: s, text })
	/**
	 * One request's lookups, each told to the journey once it is answered. With a notebook, a review request also gets
	 * note_suspicion, which the app answers itself: it reads nothing and is not counted against the lookups.
	 */
	const lookupTools = (memberId: string | null, budget: LookupBudget, mcp: boolean, notebook: Notebook | null = null): ReviewTools => {
		const tools = input.tools!(budget, mcp)
		const label = (name: string): string | null => (external?.has(name) ? external.label(name) : null)
		let asked = 0 // helper questions this request made; they never count against its own lookups
		return {
			...tools,
			definitions: [...tools.definitions, ...(notebook ? [SUSPICION_TOOL] : []), ...(helper ? [HELPER_TOOL] : [])],
			// Its own lookups used up, a request can still ask the helper: that is when it is needed most (issue #408).
			exhausted: () => tools.exhausted() && !(helper && asked < MAX_HELPER_QUESTIONS),
			async call(name, args, signal) {
				if (helper && name !== HELPER_TOOL.name && tools.exhausted())
					return {
						text: 'Your own lookups for this request are used up. Ask the helper (ask_helper) for anything else you need to read.',
						error: true,
					}
				if (helper && name === HELPER_TOOL.name) {
					const q = args && typeof args === 'object' && typeof (args as { question?: unknown }).question === 'string'
					const question = q ? (args as { question: string }).question.trim().slice(0, 1000) : ''
					if (!question) return { text: '"question" must say what to find.', error: true }
					if (asked >= MAX_HELPER_QUESTIONS)
						return { text: 'The helper questions for this request are used up. Answer with what you have read.', error: true }
					asked++
					const a = await askHelper(question)
					if (!a)
						return {
							text: 'The helper could not answer. Look it up yourself, or say under limitations what you could not read.',
							error: true,
						}
					// The lines it read were read for this request: citing them is not citing unread code.
					tools.log.seen.push(...a.seen)
					return { text: a.found ? a.answer : `Not found. ${a.answer}`, error: false }
				}
				if (notebook && name === SUSPICION_TOOL.name) {
					const { result, noted } = notebook.note(args)
					if (noted && !signal.aborted)
						journey.add(memberId, { kind: 'suspicion', id: noted.key, text: noted.text, path: noted.path, line: noted.line })
					return result
				}
				const result = await tools.call(name, args, signal)
				const beat = signal.aborted ? null : lookupBeat(name, args, result.error, label)
				if (beat) journey.add(memberId, beat)
				return result
			},
		}
	}
	/**
	 * The helper model (issue #408), when set and lookups are on: a worker of its own, outside the team, so its usage
	 * counts toward the run's cost and budget but no member's. Each question is one short session with a budget of its
	 * own; the same question in one run is answered once.
	 */
	const helper: Worker | null =
		options.helper && lookups && input.tools
			? { id: null, role: 'Helper', provider: options.helper.provider, rules: [], instructions: '', member: null, stopped: false }
			: null
	/**
	 * The model picked for second looks, when one is: a worker of its own, outside the team like the helper, so its usage
	 * counts toward the run's cost and budget but no member's.
	 */
	const skeptic: Worker | null = options.checker
		? { id: null, role: 'Skeptic', provider: options.checker.provider, rules: [], instructions: '', member: null, stopped: false }
		: null
	if (options.checker) {
		const { provider, connectionId, connectionLabel } = options.checker
		run.checker = { model: provider.model, connectionId, connectionLabel }
	}
	const helperAnswers = new Map<string, Promise<HelperAnswer | null>>()
	function askHelper(question: string): Promise<HelperAnswer | null> {
		if (!helper || overBudget || controller.signal.aborted) return Promise.resolve(null)
		const key = question.toLowerCase().replace(/\s+/g, ' ').trim()
		let answer = helperAnswers.get(key)
		if (!answer) helperAnswers.set(key, (answer = helperSession(helper, question)))
		return answer
	}
	async function helperSession(h: Worker, question: string): Promise<HelperAnswer | null> {
		const record = (run.helper ??= { model: h.provider.model, asked: 0, answered: 0, failed: 0 })
		record.asked++
		emit()
		const began = Date.now()
		const logged = (found: boolean, answer: string, failed?: true): void => {
			;(record.log ??= []).push({ question: question.slice(0, 1000), found, answer, ms: Date.now() - began, ...(failed ? { failed } : {}) })
		}
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(options.helper?.timeoutMs ?? HELPER_TIMEOUT_MS)])
		for (let attempt = 0; ; attempt++) {
			const l = h.provider.limits
			const room =
				capacityChars(l.contextWindow, outputBudget(l), HELPER_INSTRUCTIONS.length + JSON.stringify(TOOL_DEFINITIONS).length) -
				question.length
			const tools = input.tools!(lookupRoom(room), false) // no MCP tools: the helper only reads the repository
			try {
				const response = await h.provider.review(buildHelperRequest(question, tools), signal)
				addUsage(response.usage, h)
				const a = parseHelperAnswer(response.output)
				if (a.found) record.answered++
				logged(a.found, a.answer)
				return { ...a, seen: tools.log.seen }
			} catch (error) {
				const e = asProviderError(error)
				if (signal.aborted || e.kind === 'cancelled' || !e.retryAfter(attempt, options.maxAttempts)) {
					record.failed++
					logged(false, e.message.slice(0, 300), true)
					return null
				}
				await sleep(options.backoffMs(attempt, e), signal)
			} finally {
				if (run.coverage.lookups && !controller.signal.aborted) addLookups(run.coverage.lookups, tools.log)
				emit()
			}
		}
	}

	const emit = (): void => {
		if (!settled) onUpdate(structuredClone(run))
	}
	const cancel = (why = 'cancelled'): void => {
		// Before the run has finished, cancelling cancels it all; after, only the members it did not wait for are left.
		if (lateOpen && run.status !== 'running') {
			// The run stays as it finished; only the members it did not wait for stop.
			for (const w of workers) if (w.late && w.member?.status === 'running') notice(`${w.role}: stopped before it finished (${why}).`)
			controller.abort()
			return
		}
		if (run.status !== 'running') return
		// A cancelled retry leaves the run as it was, plus whatever answers had already arrived.
		if (!retry) run.status = 'cancelled'
		controller.abort()
	}

	const done = (async (): Promise<AiRun> => {
		try {
			if (input.queue) {
				run.queued = true
				await input.queue(controller.signal).catch(() => {}) // it rejects only when cancelled
				delete run.queued
				if (controller.signal.aborted) return finish(null)
				emit()
			}
			const sources = await input.loadSources()
			if (controller.signal.aborted) return finish(null)
			stage('sources', `${sources.length} changed file${sources.length === 1 ? '' : 's'} read`)
			if (input.loadBackground) {
				const ms = options.backgroundTimeoutMs ?? BACKGROUND_TIMEOUT_MS
				const late = AbortSignal.timeout(ms)
				try {
					// Raced, not only signalled: a part that never settles would otherwise hold the run (and Stop) forever.
					const signal = AbortSignal.any([controller.signal, late])
					const b = await settlesBy(input.loadBackground(signal), signal)
					for (const n of b.notes) notice(n)
					discussion = b.discussion
					const read = [
						...(b.issues.length ? [`${b.issues.length} linked issue${b.issues.length === 1 ? '' : 's'}`] : []),
						...(b.discussion?.threads.length
							? [`${b.discussion.threads.length} conversation thread${b.discussion.threads.length === 1 ? '' : 's'}`]
							: []),
						...(b.takeover?.status === 'read' ? [`#${b.takeover.original.number}, which this one takes over`] : []),
					]
					if (read.length) stage('background', `Read ${read.join(', ')}`)
					background = buildBackground({
						description,
						context: input.context ?? null,
						issues: b.issues,
						discussion: b.discussion,
						pr,
						takeover: b.takeover ?? null,
					})
					if (b.takeover?.status === 'read') {
						const o = b.takeover.original
						run.takeover = { repo: o.repo, number: o.number, url: o.url, headSha: o.headSha }
						for (const w of workers) w.instructions += TAKEOVER_INSTRUCTIONS
						if (b.takeoverFact) {
							takeoverFact = b.takeoverFact
							takeoverFiles = new Set(b.takeoverFiles ?? [])
						}
					}
				} catch (e) {
					if (controller.signal.aborted) return finish(null)
					notice(
						late.aborted
							? `Linked issues and the PR conversation were not read within ${Math.round(ms / 1000)} seconds, so only the description was sent.`
							: `Linked issues and the PR conversation could not be read, so only the description was sent: ${e instanceof Error ? e.message : String(e)}`,
					)
				}
			}
			offerExternal()
			if (retry) return await rerun(sources)
			// Excerpts are cut once, to fit the smallest member; each member then packs its own requests to fit its model.
			const fits = workers.map((w) => {
				const l = w.provider.limits
				const outputTokens = outputBudget(l)
				const fitted = fitToModel(
					options.limits,
					l,
					outputTokens,
					w.instructions.length + toolChars + background.chars + imageChars,
					lookups ? LOOKUP_RESERVE : 0,
				)
				if (!fitted) {
					throw new ProviderError(
						'context-exceeded',
						`${w.role ? `${w.role}: the` : 'The'} model's ${l.contextWindow.toLocaleString()}-token context window is too small for a review request. Choose a model with a larger context, or raise the context window setting for this endpoint if the server allows more.`,
					)
				}
				if (fitted.note) notice(w.role ? `${w.role}: ${fitted.note}` : fitted.note)
				if (w.member) w.member.maxBatchChars = fitted.limits.maxBatchChars
				return { w, limits: fitted.limits, outputTokens }
			})
			const tight = fits.reduce((a, b) => (b.limits.maxBatchChars < a.limits.maxBatchChars ? b : a))
			run.limitsUsed = {
				...tight.limits,
				lookups,
				verify,
				groupDuplicates: grouping,
				narrate,
				contextWindow: tight.w.provider.limits.contextWindow,
				outputTokens: tight.outputTokens,
			}
			let related: RelatedResult | null = null
			if (options.limits.relatedCode !== false && input.loadRelated) {
				try {
					related = await input.loadRelated(sources, controller.signal)
				} catch (e) {
					if (controller.signal.aborted) return finish(null)
					notice(
						`Related code could not be searched, so only the changed excerpts were sent: ${e instanceof Error ? e.message : String(e)}`,
					)
				}
			}
			let facts: FactsResult | null = null
			if (input.loadFacts) {
				try {
					facts = await input.loadFacts(sources, controller.signal)
					for (const n of facts.notes) notice(n)
				} catch (e) {
					if (controller.signal.aborted) return finish(null)
					notice(`Dependency and CI facts could not be gathered: ${e instanceof Error ? e.message : String(e)}`)
				}
			}
			const told = decisionFacts(input.decisions ?? [], sources)
			const leads = earlierFacts(input.earlier ?? null, sources)
			const circling = circlingFacts(input.circling ?? [], sources)
			const noted = noteFacts(input.notes ?? [], sources)
			noteLabels = noted.labels
			let drift: ContextFact | null = null
			if (input.loadDrift && workers.some((w) => w.rules.includes('drift'))) {
				try {
					drift = await input.loadDrift([...new Set((related?.snippets ?? []).map((x) => x.path))], controller.signal)
				} catch (e) {
					if (controller.signal.aborted) return finish(null)
					notice(`What landed on the base branch could not be read: ${e instanceof Error ? e.message : String(e)}`)
				}
			}
			const allFacts = [
				...(drift ? [drift] : []),
				...(takeoverFact ? [takeoverFact] : []),
				...reachTestedCode(facts?.facts ?? [], related?.importers ?? []),
				...importFacts(related?.importers ?? []),
				...recheckFacts(run.rechecked ?? [], run.carriedFrom ?? null),
				...noted.facts,
				...told,
				...leads,
				...circling,
			]
			const risk = classifyRisk(sources, related, input.fileRecords)
			evidence = buildEvidence(sources, facts?.annotations ?? [], related ? related.importers : null)
			const prepared = prepareChange(sources, tight.limits, allFacts)
			const keyOf = (x: FileSource): string => x.file.key
			const routed = new Set<string>()
			for (const { w, limits } of fits) {
				const files = options.team ? routeFiles(w.rules, sources, risk, related?.importers ?? []) : null
				for (const k of files ?? sources.map(keyOf)) routed.add(k)
				w.pkg = packContext(
					input.comparison,
					sources,
					prepared,
					limits,
					related?.snippets ?? [],
					allFacts,
					risk,
					files && { fileKeys: files, label: w.role },
					carriedKeys,
				)
			}
			const pkgs = workers.map((w) => w.pkg!)
			const sum = (f: (p: ContextPackage) => number): number => pkgs.reduce((n, p) => n + f(p), 0)
			run.coverage = {
				files: settleFiles(
					prepared,
					pkgs,
					options.team ? { fileKeys: routed, reason: (k) => unroutedReason(sources.find((x) => keyOf(x) === k)) } : null,
					risk,
				),
				skippedRanges: [...prepared.skippedRanges, ...pkgs.flatMap((p) => p.skippedRanges)],
				supplied: workers.flatMap((w) => w.pkg!.supplied.map((x) => (w.id ? { ...x, memberId: w.id } : x))),
				batchesTotal: sum((p) => p.batches.length),
				batchesDone: 0,
				batchesFailed: 0,
				inputChars: sum((p) => p.inputChars),
				related: related && {
					symbols: related.symbols,
					sent: sum((p) => p.related.sent),
					chars: sum((p) => p.related.chars),
					omitted: sum((p) => p.related.omitted),
					notes: related.notes,
				},
				facts: [
					...(background.summary ? [{ kind: 'background' as const, text: background.summary }] : []),
					...(drift ? [{ kind: 'drift' as const, text: drift.title }] : []),
					...(takeoverFact ? [{ kind: 'takeover' as const, text: takeoverFact.title }] : []),
					...(facts?.summary ?? []),
					...(related?.importers.length ? [{ kind: 'structure' as const, text: importSummary(related.importers) }] : []),
					...(notesSummary(noteLabels) ? [{ kind: 'notes' as const, text: notesSummary(noteLabels)! }] : []),
					...(told.length
						? [
								{
									kind: 'decisions' as const,
									text: `${told.reduce((n, f) => n + f.text.split('\n').length, 0)} finding${told.length === 1 && !told[0].text.includes('\n') ? '' : 's'} you dismissed on earlier runs, on ${told.length} changed file${told.length === 1 ? '' : 's'}, were told to the reviewer.`,
								},
							]
						: []),
					...(leads.length
						? [
								{
									kind: 'earlier' as const,
									text: `${input.earlier!.items.length} question${input.earlier!.items.length === 1 ? '' : 's'} the run on ${input.earlier!.headSha.slice(0, 7)} could not settle ${input.earlier!.items.length === 1 ? 'was' : 'were'} given to the reviewer to settle first.`,
								},
							]
						: []),
					...(circling.length
						? [
								{
									kind: 'circling' as const,
									text: `Earlier rounds kept finding new problems in code the base does not have, on ${circling.length} changed file${circling.length === 1 ? '' : 's'}; the reviewer was told.`,
								},
							]
						: []),
				],
				lookups: lookups
					? { ...emptyLookups(), ...(input.external?.failures.length ? { externalUnavailable: input.external.failures } : {}) }
					: null,
			}
			const omitted = sum((p) => p.related.omitted)
			if (omitted)
				notice(
					`${omitted} related code snippet${omitted === 1 ? '' : 's'} did not fit the request or run limits and ${omitted === 1 ? 'was' : 'were'} not sent.`,
				)
			for (const w of workers) {
				if (w.member) w.member.requestsTotal = w.pkg!.batches.length
				// A member none of whose rules applies to any changed file has nothing to check.
				if (!w.pkg!.batches.length && options.team)
					for (const r of w.rules) evaluationOf(r, w).why.push('None of the changed files is a kind this rule applies to.')
			}
			const total = run.coverage.batchesTotal
			stage(
				'packed',
				`${total} request${total === 1 ? '' : 's'}${workers.length > 1 ? ` for ${workers.length} reviewers` : ''}${run.coverage.related?.sent ? `, with ${run.coverage.related.sent} related snippet${run.coverage.related.sent === 1 ? '' : 's'}` : ''}`,
			)
			emit()
			pickAnswerer()
			// Every member starts now; the run waits only for the ones it waits for.
			const late = workers.filter((w) => w.late)
			const lateDone = Promise.all(late.map((w) => runBatches(w.pkg!, w)))
			await Promise.all(workers.filter((w) => !w.late).map((w) => runBatches(w.pkg!, w)))
			lateOpen = late.some((w) => w.member?.status === 'running')
			await checkNearMisses()
			await checkSameCause()
			await mergeDuplicates()
			await linkRepeats()
			await checkQuestions()
			await verifyBlocking()
			await checkBotThreads()
			await settleDisputes()
			markReplies()
			buildReplies()
			const pkg = pkgs[0]
			const first = finish(pkg)
			if (lateOpen) void lateDone.then(() => finishLate(pkg))
			return first
		} catch (error) {
			const message = redactSecrets(error instanceof Error ? error.message : String(error))
			run.errors.push(retry ? `${retryLabel(retry.rules)}${message}` : message)
			return finish(null)
		}
	})()

	/**
	 * Rebuilds the run's requests from the same commits and limits, and sends each one that missed a retried rule, once,
	 * asking only about the rules it missed. Reviewers run side by side; one reviewer's groups of requests run in turn.
	 */
	async function rerun(sources: Array<FileSource>): Promise<AiRun> {
		const limits = run.limitsUsed
		if (!limits)
			throw new Error('This run was recorded before its limits were saved, so its requests cannot be rebuilt. Run the review again.')
		let related: RelatedResult | null = null
		// A search that fails again (as in a partial clone) gives the run what it had: the excerpt check below decides.
		if (limits.relatedCode !== false && input.loadRelated)
			related = await input.loadRelated(sources, controller.signal).catch((e: unknown) => {
				if (controller.signal.aborted) throw e
				return null
			})
		const facts = input.loadFacts ? await input.loadFacts(sources, controller.signal) : null
		if (controller.signal.aborted) return finish(null)
		const noted = noteFacts(input.notes ?? [], sources)
		noteLabels = noted.labels
		const allFacts = [
			...reachTestedCode(facts?.facts ?? [], related?.importers ?? []),
			...importFacts(related?.importers ?? []),
			...recheckFacts(run.rechecked ?? [], run.carriedFrom ?? null),
			...noted.facts,
			...decisionFacts(input.decisions ?? [], sources),
			...earlierFacts(input.earlier ?? null, sources),
			...circlingFacts(input.circling ?? [], sources),
		]
		// The rating the run used: a decision made since could rate a file differently and reorder the requests.
		const rated = new Map(run.coverage.files.map((f) => [f.fileKey, f.risk]))
		const risk = classifyRisk(sources, related).map((r) => rated.get(r.fileKey) ?? r)
		evidence = buildEvidence(sources, facts?.annotations ?? [], related ? related.importers : null)
		// Team runs recorded before members got their own requests shared one set, sized for the smallest member.
		const shared = !run.team || legacySupplied(run)
		const owners = [...new Set(workers.map((w) => w.id))].map((id) => workers.filter((w) => w.id === id))
		// Every reviewer's requests are rebuilt and checked before any is sent, so a mismatch sends nothing.
		let pkg: ContextPackage | null = null
		for (const group of owners) {
			const w = group[0]
			const member = w.member
			const files = shared || !member ? null : routeFiles(member.rules, sources, risk, related?.importers ?? [])
			pkg = packContext(
				input.comparison,
				sources,
				prepareChange(sources, limits, allFacts),
				{ ...limits, maxBatchChars: shared ? limits.maxBatchChars : (member?.maxBatchChars ?? limits.maxBatchChars) },
				related?.snippets ?? [],
				allFacts,
				risk,
				files && { fileKeys: files, label: w.role },
				carriedKeys,
			)
			const before = shared ? run.coverage.supplied : run.coverage.supplied.filter((x) => (x.memberId ?? null) === w.id)
			const strip = (xs: Array<SuppliedExcerpt>): string => JSON.stringify(xs.map(({ memberId: _m, ...x }) => x))
			if (strip(pkg.supplied) !== strip(before))
				throw new Error('The excerpts no longer match the ones this run sent, so the requests cannot be repeated. Run the review again.')
			for (const x of group) x.pkg = pkg
		}
		emit()
		await Promise.all(
			owners.map(async (group) => {
				for (const w of group) {
					// A fatal error (a revoked key, say) stops the reviewer's other groups too.
					if (group.some((x) => x.stopped)) break
					await runBatches(
						w.pkg!,
						w,
						w.pkg!.batches.filter((b) => w.retryBatches!.includes(b.index)),
					)
				}
			}),
		)
		await checkSameCause()
		await verifyBlocking()
		return finish(pkg)
	}

	async function runBatches(pkg: ContextPackage, w: Worker, batches = pkg.batches): Promise<void> {
		const queue = [...batches]
		const worker = async (): Promise<void> => {
			while (!w.stopped && !controller.signal.aborted) {
				const batch = queue.shift()
				if (!batch) return
				const outcome = await runBatch(batch, w)
				if (controller.signal.aborted || !open()) return // late result of a cancelled run
				const prefix = w.role ? `${w.role}: ` : ''
				const fresh = outcome.ok ? merge(outcome.value, w, batch.index) : []
				journey.add(w.id, {
					kind: 'request',
					index: batch.index,
					total: pkg.batches.length,
					findings: fresh.length,
					error: outcome.ok ? null : outcome.error.message,
				})
				for (const f of fresh) journey.add(w.id, findingBeat(f))
				for (const s of outcome.settle(listedFor)) journey.add(w.id, s)
				if (retry) {
					settleRetried(batch.index, w, outcome.ok ? null : outcome.error.message)
					if (!outcome.ok && outcome.error instanceof ProviderError && outcome.error.fatal) w.stopped = true
				} else if (outcome.ok) {
					run.coverage.batchesDone++
					if (w.member) w.member.requestsDone++
					setBatchFiles(batch.fileKeys, batch.index, 'reviewed', null, w)
				} else {
					run.coverage.batchesFailed++
					if (w.member) {
						w.member.requestsFailed++
						w.member.error = outcome.error.message
					}
					run.errors.push(`${prefix}Request ${batch.index + 1}: ${outcome.error.message}`)
					if (w.late) lateErrors.add(run.errors[run.errors.length - 1])
					setBatchFiles(batch.fileKeys, batch.index, 'failed', `${prefix}${outcome.error.message}`, w)
					if (outcome.error instanceof ProviderError && outcome.error.fatal) w.stopped = true
				}
				emit()
			}
		}
		await Promise.all(Array.from({ length: Math.min(options.concurrency, queue.length) }, worker))
		if (retry) return
		if (w.member && w.member.status === 'running')
			w.member.status = controller.signal.aborted
				? 'cancelled'
				: w.member.requestsDone === 0 && w.member.requestsTotal > 0
					? 'failed'
					: 'completed'
	}

	/**
	 * Adds one response to the run. Each member owns its rules, so the same problem from two members is merged, not
	 * repeated. Returns the new findings it lists (not duplicates, not held back).
	 */
	function merge(value: ReturnType<typeof validateBatchOutput>, w: Worker, batchIndex: number): Array<Finding> {
		const fresh: Array<Finding> = []
		// Arriving after the run finished: marked, so a reader who already went through the list can find them.
		const late = lateOpen && w.late ? { late: true } : {}
		for (const f of value.findings.map((x) => withSupport({ ...markRepeat(x), memberId: w.id, ...late }))) {
			// Two members quoting the same source on overlapping lines may have found one problem, or two in one statement:
			// both are listed and the model judges the pair after the review. One reviewer reporting two findings there means
			// two problems (it is told to report each once), so its own findings only merge on the same title.
			const dup = [...run.findings, ...fresh].find((e) => isDuplicate(e, f))
			const quoted = !dup && w.id !== null ? [...run.findings, ...fresh].find((e) => e.memberId !== w.id && sameQuote(e, f)) : undefined
			if (quoted) samePairs.push({ earlier: quoted, f })
			if (!dup) fresh.push(f)
			else if (w.id && dup.memberId !== w.id) {
				dup.alsoBy = [...new Set([...(dup.alsoBy ?? []), w.id])]
				run.rejected.push({ title: f.title, excerptId: f.excerptId, reason: `Same problem as "${dup.title}", also reported by ${w.role}` })
			} else run.rejected.push({ title: f.title, excerptId: f.excerptId, reason: `Duplicate of "${dup.title}"` })
		}
		// A residue finding another one already covers is kept (so decisions and comment links stay valid) but marked,
		// not listed as open.
		const split = holdRepeats(run.findings, fresh)
		run.findings.push(...split.kept, ...split.held)
		run.rejected.push(...value.rejected.map((r) => (w.role ? { ...r, reason: `${w.role}: ${r.reason}` } : r)))
		for (const e of value.evaluation) {
			const agg = evaluationOf(e.rule, w)
			agg.requests++
			agg.answered?.push(batchIndex)
			agg.nearMisses.push(...e.nearMisses.slice(0, Math.max(0, 20 - agg.nearMisses.length)))
			if (e.why && !agg.why.includes(e.why) && agg.why.length < 5) agg.why.push(e.why)
		}
		for (const u of value.unexplained) if (!run.unexplained!.some((x) => x.fileKey === u.fileKey)) run.unexplained!.push(u)
		run.reaches ??= []
		for (const r of value.reaches)
			if (!run.reaches.some((x) => x.fileKey === r.fileKey && x.line === r.line && x.direction === r.direction)) run.reaches.push(r)
		run.outdatedDocs ??= []
		for (const d of value.outdatedDocs) if (!run.outdatedDocs.some((x) => x.path === d.path && x.line === d.line)) run.outdatedDocs.push(d)
		run.outdatedNotes ??= []
		for (const n of value.outdatedNotes) if (!run.outdatedNotes.some((x) => x.noteId === n.noteId)) run.outdatedNotes.push(n)
		// Only a place in a file the original changed: "reported only with a concrete place in #N that did it".
		if (run.takeover && takeoverFiles.size)
			for (const d of value.dropped) {
				if (!takeoverFiles.has(d.path) || (run.dropped ??= []).some((x) => x.path === d.path && x.line === d.line)) continue
				run.dropped.push({ ...d, url: originalLineUrl(run.takeover, d.path, d.line) })
			}
		for (const l of value.limitations) {
			const text = w.role ? `${w.role}: ${l}` : l
			if (!run.limitations.includes(text)) run.limitations.push(text)
		}
		for (const r of value.replies)
			if (!answers.has(r.threadId))
				answers.set(r.threadId, {
					...r,
					model: w.provider.model,
					connectionId: w.member?.connectionId ?? run.connectionId ?? null,
					memberId: w.id,
				})
		return split.kept
	}

	/** The finding the run lists for one a request raised: itself, or the one it was folded into as a duplicate. */
	function listedFor(f: Finding): Finding | null {
		return run.findings.find((x) => x.id === f.id) ?? run.findings.find((x) => !x.heldBack && isDuplicate(x, f)) ?? null
	}

	type BatchOutcome = ({ ok: true; value: ReturnType<typeof validateBatchOutput> } | { ok: false; error: Error }) & {
		/** How the suspicions noted during the request ended, once its findings are merged (none without narration). */
		settle: (listed: (f: Finding) => Finding | null) => Array<RunBeatBody>
	}

	async function runBatch(batch: ContextBatch, w: Worker): Promise<BatchOutcome> {
		let reasked = false
		// Suspicions noted in an attempt that was then sent again were never closed; the last attempt's are settled by its answer.
		const earlier: Array<Notebook> = []
		const unsent = (why: string) => (): Array<RunBeatBody> =>
			earlier.flatMap((nb) =>
				settleSuspicions(
					nb.noted,
					null,
					() => null,
					() => [],
					why,
				),
			)
		const failed = (error: Error): BatchOutcome => ({ ok: false, error, settle: unsent(`The request failed: ${error.message}`) })
		for (let attempt = 0; ; attempt++) {
			const budget = lookups ? lookupBudget(batch, w) : null
			const notebook = narrate && budget && input.tools ? createNotebook(`r${notebooks++}`) : null
			if (notebook) earlier.push(notebook)
			const tools = budget && input.tools ? lookupTools(w.id, budget, external !== null, notebook) : undefined
			const sendImages = images.length > 0 && !w.imagesRejected
			const answering = answeringIn(batch, w)
			try {
				const response = await w.provider.review(
					{
						instructions: w.instructions,
						input: buildInput(batch, [...background.sections, ...answerSection(answering)]),
						batch,
						tools,
						...(notebook ? { schema: { name: SCHEMA_NAME, json: NARRATED_JSON_SCHEMA } } : {}),
						...(sendImages ? { images } : {}),
					},
					controller.signal,
				)
				if (controller.signal.aborted) return failed(new ProviderError('cancelled', 'Cancelled'))
				addUsage(response.usage, w)
				if (response.toolsRejected && run.coverage.lookups) {
					const why = `${w.role ? `${w.role}: the` : 'The'} endpoint did not accept lookups, so the reviewer could not open files or search: ${response.toolsRejected}`
					run.coverage.lookups.unavailable ??= why
					notice(why)
				}
				if (response.jsonFallback)
					notice(
						`${w.role ? `${w.role}: the` : 'The'} endpoint does not support native structured output; JSON mode was used and the output was validated against the same schema.`,
					)
				checkTruncation(batch, response.usage?.inputTokens ?? null, w)
				const value = validateBatchOutput(
					response.output,
					batch,
					input.comparison,
					run.id,
					w.rules,
					levels,
					background.threads,
					noteLabels,
					answering,
				)
				const seen = seenInBatch(batch, tools?.log.seen ?? [])
				// What MCP tools returned can't be told apart from the rest of the answer, so every finding of the request carries it.
				const servers = mcpServers(tools?.log.external ?? [])
				value.findings = value.findings.map((f) => {
					const checked = withUnread(withKnownMentions(f, background.people), unreadRefs(findingTexts(f), seen))
					// A finding names its suspicion as the journey does; an id this request never gave out is dropped.
					const { suspicion, ...rest } = checked
					const key = suspicion && notebook ? notebook.key(suspicion) : null
					const named = key ? { ...rest, suspicion: key } : rest
					return servers.length ? { ...named, external: servers } : named
				})
				if (notebook) earlier.pop() // this attempt's own are settled by its answer below
				const before = unsent('The request was sent again before it answered.')
				return {
					ok: true,
					value,
					settle: (listed) => [
						...before(),
						...(notebook ? settleSuspicions(notebook.noted, value, listed, (texts) => unreadRefs(texts, seen)) : []),
					],
				}
			} catch (error) {
				const e = asProviderError(error)
				if (controller.signal.aborted || e.kind === 'cancelled') return failed(e)
				// Many models and gateways refuse images outright; the request is sent again without them, once per reviewer.
				if (sendImages && (e.kind === 'bad-request' || e.kind === 'model-unavailable' || e.kind === 'unsupported')) {
					w.imagesRejected = true
					notice(`${w.role ? `${w.role}: the` : 'The'} model did not accept images, so its requests were sent without them: ${e.message}`)
					attempt--
					continue
				}
				// A model that ignored the schema usually follows it on a second try. Once per request: each is a whole review.
				if (e.kind === 'invalid-output' && !reasked) {
					reasked = true
					notice(`${w.role ? `${w.role}: an` : 'An'} answer did not match the findings schema, so it was asked again: ${e.message}`)
					attempt--
					continue
				}
				if (!e.retryAfter(attempt, options.maxAttempts)) return failed(e)
				await sleep(options.backoffMs(attempt, e), controller.signal)
				if (controller.signal.aborted) return failed(new ProviderError('cancelled', 'Cancelled'))
			} finally {
				if (tools && run.coverage.lookups && !controller.signal.aborted) addLookups(run.coverage.lookups, tools.log)
			}
		}
	}

	/**
	 * What one request may look up: what is left of the member's context window after the request itself (every lookup
	 * result stays in the conversation). Null when too little is left.
	 */
	function lookupBudget(batch: ContextBatch, w: Worker): LookupBudget | null {
		const l = w.provider.limits
		const room =
			capacityChars(l.contextWindow, outputBudget(l), w.instructions.length + toolChars + background.chars + imageChars) - batch.chars
		return room < 2000 ? null : lookupRoom(room)
	}

	/** The evidence the app found for a finding, checked when it arrives; the model never writes it. */
	function withSupport(f: Finding): Finding {
		const support = evidence ? supportFor(f, evidence) : []
		return support.length ? { ...f, support } : f
	}

	/** A simple step's worker: the helper when there is one (issue #408), else the reviewer with the largest context. */
	function simpleWorker(): Worker | undefined {
		return (
			helper ??
			[...workers]
				.filter((x) => !x.stopped && x.member?.status !== 'failed')
				.sort((a, b) => b.provider.limits.contextWindow - a.provider.limits.contextWindow)[0]
		)
	}

	// Pairs that only quote the same lines (see sameCause.ts): two members' findings in this run, waiting to be judged,
	// and the earlier run's findings the model said this run raised again, for traceHistory.
	const samePairs: Array<SamePair> = []
	const sameAsked = new Set<string>()
	const sameAsEarlier = new Set<string>()

	/**
	 * Asks the model, in one request, which pairs of findings that quote the same lines are one problem: two members'
	 * findings in this run, and this run's findings with the earlier run's (for the history). One it confirms is folded
	 * under the first, or linked to the earlier one; anything else, a failure included, leaves them apart.
	 */
	async function checkSameCause(): Promise<void> {
		const pending = [...samePairs.splice(0), ...(input.history ? historyPairs(run, input.history) : [])].filter((p) => {
			const key = sameKey(p.earlier.id, p.f.id)
			if (sameAsked.has(key) || p.f.mergedInto || p.earlier.mergedInto) return false
			sameAsked.add(key)
			return true
		})
		if (!pending.length || overBudget || controller.signal.aborted) return
		const w = simpleWorker()
		if (!w) return
		const { request, labels } = buildSameRequest(pending)
		if (pending.length > labels.size)
			notice(
				`Only ${labels.size} of ${pending.length} pairs of findings on the same code were checked for being one problem; the rest are kept apart.`,
			)
		for (let attempt = 0; ; attempt++) {
			try {
				const response = await w.provider.review(request, controller.signal)
				addUsage(response.usage, w)
				if (controller.signal.aborted) return
				for (const { earlier, f } of readSame(response.output, labels)) {
					if (input.history?.findings.some((b) => b.finding.id === earlier.id)) {
						sameAsEarlier.add(sameKey(earlier.id, f.id))
						continue
					}
					if (f.mergedInto || earlier.mergedInto) continue
					f.mergedInto = earlier.id
					f.mergedReason = 'Another reviewer raised the same problem on these lines.'
					if (f.memberId) earlier.alsoBy = [...new Set([...(earlier.alsoBy ?? []), f.memberId])]
					const a = f.anchor
					earlier.alsoAt = [
						...(earlier.alsoAt ?? []),
						{ findingId: f.id, path: (a.side === 'old' ? a.oldPath : a.newPath) ?? a.fileKey, line: a.startLine, title: f.title },
					]
				}
				emit()
				return
			} catch (error) {
				const e = asProviderError(error)
				if (controller.signal.aborted || e.kind === 'cancelled') return
				if (!e.retryAfter(attempt, options.maxAttempts)) {
					notice(`Findings on the same code could not be checked for being one problem, so each is listed on its own: ${e.message}`)
					return
				}
				await sleep(options.backoffMs(attempt, e), controller.signal)
			}
		}
	}

	/**
	 * Folds findings that describe the same problem at different places under the most severe one, from one request to
	 * the model with the largest context window that did not fail. Every finding is kept. A failure leaves them as they
	 * are and says so. Retries skip it: grouping again could fold findings someone already acted on.
	 */
	async function mergeDuplicates(): Promise<void> {
		if (!grouping || retry || overBudget || controller.signal.aborted || run.status !== 'running') return
		const open = run.findings.filter((f) => !f.heldBack && !f.mergedInto)
		if (open.length < 2) return
		const w = simpleWorker()
		if (!w) return
		const { request, labels } = buildMergeRequest(open)
		if (open.length > labels.size) notice(`Only the first ${labels.size} of ${open.length} findings were checked for duplicates.`)
		for (let attempt = 0; ; attempt++) {
			try {
				const response = await w.provider.review(request, controller.signal)
				addUsage(response.usage, w)
				if (controller.signal.aborted || run.status !== 'running') return
				const groups = readGroups(response.output, labels)
				for (const g of groups) {
					g.primary.alsoAt = [
						...(g.primary.alsoAt ?? []),
						...g.others.map((o) => ({
							findingId: o.id,
							path: (o.anchor.side === 'old' ? o.anchor.oldPath : o.anchor.newPath) ?? o.anchor.fileKey,
							line: o.anchor.startLine,
							title: o.title,
						})),
					]
					for (const o of g.others) {
						o.mergedInto = g.primary.id
						o.mergedReason = g.reason
					}
				}
				if (groups.length) {
					const merged = { groups: groups.length, findings: groups.reduce((n, g) => n + g.others.length, 0) }
					run.merged = merged
					stage(
						'grouping',
						`${merged.findings} finding${merged.findings === 1 ? '' : 's'} grouped under ${groups.length} other${groups.length === 1 ? '' : 's'} as the same problem`,
					)
				}
				emit()
				return
			} catch (error) {
				const e = asProviderError(error)
				if (controller.signal.aborted || e.kind === 'cancelled') return
				if (!e.retryAfter(attempt, options.maxAttempts)) {
					notice(`Findings could not be checked for duplicates, so each is listed on its own: ${e.message}`)
					return
				}
				await sleep(options.backoffMs(attempt, e), controller.signal)
			}
		}
	}

	/**
	 * Double-checks the blocking findings not checked yet, in a request that tries to prove each one wrong. In a team the
	 * check goes to another member, on another maker's model when there is one, so a model does not grade its own work.
	 * Runs after every review request is answered, so the run is still 'running' meanwhile.
	 */
	async function verifyBlocking(): Promise<void> {
		if (!verify || overBudget || controller.signal.aborted || !open()) return
		const todo = run.findings
			.filter((f) => f.severity === 'blocking' && !f.heldBack && !f.mergedInto && !f.verification)
			.flatMap((f) => {
				// A problem the picked model found behind a near miss is its own finding: someone else checks it.
				const w = f.bySkeptic && skeptic ? skeptic : workers.find((x) => x.id === (f.memberId ?? null))
				return w ? [{ f, w, checker: checkerFor(w) }] : []
			})
		const queue = todo.slice(0, MAX_VERIFIED)
		if (todo.length > queue.length)
			notice(
				`${todo.length - queue.length} blocking finding${todo.length - queue.length === 1 ? ' was' : 's were'} not double-checked: at most ${MAX_VERIFIED} are checked per run.`,
			)
		if (!queue.length) return
		const progress = (run.verification ??= { total: 0, done: 0, failed: 0 })
		progress.total += queue.length
		stage('double-check', `Trying to prove ${queue.length} blocking finding${queue.length === 1 ? '' : 's'} wrong`)
		emit()
		const next = async (): Promise<void> => {
			for (let item = queue.shift(); item && !controller.signal.aborted && !overBudget; item = queue.shift()) {
				const result = await verifyOne(item.f, item.w, item.checker)
				if (controller.signal.aborted || !open()) return
				item.f.verification = result
				const raised = findingBeat(item.f)
				journey.add(item.checker.id, {
					kind: 'verdict',
					of: 'finding',
					title: item.f.title,
					tone: verdictTone(result.verdict, result.error),
					reason: result.reason,
					findingId: item.f.id,
					path: raised.kind === 'finding' ? raised.path : null,
					line: item.f.anchor.startLine,
				})
				const lowered = reachLowered(item.f, result, levels)
				if (lowered) {
					item.f.severity = lowered.severity
					item.f.adjusted = [item.f.adjusted, lowered.adjusted].filter(Boolean).join(' ')
				}
				if (result.error) progress.failed++
				else progress.done++
				emit()
			}
		}
		await Promise.all(Array.from({ length: Math.min(options.concurrency, queue.length) }, next))
	}

	/**
	 * Challenges the riskiest near misses (see nearMiss.ts) once every review request is answered: each goes to another
	 * member, on a different model when there is one, which tries to show the reviewer was wrong to let it go. A problem
	 * it traces becomes a finding, or joins one already listed; every check is kept on its near miss. Part of the
	 * double-check setting, and counted in the same progress.
	 */
	async function checkNearMisses(): Promise<void> {
		if (!verify || overBudget || controller.signal.aborted || !open()) return
		const riskOf = (k: string) => run.coverage.files.find((f) => f.fileKey === k)?.risk?.level
		const queue = pickNearMisses(run.evaluation ?? [], riskOf).flatMap((c) => {
			const raiser = workers.find((x) => x.id === c.raiserId)
			const batch = raiser?.pkg?.batches.find((b) => b.excerpts.some((e) => e.id === c.miss.excerptId))
			const excerpt = batch?.excerpts.find((e) => e.id === c.miss.excerptId)
			if (!raiser || !batch || !excerpt) return []
			const facts = batch.facts.filter((x) => x.fileKeys?.includes(excerpt.file.key))
			return [{ c, excerpt, facts, checker: checkerFor(raiser), said: saidAbout(excerpt, c.miss.note) }]
		})
		if (!queue.length) return
		const progress = (run.verification ??= { total: 0, done: 0, failed: 0 })
		progress.total += queue.length
		stage('near-misses', `Challenging ${queue.length} near miss${queue.length === 1 ? '' : 'es'} the reviewer let go`)
		emit()
		const next = async (): Promise<void> => {
			for (let item = queue.shift(); item && !controller.signal.aborted && !overBudget; item = queue.shift()) {
				const check = await checkNearMiss(item.c, item.excerpt, item.facts, item.checker, item.said)
				if (controller.signal.aborted || !open()) return
				item.c.miss.check = check
				journey.add(item.checker.id, {
					kind: 'verdict',
					of: 'near-miss',
					title: item.c.miss.note,
					tone: verdictTone(check.verdict, check.error),
					reason: check.reason,
					findingId: check.findingId,
					path: item.c.miss.fileKey,
					line: item.c.miss.line,
				})
				if (check.error) progress.failed++
				else progress.done++
				emit()
			}
		}
		// All at once, not `concurrency` at a time: at most MAX_NEAR_MISS_CHECKS, each a slow request with its own lookups,
		// and often all for one member (the only other maker). A CLI login still caps them at CLI_CONCURRENCY.
		await Promise.all(Array.from({ length: queue.length }, next))
	}

	/**
	 * Checks the open threads AI review bots started, newest first, against the code: each bot comment is a claim, tried
	 * like a finding. Part of the double-check setting and counted in its progress. The verdicts go on the run, to show on
	 * the threads; they never become findings. Runs last, so a member that reviewed is free.
	 */
	async function checkBotThreads(): Promise<void> {
		if (!verify || overBudget || controller.signal.aborted || run.status !== 'running' || !discussion) return
		const keys = new Set(input.comparison.files.map((f) => f.key))
		const open = discussion.threads
			.filter((t) => t.comments[0]?.bot && t.resolved !== true && !t.outdated && t.placed && keys.has(t.placed.fileKey))
			.sort((a, b) => (b.comments[0].createdAt ?? '').localeCompare(a.comments[0].createdAt ?? ''))
		// A bot is no model of the run's, so the model picked for second looks takes them all.
		const usable = skeptic ? [skeptic] : workers.filter((w) => !w.stopped && w.member?.status !== 'failed')
		if (!open.length || !usable.length) return
		const picked = open.slice(0, MAX_BOT_CHECKS)
		if (open.length > picked.length)
			notice(
				`${open.length - picked.length} open bot thread${open.length - picked.length === 1 ? ' was' : 's were'} not checked: at most ${MAX_BOT_CHECKS} are checked per run, newest first.`,
			)
		// Spread over the members, largest window first: each check reads a file the member may not have had.
		usable.sort((a, b) => b.provider.limits.contextWindow - a.provider.limits.contextWindow)
		const queue = picked.map((t, i) => ({ t, w: usable[i % usable.length] }))
		const checks = (run.botChecks ??= [])
		const progress = (run.verification ??= { total: 0, done: 0, failed: 0 })
		progress.total += queue.length
		stage('bot-threads', `Checking ${queue.length} open bot thread${queue.length === 1 ? '' : 's'} against the code`)
		emit()
		const next = async (): Promise<void> => {
			for (let item = queue.shift(); item && !controller.signal.aborted && !overBudget; item = queue.shift()) {
				const check = await checkBotThread(item.t, item.w)
				if (controller.signal.aborted || run.status !== 'running') return
				checks.push(check)
				journey.add(item.w.id, {
					kind: 'verdict',
					of: 'bot-thread',
					title: `${check.bot ?? 'A bot'}: ${firstLine(item.t.comments[0]?.body ?? '')}`,
					tone: verdictTone(check.verdict, check.error),
					reason: check.reason,
					findingId: null,
					path: item.t.placed?.fileKey ?? null,
					line: item.t.placed?.startLine ?? null,
				})
				if (check.error) progress.failed++
				else progress.done++
				emit()
			}
		}
		await Promise.all(Array.from({ length: Math.min(options.concurrency, queue.length) }, next))
	}

	/**
	 * Who answers the open threads where someone spoke after you (issue #403): one reviewer, so two never answer one
	 * thread differently, and the one with the largest window, since a thread may sit in a file it doesn't review. Not on
	 * retries, on runs of some files (a run that carries the rest covers the whole change), on your own pull request, or
	 * without knowing who you are.
	 */
	function pickAnswerer(): void {
		const whole = input.scope.kind === 'all' || !!input.carried
		if (retry || !whole || !discussion?.viewer) return
		toAnswer = replyCandidates(discussion, input.comparison.pr?.author ?? null)
		if (!toAnswer.length) return
		answerer =
			workers.filter((w) => !w.late && !w.stopped).sort((a, b) => b.provider.limits.contextWindow - a.provider.limits.contextWindow)[0] ??
			null
	}

	/** The threads request `batch` answers, by label: each line thread in the request that has its file, the rest in the first. */
	function answeringIn(batch: ContextBatch, w: Worker): Map<string, string> {
		const out = new Map<string, string>()
		if (w !== answerer || !w.pkg) return out
		const labelOf = new Map([...background.threads].filter(([l]) => !l.startsWith('O')).map(([l, t]) => [t.id, l]))
		for (const t of toAnswer) {
			const label = labelOf.get(t.id)
			const key = t.placed?.fileKey
			const home = (key && w.pkg.batches.find((b) => b.excerpts.some((e) => e.file.key === key))) || w.pkg.batches[0]
			if (label && home === batch) out.set(label, t.id)
		}
		return out
	}

	/** The "Threads to answer" list for one request: labels only, the threads themselves are in the conversation. */
	function answerSection(answering: Map<string, string>): Background['sections'] {
		if (!answering.size) return []
		const where = (id: string): string => {
			const t = toAnswer.find((x) => x.id === id)!
			const line = t.placed?.startLine ?? t.originalLine
			return id === CONVERSATION_THREAD ? 'the conversation since your last word' : `${t.path}${line ? `:${line}` : ''}`
		}
		return [
			{
				tag: 'ANSWER',
				title: `Threads to answer in this request (open, someone wrote after the reviewer, ${discussion!.viewer}; see "Threads to answer")`,
				text: [...answering].map(([label, id]) => `${label}: ${where(id)}`).join('\n'),
			},
		]
	}

	/**
	 * The replies the review wrote, as the run offers them (issue #403). A finding that raises a thread again is that
	 * thread's answer, so an agreement there is dropped, unless the double-check found the finding likely wrong or its
	 * reviewer withdrew it (see settleDisputes). The conversation's reply goes point by point and its findings are
	 * comments of their own, so it stays; one that agreed on a point still disputed is held for you to edit, never posted
	 * for you, and closes only the rest.
	 */
	function buildReplies(): void {
		if (!answerer) return
		const disputed = new Set(run.findings.flatMap((f) => (f.raisedBefore && stands(f) ? [f.raisedBefore.threadId] : [])))
		const base = { model: answerer.provider.model, connectionId: answerer.member?.connectionId ?? run.connectionId ?? null }
		run.replies = toAnswer.map((t): SuggestedReply => {
			const at = { ...base, threadId: t.id, newest: t.comments.filter((c) => !c.pending).at(-1)!.id }
			const a = answers.get(t.id)
			if (!a || (t.id !== CONVERSATION_THREAD && disputed.has(t.id))) return { ...at, stance: 'none', reply: '' }
			const closes = a.closes.filter((id) => !disputed.has(id))
			return {
				...at,
				model: a.model,
				connectionId: a.connectionId,
				stance: a.stance,
				reply: withoutBotMentions(a.reply, t),
				...(closes.length ? { closes } : {}),
				...(closes.length < a.closes.length ? { held: true } : {}),
			}
		})
	}

	/**
	 * Still standing as a finding that answers its thread: not folded, held back, shown likely wrong, withdrawn, or held
	 * for you as a repeat with nothing new.
	 */
	function stands(f: Finding): boolean {
		const refuted = f.verification?.verdict === 'wrong' && !f.verification.error
		return !f.mergedInto && !f.heldBack && !refuted && f.debate?.outcome !== 'withdrawn' && f.repeat?.outcome !== 'nothing-new'
	}

	/** The review threads the requests were sent, both ways: thread id → label ("T3"), and label → thread id. */
	function sentThreads(): { labelOf: Map<string, string>; idOf: Map<string, string> } {
		const sent = [...background.threads].filter(([l]) => /^T\d+$/.test(l))
		return { labelOf: new Map(sent.map(([l, t]) => [t.id, l])), idOf: new Map(sent.map(([l, t]) => [l, t.id])) }
	}

	/**
	 * A "question" finding the code answers is not a question (issue #408): before it can be posted, the helper looks it
	 * up. One it answers is held back with the answer, so it is never posted for you and you can still read it. At most
	 * MAX_QUESTION_CHECKS a run; without a helper nothing is checked.
	 */
	async function checkQuestions(): Promise<void> {
		if (!helper || retry || overBudget || controller.signal.aborted || !open()) return
		const todo = run.findings.filter((f) => f.severity === 'question' && !f.heldBack && !f.mergedInto && !f.questionChecked)
		const queue = todo.slice(0, MAX_QUESTION_CHECKS)
		if (!queue.length) return
		stage(
			'questions',
			`Looking up ${queue.length} question${queue.length === 1 ? '' : 's'} before asking ${queue.length === 1 ? 'it' : 'them'}`,
		)
		emit()
		await Promise.all(
			queue.map(async (f) => {
				const a = await askHelper(questionCheck(f))
				if (controller.signal.aborted || !open()) return
				f.questionChecked = true
				if (a?.found) f.heldBack = `The code answers it: ${a.answer}`
				emit()
			}),
		)
	}

	/**
	 * Findings in a file an earlier thread is on that don't say they repeat it (issue #403): the reviewer that raised each is
	 * asked whether it is the same problem and what is new since (see repeats.ts). Same with something new: linked to the
	 * thread, so it goes in it as a reply. Nothing new: held for you. A failed question changes nothing. Not on retries.
	 */
	async function linkRepeats(): Promise<void> {
		if (retry || overBudget || controller.signal.aborted || !open() || !discussion) return
		const { labelOf, idOf } = sentThreads()
		const all = discussion.threads
		const todo = run.findings.flatMap((f) => {
			if (f.repeat || !stands(f)) return []
			const threads = repeatCandidates(f, all, labelOf, idOf, run.evaluation ?? [])
			const w = workers.find((x) => x.id === (f.memberId ?? null))
			return threads.length && w ? [{ f, w, threads: threads.map((t) => ({ label: labelOf.get(t.id)!, thread: t })) }] : []
		})
		if (!todo.length) return
		const queue = todo.slice(0, MAX_REPEAT_CHECKS)
		if (todo.length > queue.length)
			notice(
				`${todo.length - queue.length} finding${todo.length - queue.length === 1 ? '' : 's'} in a file with an earlier thread ${todo.length - queue.length === 1 ? 'was' : 'were'} not asked whether ${todo.length - queue.length === 1 ? 'it repeats' : 'they repeat'} it: at most ${MAX_REPEAT_CHECKS} are asked per run.`,
			)
		stage(
			'repeats',
			`Asking whether ${queue.length} finding${queue.length === 1 ? '' : 's'} repeat${queue.length === 1 ? 's' : ''} an earlier thread`,
		)
		emit()
		const next = async (): Promise<void> => {
			for (let x = queue.shift(); x && !controller.signal.aborted && !overBudget; x = queue.shift()) {
				const r = await askRepeat(x.w, x.f, x.threads)
				if (controller.signal.aborted || !open()) return
				const t = r && x.threads.find((y) => y.label === r.label)?.thread
				if (!r || !t) continue
				x.f.raisedBefore = {
					threadId: t.id,
					url: t.url,
					path: t.path,
					outcome: r.outcome,
					whyAgain: r.whyAgain || 'Nothing new since that thread, by its own reviewer’s answer.',
				}
				x.f.repeat = { threadId: t.id, outcome: r.whyAgain ? 'linked' : 'nothing-new', why: r.whyAgain }
				// Written before it knew of the thread: posted there, it must answer what was said last (issue #403).
				if (r.reply) x.f.body = r.reply
				emit()
			}
		}
		await Promise.all(Array.from({ length: Math.min(options.concurrency, queue.length) }, next))
	}

	/** Asks `w`, which raised `f`, whether it repeats one of `threads`; null when it doesn't, or the question failed. */
	async function askRepeat(
		w: Worker,
		f: Finding,
		threads: Array<{ label: string; thread: DiscussionThread }>,
	): Promise<ReturnType<typeof parseRepeat>> {
		const batch = w.pkg?.batches.find((b) => b.excerpts.some((e) => e.id === f.excerptId))
		const excerpt = batch?.excerpts.find((e) => e.id === f.excerptId)?.text ?? null
		const labels = new Set(threads.map((t) => t.label))
		// The reviewer that raised it, never the helper: it judges the thread's claims and writes what is posted (issue #408).
		for (let attempt = 0; ; attempt++) {
			try {
				const response = await w.provider.review(
					buildRepeatRequest({
						finding: f,
						threads,
						excerpt,
						style: options.style ?? null,
						viewer: discussion?.viewer ?? null,
						comments: background.comments,
					}),
					controller.signal,
				)
				addUsage(response.usage, w)
				return parseRepeat(response.output, labels)
			} catch (error) {
				const e = asProviderError(error)
				if (controller.signal.aborted || e.kind === 'cancelled' || !e.retryAfter(attempt, options.maxAttempts)) return null
				await sleep(options.backoffMs(attempt, e), controller.signal)
			}
		}
	}

	/**
	 * Reviewers who answered a thread differently talk it out (issue #403): a finding raises a thread again where the
	 * answering reviewer agreed with the answer, there or by closing it from the conversation, or where another reviewer
	 * let the point go as a near miss that cites the thread. Each side reads the other's
	 * argument and the code, and holds or concedes, at most MAX_ROUNDS rounds (see FindingDebate). Over MAX_DEBATES, the
	 * rest are held for you as split. A finding the double-check found likely wrong has lost already.
	 */
	async function settleDisputes(): Promise<void> {
		if (overBudget || controller.signal.aborted || !open()) return
		const { labelOf } = sentThreads()
		const agreedIn = (id: string, f: Finding): { reply: string; memberId: string | null } | null => {
			const a = answers.get(id)
			if (a && a.stance === 'settled' && id !== CONVERSATION_THREAD) return a
			const closing = [...answers.values()].find((x) => x.closes.includes(id))
			if (closing) return closing
			const label = labelOf.get(id)
			for (const e of label ? (run.evaluation ?? []) : []) {
				if ((e.checkedBy ?? null) === (f.memberId ?? null)) continue
				const m = e.nearMisses.find((x) => [...x.note.matchAll(LABEL)].some(([, n]) => `T${n}` === label))
				if (m) return { reply: `Let it go as a near miss: ${m.note}`, memberId: e.checkedBy ?? null }
			}
			return null
		}
		const todo = run.findings.flatMap((f) => {
			const id = f.raisedBefore?.threadId
			if (!id || f.debate || !stands(f)) return []
			const agreement = agreedIn(id, f)
			const finder = workers.find((w) => w.id === (f.memberId ?? null))
			const agreer = agreement ? workers.find((w) => w.id === agreement.memberId) : undefined
			return agreement && finder && agreer ? [{ f, id, agreement, finder, agreer }] : []
		})
		if (!todo.length) return
		const queue = todo.slice(0, MAX_DEBATES)
		for (const x of todo.slice(MAX_DEBATES)) x.f.debate = { threadId: x.id, agreement: x.agreement.reply, outcome: 'split', turns: [] }
		if (todo.length > queue.length)
			notice(
				`${todo.length - queue.length} disagreement${todo.length - queue.length === 1 ? '' : 's'} between reviewers ${todo.length - queue.length === 1 ? 'was' : 'were'} held for you: at most ${MAX_DEBATES} are talked out per run.`,
			)
		stage('debate', `Settling ${queue.length} disagreement${queue.length === 1 ? '' : 's'} between reviewers`)
		emit()
		const threads = [
			...(discussion?.threads ?? []),
			...(discussion && conversationThread(discussion) ? [conversationThread(discussion)!] : []),
		]
		const next = async (): Promise<void> => {
			for (let x = queue.shift(); x && !controller.signal.aborted && !overBudget; x = queue.shift()) {
				const thread = threads.find((t) => t.id === x.id) ?? null
				const turns: Array<DebateTurn> = []
				for (let round = 1; ; round++) {
					const ask = (side: DebateTurn['side'], w: Worker) =>
						debateTurn(w, x.finder, {
							side,
							finding: x.f,
							agreement: x.agreement.reply,
							thread,
							turns: [...turns],
							viewer: discussion?.viewer ?? null,
							comments: background.comments,
						})
					const [mine, theirs] = await Promise.all([ask('finding', x.finder), ask('agreement', x.agreer)])
					if (controller.signal.aborted || !open()) return
					turns.push(mine, theirs)
					const outcome = roundOutcome(mine, theirs, round >= MAX_ROUNDS)
					if (outcome) {
						x.f.debate = { threadId: x.id, agreement: x.agreement.reply, outcome, turns }
						emit()
						break
					}
				}
			}
		}
		await Promise.all(Array.from({ length: Math.min(options.concurrency, queue.length) }, next))
	}

	/** One side's turn, with the change around the finding and the lookups a double-check gets. A failure holds. */
	async function debateTurn(
		w: Worker,
		raiser: Worker,
		c: Omit<Parameters<typeof buildDebateRequest>[0], 'excerpt' | 'tools'>,
	): Promise<DebateTurn> {
		const f = c.finding
		const batch = raiser.pkg?.batches.find((b) => b.excerpts.some((e) => e.id === f.excerptId))
		const excerpt = batch?.excerpts.find((e) => e.id === f.excerptId)?.text ?? null
		const turn = { side: c.side, memberId: w.id, model: w.provider.model }
		for (let attempt = 0; ; attempt++) {
			const draft = buildDebateRequest({ ...c, excerpt })
			const l = w.provider.limits
			const room = capacityChars(l.contextWindow, outputBudget(l), draft.instructions.length + toolChars) - draft.input.length
			const tools =
				lookups && input.tools && room >= 2000
					? lookupTools(
							w.id,
							lookupRoom(room),
							false, // no MCP tools: what it says may be posted in a thread
						)
					: undefined
			try {
				const response = await w.provider.review(buildDebateRequest({ ...c, excerpt, tools }), controller.signal)
				addUsage(response.usage, w)
				return { ...turn, ...parseDebate(response.output) }
			} catch (error) {
				const e = asProviderError(error)
				const failed = (why: string): DebateTurn => ({ ...turn, stance: 'holds', reason: `Could not answer: ${why}`, error: true })
				if (controller.signal.aborted || e.kind === 'cancelled') return failed('cancelled')
				if (!e.retryAfter(attempt, options.maxAttempts)) return failed(e.message)
				await sleep(options.backoffMs(attempt, e), controller.signal)
			} finally {
				if (tools && run.coverage.lookups && !controller.signal.aborted) addLookups(run.coverage.lookups, tools.log)
			}
		}
	}

	/**
	 * A finding that raises an earlier thread of this pull request again goes in that thread as a reply (issue #373),
	 * wherever the thread now sits: moved, outdated or resolved, it is still where that point was discussed (issue #403).
	 * Publishing reopens a resolved one, so the reply is seen. A thread on the pull request this one takes over is on
	 * another pull request: the finding stays a comment of its own that links back. The thread then gets nothing else
	 * from the reply step, so the same point is never made twice.
	 */
	function markReplies(): void {
		const threads = new Set((discussion?.threads ?? []).map((t) => t.id))
		for (const f of run.findings)
			if (f.raisedBefore && !f.mergedInto && !f.raisedBefore.original && threads.has(f.raisedBefore.threadId))
				f.replyTo = f.raisedBefore.threadId
	}

	/** The excerpt of the change under a thread's lines, from whichever member's requests had it, with its file's facts. */
	function excerptUnder(t: DiscussionThread): { excerpt: ContextExcerpt; facts: Array<ContextFact> } | null {
		const p = t.placed!
		for (const w of workers)
			for (const b of w.pkg?.batches ?? [])
				for (const e of b.excerpts) {
					if (e.file.key !== p.fileKey) continue
					const r = t.side === 'old' ? e.old : e.new
					const end = p.endLine ?? p.startLine
					if (p.startLine === null || (r && end !== null && r.start <= end && p.startLine <= r.end))
						return { excerpt: e, facts: b.facts.filter((x) => x.fileKeys?.includes(p.fileKey)) }
				}
		return null
	}

	async function checkBotThread(t: DiscussionThread, w: Worker): Promise<BotThreadCheck> {
		const bot = t.comments[0]?.author ?? null
		const failed = (why: string): BotThreadCheck => ({
			threadId: t.id,
			bot,
			verdict: 'unsure',
			reason: `Not checked: ${why}`,
			checked: [],
			model: w.provider.model,
			memberId: w.id,
			error: true,
		})
		const under = excerptUnder(t)
		for (let attempt = 0; ; attempt++) {
			const draft = buildBotClaimRequest(t, under?.excerpt.text ?? null, under?.facts ?? [], undefined)
			const l = w.provider.limits
			// The bot's claim is checked like a blocking finding: the full lookup budget, never more than the window has left.
			const room = capacityChars(l.contextWindow, outputBudget(l), draft.instructions.length + toolChars) - draft.input.length
			const tools = lookups && input.tools && room >= 2000 ? lookupTools(w.id, lookupRoom(room), external !== null) : undefined
			try {
				const response = await w.provider.review(
					buildBotClaimRequest(t, under?.excerpt.text ?? null, under?.facts ?? [], tools),
					controller.signal,
				)
				addUsage(response.usage, w)
				const v = parseVerification(response.output)
				const seen = new Seen().lines(tools?.log.seen ?? [])
				if (under) seen.excerpt(under.excerpt)
				const unread = unreadRefs([v.reason, ...v.checked], seen)
				return {
					threadId: t.id,
					bot,
					verdict: v.verdict,
					reason: v.reason,
					checked: v.checked,
					model: w.provider.model,
					memberId: w.id,
					...(unread.length ? { unread } : {}),
				}
			} catch (error) {
				const e = asProviderError(error)
				if (controller.signal.aborted || e.kind === 'cancelled') return failed('cancelled')
				if (!e.retryAfter(attempt, options.maxAttempts)) return failed(e.message)
				await sleep(options.backoffMs(attempt, e), controller.signal)
			} finally {
				if (tools && run.coverage.lookups && !controller.signal.aborted) addLookups(run.coverage.lookups, tools.log)
			}
		}
	}

	/** What people already said about a near miss's place: the labelled threads on its file or named in its note, and the PR's comments. */
	function saidAbout(excerpt: ContextExcerpt, note: string): { threads: Array<string>; comments: string } {
		const { labelOf } = sentThreads()
		const path = excerpt.file.newPath ?? excerpt.file.oldPath
		const named = new Set([...note.matchAll(LABEL)].map(([, n]) => `T${n}`))
		const threads = (discussion?.threads ?? []).flatMap((t) => {
			const label = labelOf.get(t.id)
			return label && (t.path === path || named.has(label)) ? [{ label, thread: t }] : []
		})
		return { threads: threadLines(threads, discussion?.viewer ?? null), comments: background.comments }
	}

	async function checkNearMiss(
		c: NearMissCandidate,
		excerpt: ContextExcerpt,
		facts: Array<ContextFact>,
		w: Worker,
		said: { threads: Array<string>; comments: string },
	): Promise<NearMissCheck> {
		const failed = (why: string): NearMissCheck => ({
			verdict: 'unsure',
			reason: `Not double-checked: ${why}`,
			checked: [],
			model: w.provider.model,
			memberId: w.id,
			findingId: null,
			error: true,
		})
		for (let attempt = 0; ; attempt++) {
			const draft = buildNearMissRequest(c, excerpt, facts, undefined, levels, said)
			const l = w.provider.limits
			// A risky file's decision is worth reading for: the full lookup budget, never more than the window has left.
			const room = capacityChars(l.contextWindow, outputBudget(l), draft.instructions.length + toolChars) - draft.input.length
			const tools = lookups && input.tools && room >= 2000 ? lookupTools(w.id, lookupRoom(room), external !== null) : undefined
			try {
				const response = await w.provider.review(buildNearMissRequest(c, excerpt, facts, tools, levels, said), controller.signal)
				addUsage(response.usage, w)
				const v = parseNearMissCheck(response.output, c, excerpt, input.comparison, run.id, levels)
				const where = `${excerpt.file.newPath ?? excerpt.file.key}:${c.miss.line}`
				if (v.rejected)
					run.rejected.push({ title: `Near miss at ${where}`, excerptId: excerpt.id, reason: `Near-miss check: ${v.rejected}` })
				let findingId: string | null = null
				if (v.finding) {
					const seen = new Seen().lines(tools?.log.seen ?? [])
					seen.excerpt(excerpt)
					const servers = mcpServers(tools?.log.external ?? [])
					const f = withUnread(
						withSupport({
							...markRepeat(v.finding),
							memberId: w.id,
							...(w === skeptic ? { bySkeptic: true } : {}),
							...(servers.length ? { external: servers } : {}),
						}),
						unreadRefs(findingTexts(v.finding), seen),
					)
					const dup = run.findings.find((e) => isDuplicate(e, f))
					const quoted = dup ? undefined : run.findings.find((e) => e.memberId !== f.memberId && sameQuote(e, f))
					if (quoted) samePairs.push({ earlier: quoted, f })
					if (dup) {
						if (w.id && dup.memberId !== w.id) dup.alsoBy = [...new Set([...(dup.alsoBy ?? []), w.id])]
						run.rejected.push({
							title: f.title,
							excerptId: f.excerptId,
							reason: `Same problem as "${dup.title}", found again when a near miss was double-checked`,
						})
						findingId = dup.id
					} else {
						const split = holdRepeats(run.findings, [f])
						run.findings.push(...split.kept, ...split.held)
						findingId = f.id
					}
				}
				return { verdict: v.verdict, reason: v.reason, checked: v.checked, model: w.provider.model, memberId: w.id, findingId }
			} catch (error) {
				const e = asProviderError(error)
				if (controller.signal.aborted || e.kind === 'cancelled') return failed('cancelled')
				if (!e.retryAfter(attempt, options.maxAttempts)) return failed(e.message)
				await sleep(options.backoffMs(attempt, e), controller.signal)
			} finally {
				if (tools && run.coverage.lookups && !controller.signal.aborted) addLookups(run.coverage.lookups, tools.log)
			}
		}
	}

	/**
	 * Who double-checks a finding `w` raised: another member that did not fail, on another maker's model if any (Opus
	 * checking Fable shares Fable's blind spots more than GPT does), else on a different model, else another member, else
	 * `w` itself (single model, retries). Within each, the largest context window first, for room to look things up.
	 * The model picked for second looks comes before all of them, unless it is the model that raised the finding: then
	 * it would be grading its own work, and the rest decides as if none were picked.
	 */
	function checkerFor(w: Worker): Worker {
		if (skeptic && w !== skeptic && skeptic.provider.model !== w.provider.model) return skeptic
		const modelOf = (x: Worker): string => `${x.member?.connectionId ?? ''}\u0000${x.provider.model}`
		const makerOf = (x: Worker): string => modelMaker(x.member?.provider ?? x.provider.id, x.provider.model)
		const others = workers.filter((x) => x !== w && !x.stopped && x.member?.status !== 'failed')
		const byWindow = (a: Worker, b: Worker): number => b.provider.limits.contextWindow - a.provider.limits.contextWindow
		const first = (list: Array<Worker>): Worker | undefined => [...list].sort(byWindow)[0]
		return (
			first(others.filter((x) => makerOf(x) !== makerOf(w))) ?? first(others.filter((x) => modelOf(x) !== modelOf(w))) ?? first(others) ?? w
		)
	}

	async function verifyOne(f: Finding, raiser: Worker, w: Worker): Promise<FindingVerification> {
		// The excerpt and facts come from the requests of the member that raised it; the checker may not have had that file.
		// The picked model has no requests of its own: its finding cites the excerpt of the reviewer whose near miss it was.
		const holder = raiser === skeptic ? workers.find((x) => x.id === (f.fromNearMiss?.memberId ?? null)) : raiser
		const batch = holder?.pkg?.batches.find((b) => b.excerpts.some((e) => e.id === f.excerptId))
		const excerpt = batch?.excerpts.find((e) => e.id === f.excerptId) ?? null
		const facts = (batch?.facts ?? []).filter((x) => x.fileKeys?.includes(f.anchor.fileKey))
		const failed = (why: string): FindingVerification => ({
			verdict: 'unsure',
			reason: `Not double-checked: ${why}`,
			level: null,
			checked: [],
			model: w.provider.model,
			memberId: w.id,
			error: true,
		})
		for (let attempt = 0; ; attempt++) {
			const draft = buildVerifyRequest(f, excerpt?.text ?? null, facts, undefined)
			const l = w.provider.limits
			// Lookups get the full budget: a blocking finding is worth reading for. Never more than the window has left.
			const room = capacityChars(l.contextWindow, outputBudget(l), draft.instructions.length + toolChars) - draft.input.length
			const tools = lookups && input.tools && room >= 2000 ? lookupTools(w.id, lookupRoom(room), external !== null) : undefined
			try {
				const response = await w.provider.review(buildVerifyRequest(f, excerpt?.text ?? null, facts, tools), controller.signal)
				addUsage(response.usage, w)
				const v = parseVerification(response.output)
				const seen = new Seen().lines(tools?.log.seen ?? [])
				if (excerpt) seen.excerpt(excerpt)
				return withUnread<FindingVerification>({ ...v, model: w.provider.model, memberId: w.id }, unreadRefs(verificationTexts(v), seen))
			} catch (error) {
				const e = asProviderError(error)
				if (controller.signal.aborted || e.kind === 'cancelled') return failed('cancelled')
				if (!e.retryAfter(attempt, options.maxAttempts)) return failed(e.message)
				await sleep(options.backoffMs(attempt, e), controller.signal)
			} finally {
				if (tools && run.coverage.lookups && !controller.signal.aborted) addLookups(run.coverage.lookups, tools.log)
			}
		}
	}

	/** The entry for `rule` as `w` checks it; single-model runs have one entry per rule, with no member. */
	function evaluationOf(rule: ReviewRule, w: Worker): RuleEvaluation {
		return run.evaluation!.find((e) => e.rule === rule && (e.checkedBy ?? null) === w.id)!
	}

	/**
	 * Books a retried request. Its error is replaced by the newest one, and it only counts as done once every rule of
	 * its reviewer has been answered for it; until then the earlier error stays.
	 */
	function settleRetried(index: number, w: Worker, error: string | null): void {
		const label = `${w.role ? `${w.role}: ` : ''}Request ${index + 1}: `
		const at = run.errors.findIndex((e) => e.startsWith(label))
		if (error) {
			if (at >= 0) run.errors[at] = label + error
			else {
				run.errors.push(label + error)
				run.coverage.batchesFailed++
				if (w.member) w.member.requestsFailed++
			}
			if (w.member) w.member.error = error
			return
		}
		const owned = run.evaluation!.filter((e) => (e.checkedBy ?? null) === w.id)
		if (!owned.every((e) => e.answered?.includes(index))) return
		run.coverage.batchesDone++
		if (w.member) w.member.requestsDone++
		if (at >= 0) {
			run.errors.splice(at, 1)
			run.coverage.batchesFailed--
			if (w.member) w.member.requestsFailed--
		}
		if (w.member && w.member.requestsFailed === 0) w.member.error = null
	}

	function notice(text: string): void {
		if (!run.notices!.includes(text)) run.notices!.push(text)
	}

	/**
	 * Some local servers silently drop the start of a prompt that exceeds their context window. If the endpoint
	 * reports far fewer input tokens than we sent, treat the batch as not reviewed rather than trusting it.
	 */
	function checkTruncation(batch: ContextPackage['batches'][number], reportedInput: number | null, w: Worker): void {
		if (reportedInput === null || reportedInput <= 0) return
		const sentChars = batch.chars + w.instructions.length + background.chars + (w.imagesRejected ? 0 : imageChars)
		const minExpected = Math.floor(sentChars / (CHARS_PER_TOKEN * 3)) // generous: 9 chars/token is already implausible
		if (sentChars > 4000 && reportedInput < minExpected) {
			throw new ProviderError(
				'context-exceeded',
				`The endpoint reported ${reportedInput.toLocaleString()} input tokens for about ${Math.round(sentChars / CHARS_PER_TOKEN).toLocaleString()} sent; it probably truncated the request to fit its context window. Set the correct context window for this connection.`,
			)
		}
	}

	function markRepeat(f: Finding): Finding {
		const earlier = input.previousFindings.find((p) => findingKey(p) === findingKey(f) || isDuplicate(p, f))
		return earlier ? { ...f, repeatOf: earlier.id } : f
	}

	function addUsage(u: AiUsage | null, w: Worker): void {
		// A request that reported no usage still cost something: the cost becomes a lower bound.
		const price = w.provider.price ?? null
		run.cost = addCost(run.cost ?? null, u, price)
		if (w.member) w.member.cost = addCost(w.member.cost ?? null, u, price)
		const budget = options.budget
		if (budget && !overBudget && run.cost.usd - costBefore >= budget.usd) {
			overBudget = budget.reason
			for (const x of workers) x.stopped = true
			notice(`${budget.reason}, so no more requests were sent. Requests already under way were finished.`)
		}
		if (!u) return
		const targets = [(run.usage ??= emptyUsage()), ...(w.member ? [(w.member.usage ??= emptyUsage())] : [])]
		for (const t of targets) {
			t.inputTokens += u.inputTokens
			t.cachedInputTokens += u.cachedInputTokens
			if (u.cacheWriteTokens) t.cacheWriteTokens = (t.cacheWriteTokens ?? 0) + u.cacheWriteTokens
			t.outputTokens += u.outputTokens
			t.reasoningTokens += u.reasoningTokens
			t.totalTokens += u.totalTokens || u.inputTokens + u.outputTokens
		}
	}

	/** A file split across batches is 'reviewed' only once every batch that carries it succeeded. */
	function setBatchFiles(keys: Array<string>, index: number, state: 'reviewed' | 'failed', reason: string | null, w: Worker): void {
		for (const key of keys) {
			const cov = run.coverage.files.find((f) => f.fileKey === key)
			if (!cov) continue
			const slots = workers.flatMap((x) => (x.pkg?.batches ?? []).filter((b) => b.fileKeys.includes(key)).map((b) => `${b.index}:${x.id}`))
			const results = (fileResults[key] ??= {})
			results[`${index}:${w.id}`] = state
			const values = slots.map((k) => results[k])
			if (values.includes('failed')) {
				cov.state = values.includes('reviewed') ? 'partial' : 'failed'
				cov.reason = reason ?? cov.reason
			} else if (values.every((v) => v === 'reviewed')) {
				const partlySkipped = run.coverage.skippedRanges.some((r) => r.fileKey === key)
				cov.state = partlySkipped ? 'partial' : 'reviewed'
				if (partlySkipped) cov.reason = run.coverage.skippedRanges.find((r) => r.fileKey === key)?.reason ?? cov.reason
			}
		}
	}
	const fileResults: Record<string, Record<string, 'reviewed' | 'failed'>> = {}

	function finish(pkg: ContextPackage | null): AiRun {
		if (retry) return finishRetry(pkg)
		const cancelled = run.status === 'cancelled'
		if (cancelled) lateOpen = false
		for (const w of workers)
			if (w.member?.status === 'running' && !(lateOpen && w.late)) w.member.status = cancelled ? 'cancelled' : 'failed'
		for (const f of run.coverage.files) {
			if (f.state === 'pending' && awaitsLate(f.fileKey)) continue // a member the run does not wait for is still on it
			if (f.state === 'pending' && overBudget && !cancelled) {
				// Some of its requests were answered before the budget ran out.
				f.state = Object.values(fileResults[f.fileKey] ?? {}).includes('reviewed') ? 'partial' : 'skipped'
				f.reason = `${overBudget} before this file was ${f.state === 'partial' ? 'fully ' : ''}reviewed`
			} else if (f.state === 'pending') {
				f.state = cancelled ? 'cancelled' : 'failed'
				f.reason = cancelled ? 'Cancelled before this file was reviewed' : (f.reason ?? 'Not reviewed')
			}
		}
		// Carried results are added last, so this run's own findings are never grouped with them or counted against its limits.
		if (input.carried) {
			run.coverage.files.push(...input.carried.files.filter((f) => !run.coverage.files.some((x) => x.fileKey === f.fileKey)))
			run.findings.push(...input.carried.findings.map((f) => ({ ...f, runId: run.id })))
		}
		if (!cancelled) run.status = settledStatus(pkg)
		traceHistory()
		if (evidence && pkg) run.ciUncovered = uncoveredCi(run.findings, evidence)
		stage('finished', `${finishedText(run)}${lateOpen ? ', while the reviewers it did not wait for go on' : ''}`)
		run.finishedAt = now()
		settled = !lateOpen
		onUpdate(structuredClone(run))
		if (settled) settle(structuredClone(run))
		return structuredClone(run)
	}

	/** Whether a member the run does not wait for still has a request carrying this file. */
	function awaitsLate(key: string): boolean {
		return (
			lateOpen &&
			workers.some(
				(w) =>
					w.late &&
					w.member?.status === 'running' &&
					w.pkg?.batches.some((b) => b.fileKeys.includes(key) && !fileResults[key]?.[`${b.index}:${w.id}`]),
			)
		)
	}

	/** The run's status from the files it waited for; what a member it did not wait for left undone never counts against it. */
	function settledStatus(pkg: ContextPackage | null): AiRun['status'] {
		const files = run.coverage.files.filter((f) => !(f.state === 'pending' && awaitsLate(f.fileKey)))
		return overallStatus(
			files,
			pkg,
			run.errors.filter((e) => !lateErrors.has(e)),
		)
	}

	/**
	 * Once the members the run did not wait for are done: their blocking findings and near misses are double-checked like
	 * the rest (grouping is not run again: it could fold findings someone already acted on), their files settle, and the
	 * run keeps the status it finished with, unless they completed what it lacked.
	 */
	async function finishLate(pkg: ContextPackage | null): Promise<void> {
		try {
			await checkNearMisses()
			await checkSameCause()
			await linkRepeats()
			await checkQuestions()
			await verifyBlocking()
			await settleDisputes()
			markReplies()
			buildReplies()
		} catch (e) {
			notice(`The late findings could not be double-checked: ${e instanceof Error ? e.message : String(e)}`)
		}
		const stopped = controller.signal.aborted
		lateOpen = false
		for (const f of run.coverage.files)
			if (f.state === 'pending') {
				f.state = stopped ? 'cancelled' : 'failed'
				f.reason = stopped ? 'Stopped before this file was reviewed' : (f.reason ?? 'Not reviewed')
			}
		const status = settledStatus(pkg)
		// Late answers can complete a run that finished partial; a late failure never makes it worse.
		if (run.status === 'partial' && status === 'completed') run.status = status
		traceHistory()
		if (evidence && pkg) run.ciUncovered = uncoveredCi(run.findings, evidence)
		stage('late-finished', `The reviewers it did not wait for are done: ${finishedText(run).toLowerCase()}`)
		settled = true
		onUpdate(structuredClone(run))
		settle(structuredClone(run))
	}

	/** A run that reviewed nothing says nothing about what was fixed. */
	function traceHistory(): void {
		if (!input.history || (run.status !== 'completed' && run.status !== 'partial')) return
		const traced = traceFindings(run, input.history, sameAsEarlier)
		run.findings = traced.findings
		run.history = traced.history
	}

	/** File coverage follows the rules: a file is reviewed once every rule was answered for every request carrying it. */
	function finishRetry(pkg: ContextPackage | null): AiRun {
		if (pkg) {
			for (const f of run.coverage.files) {
				// Each rule is answered in its own reviewer's requests; a rule whose reviewer was not given the file has no slot.
				const shared = legacySupplied(run)
				const slots = run.evaluation!.flatMap((e) => {
					const owner = e.checkedBy ?? null
					const mine = run.coverage.supplied.filter((s) => s.fileKey === f.fileKey && (shared || (s.memberId ?? null) === owner))
					return [...new Set(mine.map((s) => s.batch))].map((b) => e.answered?.includes(b) ?? false)
				})
				if (!slots.length) continue
				const skipped = run.coverage.skippedRanges.find((r) => r.fileKey === f.fileKey)
				if (slots.every(Boolean)) {
					f.state = skipped ? 'partial' : 'reviewed'
					f.reason = skipped?.reason ?? null
				} else if (slots.some(Boolean)) f.state = 'partial'
			}
		}
		for (const m of new Set(workers.flatMap((w) => (w.member ? [w.member] : []))))
			m.status = m.requestsDone === 0 && m.requestsTotal > 0 ? 'failed' : 'completed'
		// A retry that could not rebuild the requests leaves the run's status as it was.
		run.status = pkg ? overallStatus(run.coverage.files, pkg, run.errors) : retry!.run.status
		run.retrying = null
		traceHistory()
		if (evidence && pkg) run.ciUncovered = uncoveredCi(run.findings, evidence)
		stage('finished', `Retry: ${finishedText(run).toLowerCase()}`)
		run.finishedAt = now()
		settled = true
		onUpdate(structuredClone(run))
		return structuredClone(run)
	}

	emit()
	// A run that fails or is cancelled before it finishes settles with it.
	void done.then(
		(r) => !lateOpen && settle(r),
		() => settle(structuredClone(run)),
	)
	return { run: structuredClone(run), cancel, done, settled: settledLate }
}

/** How the run ended, for the journey's last waypoint: "Finished · 4 findings, 1 blocking". */
function finishedText(run: AiRun): string {
	const how = { running: 'Finished', completed: 'Finished', partial: 'Finished with gaps', failed: 'Failed', cancelled: 'Stopped' }[
		run.status
	]
	const listed = run.findings.filter((f) => !f.heldBack && !f.mergedInto)
	const blocking = listed.filter((f) => f.severity === 'blocking').length
	if (!listed.length) return run.status === 'completed' ? `${how} · nothing found` : how
	return `${how} · ${listed.length} finding${listed.length === 1 ? '' : 's'}${blocking ? `, ${blocking} blocking` : ''}`
}

/** The first non-empty line of a comment, short enough for one line of the journey. */
function firstLine(text: string): string {
	const line =
		text
			.split('\n')
			.find((l) => l.trim())
			?.trim() ?? ''
	return line.length > 120 ? `${line.slice(0, 119)}…` : line
}

/** A team run from before members got their own requests: one shared set, so supplied excerpts name no member. */
function legacySupplied(run: AiRun): boolean {
	return !!run.team && !run.coverage.supplied.some((s) => s.memberId)
}

function asProviderError(error: unknown): ProviderError {
	return error instanceof ProviderError
		? error
		: error instanceof InvalidOutputError
			? new ProviderError('invalid-output', error.message)
			: new ProviderError('network', redactSecrets(error instanceof Error ? error.message : String(error)))
}

function retryLabel(rules: Array<ReviewRule>): string {
	return `Retry of ${rules.join(', ')}: `
}

/** The rules a retry error was about, from its label. */
function retryLabelRules(error: string): Array<string> {
	return /^Retry of ([^:]+): /.exec(error)?.[1].split(', ') ?? []
}

/** The run, running again: per-rule request indexes are filled in for older runs, and the rules' last retry errors are dropped. */
function reopen(previous: AiRun, rules: Array<ReviewRule>): AiRun {
	const run = structuredClone(previous)
	run.status = 'running'
	run.retrying = rules
	run.finishedAt = null
	run.errors = run.errors.filter((e) => !retryLabelRules(e).some((r) => rules.includes(r as ReviewRule)))
	for (const e of run.evaluation ?? []) e.answered ??= answeredRequests(previous, e) ?? undefined
	return run
}

/**
 * One worker per owning reviewer and set of missed rules: a request is sent once, asking only about the retried rules
 * it did not answer, so a rule it did answer is not counted twice.
 */
function retryWorkers(
	run: AiRun,
	rules: Array<ReviewRule>,
	providers: ReadonlyMap<string | null, ReviewProvider>,
	lookups: boolean,
	style: string | null,
): Array<Worker> {
	// Every member that checks a retried rule asks it again, on its own requests that missed it.
	const evaluations = REVIEW_RULES.filter((r) => rules.includes(r)).flatMap((r) => run.evaluation!.filter((e) => e.rule === r))
	const workers: Array<Worker> = []
	for (const owner of [...new Set(evaluations.map((e) => e.checkedBy ?? null))]) {
		const member = owner ? (run.team?.members.find((m) => m.id === owner) ?? null) : null
		const mine = evaluations.filter((e) => (e.checkedBy ?? null) === owner)
		const groups = new Map<string, { rules: Array<ReviewRule>; batches: Array<number> }>()
		for (let i = 0; i < (member ? member.requestsTotal : run.coverage.batchesTotal); i++) {
			const missed = mine.filter((e) => !e.answered?.includes(i)).map((e) => e.rule as ReviewRule)
			if (!missed.length) continue
			const group = groups.get(missed.join()) ?? { rules: missed, batches: [] }
			group.batches.push(i)
			groups.set(missed.join(), group)
		}
		// A member that checks a shared rule everywhere already has nothing to ask.
		if (!groups.size) continue
		const provider = providers.get(owner)
		if (!provider) throw new Error(`No reviewer was given for ${member?.role ?? 'this run'}.`)
		if (member) member.status = 'running'
		for (const g of groups.values())
			workers.push({
				id: member?.id ?? null,
				role: member?.role ?? null,
				provider,
				rules: g.rules,
				instructions: instructionsFor(
					g.rules,
					member?.role ?? null,
					levelsOf(run),
					lookups,
					(member ? member.persona : run.persona) ?? null,
					style,
				),
				member,
				stopped: false,
				retryBatches: g.batches,
			})
	}
	return workers
}

/**
 * Indexes of the requests whose answer covered a rule. Runs recorded before `answered` existed are reconstructed from
 * their per-request errors; null when that does not add up (e.g. a cancelled run that had answers).
 */
export function answeredRequests(run: AiRun, e: RuleEvaluation): Array<number> | null {
	if (e.answered) return e.answered
	if (e.requests === 0) return []
	if (run.status === 'cancelled' || run.status === 'running') return null
	const m = e.checkedBy ? run.team?.members.find((x) => x.id === e.checkedBy) : undefined
	const total = m ? m.requestsTotal : run.coverage.batchesTotal
	const prefix = m ? `${m.role}: ` : ''
	const failed = new Set(
		run.errors.flatMap((x) => {
			const hit = x.startsWith(prefix) ? /^Request (\d+): /.exec(x.slice(prefix.length)) : null
			return hit ? [Number(hit[1]) - 1] : []
		}),
	)
	const answered = Array.from({ length: total }, (_, i) => i).filter((i) => !failed.has(i))
	return answered.length === e.requests ? answered : null
}

/** completed = every reviewable file in scope was fully reviewed (or carried); partial = some were; failed = none were. */
export function overallStatus(files: Array<FileCoverage>, pkg: ContextPackage | null, errors: Array<string>): AiRun['status'] {
	if (!pkg) return 'failed'
	const reviewable = files.filter((f) => f.state !== 'not-reviewable')
	const reviewed = reviewable.filter((f) => f.state === 'reviewed' || f.state === 'carried' || f.state === 'partial')
	if (reviewable.length === 0) return errors.length ? 'failed' : 'completed'
	if (reviewed.length === 0) return 'failed'
	return reviewable.every((f) => f.state === 'reviewed' || f.state === 'carried') && errors.length === 0 ? 'completed' : 'partial'
}

function emptyUsage(): AiUsage {
	return { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const t = setTimeout(done, ms)
		function done(): void {
			signal.removeEventListener('abort', done)
			clearTimeout(t)
			resolve()
		}
		signal.addEventListener('abort', done, { once: true })
	})
}

/** The levels a run was allowed to use; runs before configurable levels had the first three. */
export function levelsOf(run: AiRun): Array<FindingLevel> {
	return run.levels ?? ['blocking', 'should_fix', 'pre_existing']
}
