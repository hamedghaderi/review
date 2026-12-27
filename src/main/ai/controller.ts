import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import {
	BUGS_ONLY_RULES,
	DEFAULT_TEAM_ROLES,
	MAX_PARALLEL_RUNS,
	type AiRun,
	type ChangeConclusion,
	type MergeScorePart,
	type FixLevel,
	type MergeVerdict,
	type ChangeExplanation,
	type AiScope,
	type Anchor,
	type CarriedRun,
	type CodeMessage,
	type CodeQuestion,
	type Comparison,
	type FileLinesResult,
	type DiscussionComment,
	type DiscussionThread,
	type FindingMessage,
	type FindingVerification,
	type FindingReproducer,
	type GoneFinding,
	type Finding,
	type ModelSelection,
	type AiTextFeature,
	type PatchResult,
	type ReviewerChoice,
	type ReviewRule,
	type ReviewTeam,
	type PastDecision,
	type ReviewerNote,
	type CirclingFile,
	type EarlierLimitations,
	type ReviewContext,
	type FindingLevel,
	type UsageKind,
	type PricedModel,
	type ReviewLimits,
	type RunEstimate,
	type ReviewEvent,
	type SummaryRewrite,
	type ConsistencyReport,
	type ConsistencyRow,
	type ConsistencyVerdict,
	type AuthorReplyKind,
	type CommitCheck,
	type CommitCheckEstimate,
	type RunBeat,
	REVIEW_RULES,
	runMembers,
} from '../../shared/types.ts'
import { buildMergeFixRequest, parseMergeFix, type MergeFixInput } from './mergeFix.ts'
import {
	buildCommitCheckRequest,
	COMMIT_CHECK_INSTRUCTIONS,
	MAX_COMMIT_CHECK_CHARS,
	parseCommitCheck,
	type CommitCheckInput,
} from './commitCheck.ts'
import { CHARS_PER_TOKEN } from './context.ts'
import type { PersonaId } from '../../shared/personas.ts'
import { AppFail } from '../git.ts'
import type { ReviewStore } from '../store.ts'
import type { RunConfig } from './connections.ts'
import type { ContextFact, FileSource } from './context.ts'
import type { RelatedResult } from './related.ts'
import type { FactsResult } from './facts.ts'
import type { ExternalTools, LookupBudget, ReviewTools, SeenLines } from './lookup.ts'
import { DEFAULT_LEVELS, instructionsFor, PROMPT_VERSION } from './prompt.ts'
import { estimateRun, type EstimateReviewer } from './estimate.ts'
import type { ReviewerPrint } from './incremental.ts'
import type { Baseline } from './history.ts'
import { askInput, buildAskRequest, codeAround, MAX_QUESTION_CHARS, MAX_THREAD_MESSAGES, parseAnswer, seenAround } from './ask.ts'
import { Seen, unreadRefs, verificationTexts, withUnread } from './citations.ts'
import { buildVerifyRequest, parseVerification } from './verify.ts'
import { consistencyFindings, placeOf, summarize, variantRequest, VARIANTS } from './consistency.ts'
import { buildReproducerRequest, parseReproducer } from './reproduce.ts'
import { capacityChars } from './context.ts'
import { LOOKUP_RESERVE, lookupRoom, TOOL_DEFINITIONS } from './lookup.ts'
import { outputBudget, type ModelLimits } from './provider.ts'
import {
	buildConclusionRequest,
	conclusionInstructions,
	MAX_CONCLUSION_CHARS,
	MAX_CONCLUSION_QUESTION_CHARS,
	MAX_CONCLUSION_MESSAGES,
	parseConclusion,
} from './conclusion.ts'
import { buildExplainRequest, MAX_CODE_MESSAGES, MAX_CODE_QUESTION_CHARS, parseExplain } from './explain.ts'
import { buildOverviewRequest, MAX_OVERVIEW_CHARS, OVERVIEW_INSTRUCTIONS, parseOverview } from './overview.ts'
import { type Background, buildBackground } from './background.ts'
import { buildReplyRequest, parseReply, withoutBotMentions } from './reply.ts'
import { buildStyleRequest, parseStyle, type StyleExamples } from './style.ts'
import { buildSummaryRequest, parseSummary } from './summary.ts'
import { buildAuthorAskRequest, parseAuthorAsk } from './authorAsk.ts'
import { buildAuthorReplyRequest, parseAuthorReply } from './authorReply.ts'
import { buildRewriteRequest, findCitations, parseRewrite, resolveCitations, rewriteInput, type HeadFiles } from './rewrite.ts'
import type { ProviderRequest, RequestImage } from './provider.ts'
import type { UsageLog } from './usage.ts'
import type { BudgetCheck } from './budget.ts'
import { buildNoteDraftRequest, parseNoteDraft, type DraftGroup, type DraftInput } from './noteDraft.ts'
import { Slots } from './cliGate.ts'
import { answeredRequests, defaultBackoff, settlesBy, startRun, type RunHandle, type RunInput, type RunnerOptions } from './runner.ts'
import { recordAiText } from './aiText.ts'

/** Who wrote a text, for the AI-text counts in Outcomes (issue #289). */
function textBy(feature: AiTextFeature, config: RunConfig, selection: ModelSelection) {
	return { feature, connectionId: config.connectionId, connectionLabel: config.connectionLabel, model: selection.modelId }
}

/** Resolves a model selection into a fixed run configuration (adapter + captured credential). */
export type RunConfigSource = (selection: ModelSelection) => Promise<RunConfig>
export type TeamSource = (teamId: string) => ReviewTeam
/** A model's limits and price as a run would use them, and the review limits; read without the credential. */
export interface ModelSource {
	info(selection: ModelSelection): { limits: ModelLimits; price: PricedModel | null } | null
	limits(): ReviewLimits
	label(connectionId: string): string
}
/** Where a run on these connections stands against the budgets (see checkBudget). */
export interface BudgetSource {
	check(connections: Array<{ id: string; label: string }>, ignoreCaps?: boolean): BudgetCheck
	active(): boolean // any budget is set
}

export interface ComparisonAccess {
	comparison: Comparison
	loadPatch(fileKey: string): Promise<PatchResult>
	loadFileLines(fileKey: string): Promise<FileLinesResult>
	findRelated?(sources: Array<FileSource>, signal: AbortSignal): Promise<RelatedResult>
	/** What landed on the base branch since the PR branched that touches its files or `used` (see RunInput.loadDrift). */
	loadDrift?(used: Array<string>, signal: AbortSignal): Promise<ContextFact | null>
	/** Other open PRs into the same base changing the same files, with their descriptions and diffs (issue #304). */
	loadOverlap?(signal: AbortSignal): Promise<{ title: string; text: string } | null>
	/** The data merge score the conclusion's AI score starts from (issue #328). */
	loadMergeData?(signal: AbortSignal): Promise<{ score: number; parts: Array<MergeScorePart> }>
	loadFacts?(sources: Array<FileSource>, signal: AbortSignal): Promise<FactsResult>
	/** Linked issues and the PR conversation; absent for branch reviews. */
	loadBackground?: RunInput['loadBackground']
	/** The change's commit messages, oldest first. */
	commits?(): Promise<Array<{ sha: string; subject: string; body: string }>>
	/** Files at the head commit, for checking the references in a summary you wrote (issue #191). */
	headFiles?: HeadFiles
	/** The notes and files you gave the reviewer for this review, as saved when the run starts. */
	reviewContext?(): ReviewContext | null
	/** The images in that context, read from disk when the run starts. */
	contextImages?(): Promise<Array<RequestImage>>
	/** Existing tests that import a changed file, at the head commit, to write a new test in their style. */
	testExamples?(fileKey: string): Promise<Array<{ path: string; text: string }>>
	/** Findings the reviewer dismissed on earlier runs of this pull request or branch, newest first. */
	pastDecisions?(): Array<PastDecision>
	/** Per path, the findings on this repository's other changes that held up (issue #467). */
	fileRecords?(): Map<string, number>
	/** Your reviewer notes for this repository that are on (issue #278). */
	reviewerNotes?(): Array<ReviewerNote>
	/** What the newest finished run of this pull request or branch could not settle. */
	earlierLimitations?(): EarlierLimitations | null
	/** Files earlier runs of this pull request or branch kept finding new problems in, in code the base does not have. */
	circling?(): Promise<Array<CirclingFile>>
	/** The newest finished run on an earlier snapshot of this pull request or branch, moved here; `pinned`: that run instead. */
	findingBaseline?(pinned: CarriedRun | null): Promise<Baseline | null>
	/** Read-only lookups in the comparison's two commits, for one review request, plus the run's MCP tools if any. */
	tools?(budget: LookupBudget, external?: ExternalTools | null): ReviewTools
	/** Connects the enabled MCP servers for one run; null when none is enabled. */
	openExternal?(signal: AbortSignal): Promise<ExternalTools | null>
}

const MAX_RUNS_PER_REVIEW = 50
const MAX_EARLIER_CHECKS = 5 // checks a finding keeps after Verify replaces them

type Active = { handle: RunHandle; repoId: string; reviewId: string; connectionIds: Array<string> }

/**
 * Owns the AI runs: one per review, up to MAX_PARALLEL_RUNS at once, the rest queued. Every update is persisted against
 * the run's own review, so results can never land in a different comparison. Opening other reviews leaves runs going.
 */
export class AiController {
	// By review id. `background`: an automatic review's label ("owner/name#12").
	private active = new Map<string, Active & { background: string | null }>()
	// By review id: a finished run whose members it did not wait for are still reviewing. It doesn't hold the next run on
	// its review back: starting one stops them, since a new run is usually on newer commits.
	private lingering = new Map<string, Active>()
	private slots = new Slots(MAX_PARALLEL_RUNS)
	private teams: TeamSource | null = null
	private helper: (() => ModelSelection | null) | null = null // the helper model setting (issue #408)
	private checker: (() => ModelSelection | null) | null = null // the model picked for every second look (the Skeptic)
	private levels: (() => Array<FindingLevel>) | null = null
	private usage: UsageLog | null = null
	private models: ModelSource | null = null
	private budget: BudgetSource | null = null
	private onDemandBusy = new Set<string>() // "verify:", "test:" and "check:<finding id>" requests under way
	private starting = new Set<string>() // review ids
	private cleared = new Set<string>() // runs whose findings you cleared: a late answer must not store them again
	private store: ReviewStore
	private resolveRun: RunConfigSource
	private concurrency: number
	private notify: (run: AiRun) => void
	private notifyBeat: (runId: string, beat: RunBeat) => void

	constructor(
		store: ReviewStore,
		resolveRun: RunConfigSource,
		notify: (run: AiRun) => void,
		options: { concurrency?: number; onBeat?: (runId: string, beat: RunBeat) => void } = {},
	) {
		this.store = store
		this.resolveRun = resolveRun
		this.notify = notify
		this.notifyBeat = options.onBeat ?? (() => {})
		this.concurrency = options.concurrency ?? 2
	}

	/** Runs still marked running were interrupted by a crash or forced quit; record that instead of leaving them open. */
	recoverInterrupted(): Promise<void> {
		return this.store.update((d) => {
			for (const repo of Object.values(d.repos)) {
				for (const runs of Object.values(repo.aiRuns ?? {})) {
					for (const run of runs) {
						if (run.status !== 'running') continue
						run.status = 'cancelled'
						delete run.queued
						run.finishedAt ??= new Date().toISOString()
						run.errors.push('Interrupted: the app closed while this review was running')
						for (const f of run.coverage.files) {
							if (f.state === 'pending') {
								f.state = 'cancelled'
								f.reason = 'Interrupted before this file was reviewed'
							}
						}
					}
				}
			}
		})
	}

	attachTeams(teams: TeamSource): void {
		this.teams = teams
	}

	attachChecker(checker: () => ModelSelection | null): void {
		this.checker = checker
	}

	attachHelper(helper: () => ModelSelection | null): void {
		this.helper = helper
	}

	attachLevels(levels: () => Array<FindingLevel>): void {
		this.levels = levels
	}

	attachUsage(usage: UsageLog): void {
		this.usage = usage
	}

	attachModels(models: ModelSource): void {
		this.models = models
	}

	attachBudget(budget: BudgetSource): void {
		this.budget = budget
	}

	/**
	 * What a run with `choice` over `scope` would send and cost, from its requests packed as the run packs them. Reads
	 * only the diff and the files it changes: no related code, CI results, conversation or credentials.
	 */
	async estimate(
		access: ComparisonAccess,
		scope: AiScope,
		choice: ReviewerChoice,
		carried: ReadonlySet<string> = new Set(),
	): Promise<RunEstimate> {
		if (!this.models) throw new AppFail('ai-unavailable', 'AI review is not available.')
		const levels = this.levels?.() ?? DEFAULT_LEVELS
		const members: Array<{
			role: string | null
			rules: ReadonlyArray<ReviewRule> | null
			persona: PersonaId | null
			selection: ModelSelection
		}> =
			choice.kind === 'model'
				? ((roles) =>
						roles.length
							? roles.map((r) => ({ role: r.role, rules: r.rules, persona: choice.persona ?? null, selection: choice.selection }))
							: [{ role: null, rules: null, persona: choice.persona ?? null, selection: choice.selection }])(passRoles(choice))
				: (this.teams ? runMembers(this.teams(choice.teamId)) : []).map((m) => ({
						role: m.role,
						rules: m.rules,
						persona: m.persona ?? null,
						selection: { connectionId: m.connectionId, modelId: m.modelId },
					}))
		const limits = this.models.limits()
		const reviewers: Array<EstimateReviewer> = []
		for (const m of members) {
			const info = this.models.info(m.selection)
			if (!info) throw new AppFail('ai-unavailable', `${m.role ? `${m.role}: ` : ''}“${m.selection.modelId}” is not offered any more.`)
			reviewers.push({
				role: m.role,
				model: m.selection.modelId,
				// A focused pass or team member gets only the files its rules apply to; one model gets them all.
				rules: m.role ? m.rules : null,
				limits: info.limits,
				price: info.price,
				instructionChars: instructionsFor(m.role ? m.rules : null, m.role, levels, limits.lookups !== false, m.persona, this.styleText())
					.length,
			})
		}
		const keys =
			scope.kind === 'file' ? [scope.fileKey] : scope.kind === 'files' ? scope.fileKeys : access.comparison.files.map((f) => f.key)
		const estimate = estimateRun(access.comparison, await loadSources(access, keys), limits, reviewers, carried, access.fileRecords?.())
		const connections = [...new Map(members.map((m) => [m.selection.connectionId, m.selection])).keys()].map((id) => ({
			id,
			label: this.models!.label(id),
		}))
		// Budgets can only count what has a price; with one set, say which models they can't limit.
		const unbudgeted = this.budget?.active() ? [...new Set(reviewers.filter((r) => !r.price).map((r) => r.model))] : []
		return { ...estimate, over: this.budget?.check(connections).over ?? [], unbudgeted }
	}

	/** A fixed configuration whose provider books every response to the usage history. */
	private async configFor(selection: ModelSelection, kind: UsageKind, repoId: string | null): Promise<RunConfig> {
		const config = await this.resolveRun(selection)
		if (!this.usage) return config
		const repo = repoId === null ? undefined : this.store.read().repos[repoId]
		const ctx = {
			kind,
			repoId,
			repo: repo?.githubResolved ?? (repo ? basename(repo.root) : null),
			connectionId: config.connectionId,
			connection: config.connectionLabel,
		}
		return { ...config, provider: this.usage.meter(config.provider, ctx) }
	}

	/**
	 * Who would review with `choice`, without resolving credentials, to tell whether an earlier run's results can be
	 * carried into it. Null when the choice can't be used (the team is gone).
	 */
	reviewerPrint(choice: ReviewerChoice): ReviewerPrint | null {
		const levels = this.levels?.() ?? DEFAULT_LEVELS
		const l = this.models?.limits()
		const depth = l ? { relatedCode: l.relatedCode !== false, lookups: l.lookups !== false, verify: l.verify !== false } : null
		if (choice.kind === 'model') {
			const { connectionId, modelId } = choice.selection
			const persona = choice.persona ?? null
			const roles = passRoles(choice)
			return {
				promptVersion: PROMPT_VERSION,
				levels,
				depth,
				workers: roles.length
					? roles.map((r) => ({ connectionId, model: modelId, persona, rules: [...r.rules] }))
					: [{ connectionId, model: modelId, persona, rules: [...REVIEW_RULES] }],
			}
		}
		let team: ReviewTeam
		try {
			if (!this.teams) return null
			team = this.teams(choice.teamId)
		} catch {
			return null
		}
		return {
			promptVersion: PROMPT_VERSION,
			levels,
			depth,
			workers: runMembers(team).map((m) => ({
				connectionId: m.connectionId,
				model: m.modelId,
				persona: m.persona ?? null,
				rules: m.rules,
			})),
		}
	}

	runsFor(repoId: string, reviewId: string): Array<AiRun> {
		return this.store.read().repos[repoId]?.aiRuns?.[reviewId] ?? []
	}

	/** Whether a run on this review is starting or running, so an automatic review can wait for its turn. */
	busy(reviewId: string): boolean {
		return this.active.has(reviewId) || this.starting.has(reviewId)
	}

	private assertIdle(reviewId: string): void {
		const background = this.active.get(reviewId)?.background
		if (background)
			throw new AppFail(
				'ai-busy',
				`An automatic review of ${background} is running. Try again when it finishes, or cancel it from that review.`,
			)
		if (this.busy(reviewId)) throw new AppFail('ai-busy', 'An AI review of this change is already running.')
	}

	/**
	 * Makes way for clearing the findings stored under these keys (review ids and commit run keys): refuses while one of
	 * them has a run going, and stops the members a finished run did not wait for. Only the ids of their runs are kept,
	 * until the app quits, so a late answer about one cannot store it again; nothing of them reaches a later run.
	 */
	forget(repoId: string, runKeys: Array<string>): void {
		for (const id of runKeys) this.assertIdle(id)
		for (const id of runKeys) {
			this.lingering.get(id)?.handle.cancel('its findings were cleared')
			for (const r of this.runsFor(repoId, id)) this.cleared.add(r.id)
		}
	}

	private byRun(runId: string): RunHandle | null {
		for (const a of [...this.active.values(), ...this.lingering.values()]) if (a.handle.run.id === runId) return a.handle
		return null
	}

	/** The finished run, once the running run with this id ends; null when it is not running. */
	whenDone(runId: string): Promise<AiRun> | null {
		return [...this.active.values()].find((a) => a.handle.run.id === runId)?.handle.done ?? null
	}

	async start(
		access: ComparisonAccess,
		reviewId: string,
		scope: AiScope,
		choice: ModelSelection | ReviewerChoice,
		// overBudget: you were told a daily or monthly budget is reached and chose to start anyway.
		options: { background?: string; carried?: RunInput['carried']; overBudget?: boolean; commitOf?: RunInput['commitOf'] } = {},
	): Promise<AiRun> {
		this.assertIdle(reviewId)
		this.starting.add(reviewId)
		const reviewer: ReviewerChoice = 'kind' in choice ? choice : { kind: 'model', selection: choice }
		let config: RunConfig
		let team: {
			id: string
			name: string
			members: Array<{
				id: string
				role: string
				rules: ReviewTeam['members'][number]['rules']
				persona: PersonaId | null
				noWait?: boolean
				config: RunConfig
			}>
		} | null = null
		try {
			if (reviewer.kind === 'model') {
				config = await this.configFor(reviewer.selection, 'review', access.comparison.repoId)
				const roles = passRoles(reviewer)
				const only = reviewer.bugsOnly ? BUGS_ONLY_RULES : null
				if (roles.length)
					team = {
						id: only ? 'bugs-only' : 'focused-passes',
						name: only ? (reviewer.passes ? 'Bugs & security, focused passes' : 'Bugs & security only') : 'Focused passes',
						members: roles.map((r) => ({
							id: r.id,
							role: r.role,
							rules: [...r.rules],
							persona: reviewer.persona ?? null,
							config,
						})),
					}
			} else {
				if (!this.teams) throw new AppFail('ai-unavailable', 'Review teams are not available.')
				const t = this.teams(reviewer.teamId)
				if (!t.members.length) throw new AppFail('invalid-input', `${t.name} has no members.`)
				// Every member's credential and model are captured before anything is sent, so a bad member fails the start, not the run.
				const members = []
				for (const m of runMembers(t)) {
					try {
						members.push({
							id: m.id,
							role: m.role,
							rules: m.rules,
							persona: m.persona ?? null,
							noWait: m.noWait === true,
							config: await this.configFor({ connectionId: m.connectionId, modelId: m.modelId }, 'review', access.comparison.repoId),
						})
					} catch (e) {
						throw new AppFail('ai-unavailable', `${m.role}: ${e instanceof Error ? e.message : String(e)}`)
					}
				}
				team = { id: t.id, name: t.name, members }
				config = members[0].config
			}
		} catch (e) {
			this.starting.delete(reviewId)
			if (e instanceof AppFail) throw e
			throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
		}
		// The helper is resolved up front like a member: a bad one fails the start, not the run.
		let helper: RunConfig | null = null
		const helperSel = this.helper?.() ?? null
		if (helperSel)
			try {
				helper = await this.configFor(helperSel, 'review', access.comparison.repoId)
			} catch (e) {
				this.starting.delete(reviewId)
				throw new AppFail('ai-unavailable', `Helper model: ${e instanceof Error ? e.message : String(e)}`)
			}
		// So is the model picked for second looks, when double-check is on.
		let checker: RunConfig | null = null
		const checkerSel = config.limits.verify !== false ? (this.checker?.() ?? null) : null
		if (checkerSel)
			try {
				checker = await this.configFor(checkerSel, 'review', access.comparison.repoId)
			} catch (e) {
				this.starting.delete(reviewId)
				throw new AppFail('ai-unavailable', `Skeptic model: ${e instanceof Error ? e.message : String(e)}`)
			}
		const used = [...(team ? team.members.map((m) => m.config) : [config]), ...(helper ? [helper] : []), ...(checker ? [checker] : [])]
		const budget = this.budget?.check(connectionsOf(used), options.overBudget === true) ?? null
		if (budget?.over.length && !options.overBudget) {
			this.starting.delete(reviewId)
			throw new AppFail('over-budget', budget.over.join(' '))
		}
		return this.launch(
			access,
			reviewId,
			{
				scope,
				previousFindings: this.runsFor(access.comparison.repoId, reviewId).flatMap((r) => r.findings),
				carried: options.carried ?? null,
				...(options.commitOf ? { commitOf: options.commitOf } : {}),
			},
			{
				...this.runOptions(config),
				budget: budget?.limit ?? null,
				persona: reviewer.kind === 'model' ? (reviewer.persona ?? null) : null,
				...(helper ? { helper: { provider: helper.provider, connectionId: helper.connectionId } } : {}),
				...(checker
					? { checker: { provider: checker.provider, connectionId: checker.connectionId, connectionLabel: checker.connectionLabel } }
					: {}),
				team: team
					? {
							id: team.id,
							name: team.name,
							members: team.members.map((m) => ({
								id: m.id,
								role: m.role,
								rules: m.rules,
								persona: m.persona,
								noWait: m.noWait,
								provider: m.config.provider,
								provenance: { connectionId: m.config.connectionId, connectionLabel: m.config.connectionLabel, endpoint: m.config.endpoint },
							})),
						}
					: undefined,
			},
			team ? team.members.map((m) => m.config.connectionId) : [config.connectionId],
			options.background ?? null,
		)
	}

	/**
	 * Asks a finished run's rules again, only on the requests that did not cover them, each with the reviewer that owned
	 * it (same connection and model). The answers merge into the same run.
	 */
	async retryRules(access: ComparisonAccess, reviewId: string, runId: string, rules: Array<ReviewRule>): Promise<AiRun> {
		this.assertIdle(reviewId)
		const { comparison } = access
		const runs = this.runsFor(comparison.repoId, reviewId)
		const at = runs.findIndex((r) => r.id === runId)
		const run = runs[at]
		if (!run) throw new AppFail('not-found', 'That AI review run no longer exists.')
		if (run.status === 'running') throw new AppFail('ai-busy', 'That AI review is still running.')
		if (run.baseSha !== comparison.baseSha || run.headSha !== comparison.headSha)
			throw new AppFail('invalid-input', 'That run reviewed different commits. Run the review again.')
		const asked = [...new Set(rules)]
		if (!asked.length) throw new AppFail('invalid-input', 'Choose a rule to retry.')
		if (!run.limitsUsed)
			throw new AppFail('invalid-input', 'This run does not record which requests covered each rule. Run the review again.')
		// Each owning reviewer's connection and model, by member id (null for a single-model run).
		const owners = new Map<string | null, { connectionId: string; modelId: string }>()
		const wanted: Array<ReviewRule> = []
		// Several rules at once (Retry all) skip the ones with nothing left to ask; one rule says why it cannot be retried.
		let skipped: AppFail | null = null
		for (const rule of asked) {
			// A rule several members check (everyone checks bugs) is asked again of each one that missed requests.
			const evs = run.evaluation?.filter((e) => e.rule === rule) ?? []
			let why: AppFail | null = evs.length
				? new AppFail('invalid-input', `${rule} was already checked in every request.`)
				: new AppFail('invalid-input', 'This run does not record which requests covered each rule. Run the review again.')
			const mine = new Map<string | null, { connectionId: string; modelId: string }>()
			for (const ev of evs) {
				const answered = answeredRequests(run, ev)
				const member = ev.checkedBy ? run.team?.members.find((m) => m.id === ev.checkedBy) : undefined
				const connectionId = member?.connectionId ?? run.connectionId
				if (!answered) {
					why = new AppFail('invalid-input', 'This run does not record which requests covered each rule. Run the review again.')
					mine.clear()
					break
				}
				if (answered.length >= (member ? member.requestsTotal : run.coverage.batchesTotal)) continue
				if (!connectionId) {
					why = new AppFail('invalid-input', 'This run does not record its connection. Run the review again.')
					mine.clear()
					break
				}
				mine.set(member?.id ?? null, { connectionId, modelId: member?.model ?? run.model })
			}
			if (!mine.size) {
				skipped ??= why
				continue
			}
			wanted.push(rule)
			for (const [id, selection] of mine) owners.set(id, selection)
		}
		if (!wanted.length) throw skipped!
		this.starting.add(reviewId)
		const configs = new Map<string | null, RunConfig>()
		try {
			for (const [id, selection] of owners) {
				try {
					configs.set(id, await this.configFor(selection, 'review', comparison.repoId))
				} catch (e) {
					const role = id ? run.team?.members.find((m) => m.id === id)?.role : null
					const message = e instanceof Error ? e.message : String(e)
					throw e instanceof AppFail && !role ? e : new AppFail('ai-unavailable', role ? `${role}: ${message}` : message)
				}
			}
		} catch (e) {
			this.starting.delete(reviewId)
			throw e
		}
		const first = configs.values().next().value!
		return this.launch(
			access,
			reviewId,
			{
				scope: run.scope,
				previousFindings: runs.slice(0, at).flatMap((r) => r.findings),
				retry: { run, rules: wanted, providers: new Map([...configs].map(([id, c]) => [id, c.provider])) },
			},
			// A retry only stops at the per-run budget: a daily or monthly cap already reached would stop it at its first answer.
			{ ...this.runOptions(first), budget: this.budget?.check(connectionsOf([...configs.values()]), true).limit ?? null },
			[...new Set([...configs.values()].map((c) => c.connectionId))],
		)
	}

	/**
	 * Asks the model that raised a finding (same connection and model, or the team member that raised it) a question
	 * about it. The question is saved first, so it shows while the answer is pending; a failed answer is saved as an
	 * error message instead of being lost.
	 */
	async ask(
		access: ComparisonAccess,
		reviewId: string,
		findingId: string,
		question: string,
		picked: ModelSelection | null = null,
	): Promise<AiRun> {
		const { comparison } = access
		const repoId = comparison.repoId
		const text = question.trim()
		if (!text) throw new AppFail('invalid-input', 'Write a question first.')
		if (text.length > MAX_QUESTION_CHARS) throw new AppFail('invalid-input', `Questions are limited to ${MAX_QUESTION_CHARS} characters.`)
		const run = this.runsFor(repoId, reviewId).find((r) => r.findings.some((x) => x.id === findingId))
		const finding = run?.findings.find((x) => x.id === findingId)
		if (!run || !finding) throw new AppFail('not-found', 'That finding no longer exists.')
		if (run.status === 'running') throw new AppFail('ai-busy', 'Wait for this review run to finish before asking about its findings.')
		if ((finding.thread?.length ?? 0) >= MAX_THREAD_MESSAGES)
			throw new AppFail('invalid-input', 'This conversation is full. Add your conclusion to the comment instead.')
		// The model you picked for questions; without one, the model that raised the finding.
		const member = finding.memberId ? run.team?.members.find((m) => m.id === finding.memberId) : undefined
		const connectionId = picked?.connectionId ?? member?.connectionId ?? run.connectionId
		const modelId = picked?.modelId ?? member?.model ?? run.model
		if (!connectionId) throw new AppFail('invalid-input', 'This run does not record which model raised the finding. Run the review again.')
		let config: RunConfig
		try {
			config = await this.configFor({ connectionId, modelId }, 'question', repoId)
		} catch (e) {
			throw new AppFail(
				'ai-unavailable',
				`${picked ? 'The model' : 'The model that raised this finding'} (${modelId}) is not available: ${e instanceof Error ? e.message : String(e)}`,
			)
		}
		const history = finding.thread ?? []
		await this.addMessage(repoId, reviewId, run.id, findingId, { id: randomUUID(), role: 'you', text, at: new Date().toISOString() })
		const fileKey = finding.anchor.fileKey
		const inChange = comparison.files.some((x) => x.key === fileKey)
		const patch = inChange ? await access.loadPatch(fileKey).catch(() => null) : null
		const lines = inChange && finding.anchor.side === 'new' ? await access.loadFileLines(fileKey).catch(() => null) : null
		const context = { finding, question: text, history, patch, fileLines: lines?.kind === 'text' ? lines.lines : null }
		const raisedByAnother = modelId !== (member?.model ?? run.model)
		// Lookups as the double-check gets them: what the window has left after the question.
		const l = config.provider.limits
		const room =
			capacityChars(
				l.contextWindow,
				outputBudget(l),
				buildAskRequest(context, raisedByAnother).instructions.length + JSON.stringify(TOOL_DEFINITIONS).length,
			) - askInput(context).length
		const tools = config.limits.lookups !== false && access.tools && room >= 2000 ? access.tools(lookupRoom(room), null) : undefined
		let reply: FindingMessage
		try {
			const response = await config.provider.review(buildAskRequest(context, raisedByAnother, tools), AbortSignal.timeout(300_000))
			const a = parseAnswer(response.output)
			reply = {
				id: randomUUID(),
				role: 'ai',
				text: a.answer,
				at: new Date().toISOString(),
				verdict: a.verdict,
				level: a.level,
				model: modelId,
			}
		} catch (e) {
			const why = e instanceof Error ? e.message : String(e)
			reply = { id: randomUUID(), role: 'ai', text: `No answer: ${why}`, at: new Date().toISOString(), model: modelId, error: true }
		}
		return this.addMessage(repoId, reviewId, run.id, findingId, reply)
	}

	/**
	 * Double-checks one finding of any level on demand: the request the run sends for blocking findings, with the code
	 * around it rebuilt from the diff, as Ask AI reads it. The verdict replaces the one shown; earlier ones are kept.
	 */
	verify(access: ComparisonAccess, reviewId: string, findingId: string, picked: ModelSelection | null = null): Promise<AiRun> {
		return this.onDemand(
			access,
			reviewId,
			findingId,
			picked,
			'verify',
			async (c): Promise<FindingVerification> => {
				const who = { model: c.modelId, memberId: c.memberId, onDemand: true }
				try {
					const tools = c.tools(buildVerifyRequest(c.finding, null, [], undefined, c.around))
					const response = await c.config.provider.review(
						buildVerifyRequest(c.finding, null, [], tools, c.around),
						AbortSignal.timeout(300_000),
					)
					return checkedCitations({ ...parseVerification(response.output), ...who }, c.seen, tools)
				} catch (e) {
					const why = e instanceof Error ? e.message : String(e)
					return { verdict: 'unsure', reason: `Not double-checked: ${why}`, level: null, checked: [], ...who, error: true }
				}
			},
			(f, result) => {
				const prev = f.verification
				const earlier = prev ? [(({ earlier: _, ...x }) => x)(prev), ...(prev.earlier ?? [])].slice(0, MAX_EARLIER_CHECKS) : []
				f.verification = { ...result, ...(earlier.length ? { earlier } : {}) }
			},
		)
	}

	/**
	 * Asks whether a finding of the earlier snapshot that run `runId` did not raise again is still in the code: the
	 * double-check, told the code changed since and given the code about where the finding would be now. The model you
	 * picked for questions answers, else the run's. The verdict is saved on the gone finding; nothing else changes.
	 */
	checkFixed(
		access: ComparisonAccess,
		reviewId: string,
		runId: string,
		findingId: string,
		picked: ModelSelection | null = null,
	): Promise<AiRun> {
		const since = this.runsFor(access.comparison.repoId, reviewId).find((r) => r.id === runId)?.history?.from.headSha ?? null
		return this.onDemand(
			access,
			reviewId,
			findingId,
			picked,
			'verify',
			async (c): Promise<FindingVerification> => {
				const who = { model: c.modelId, memberId: null, onDemand: true }
				try {
					const tools = c.tools(buildVerifyRequest(c.finding, null, [], undefined, c.around, since))
					const response = await c.config.provider.review(
						buildVerifyRequest(c.finding, null, [], tools, c.around, since),
						AbortSignal.timeout(300_000),
					)
					return checkedCitations({ ...parseVerification(response.output), ...who }, c.seen, tools)
				} catch (e) {
					const why = e instanceof Error ? e.message : String(e)
					return { verdict: 'unsure', reason: `Not checked: ${why}`, level: null, checked: [], ...who, error: true }
				}
			},
			(_, result, gone) => {
				if (gone) gone.check = result
			},
			runId,
		)
	}

	/**
	 * Double-checks gone findings of run `runId` one after another (issue #193), as checkFixed does for one. The app starts
	 * these after a run, not you, so they don't start when a budget you set is reached; one that fails stays unchecked.
	 */
	async checkFixedMany(
		access: ComparisonAccess,
		reviewId: string,
		runId: string,
		findingIds: Array<string>,
		picked: ModelSelection | null,
	): Promise<void> {
		const run = this.runsFor(access.comparison.repoId, reviewId).find((r) => r.id === runId)
		const connectionId = picked?.connectionId ?? run?.connectionId ?? null
		if (!run || !connectionId) return
		if (this.budget?.check([{ id: connectionId, label: this.models?.label(connectionId) ?? connectionId }]).over.length) return
		for (const id of findingIds) await this.checkFixed(access, reviewId, runId, id, picked).catch(() => null)
	}

	/**
	 * Asks whether a finding of a commit run (`runKey`, see commitRunKey) is still a problem in the latest code, after
	 * later commits changed its lines: the double-check, told the code changed since `commitSha`, given the latest code
	 * where the finding would be now (`at`, `around`). The run's model answers. No lookups: one small request. The
	 * verdict is saved on the finding as `atHead`.
	 */
	async checkAtHead(
		repoId: string,
		runKey: string,
		runId: string,
		findingId: string,
		at: Anchor,
		around: Array<string>,
		commitSha: string,
	): Promise<FindingVerification> {
		const run = this.runsFor(repoId, runKey).find((r) => r.id === runId)
		const finding = run?.findings.find((f) => f.id === findingId)
		if (!run || !finding) throw new AppFail('not-found', 'That finding no longer exists.')
		const connectionId = run.connectionId
		if (!connectionId) throw new AppFail('invalid-input', 'This run does not record which model raised the finding.')
		let result: FindingVerification
		try {
			const config = await this.configFor({ connectionId, modelId: run.model }, 'verify', repoId)
			const response = await config.provider.review(
				buildVerifyRequest({ ...finding, anchor: at }, null, [], undefined, around, commitSha),
				AbortSignal.timeout(300_000),
			)
			result = { ...parseVerification(response.output), model: run.model, memberId: null, checked: [] }
		} catch (e) {
			const why = e instanceof Error ? e.message : String(e)
			result = { verdict: 'unsure', reason: `Not checked: ${why}`, level: null, checked: [], model: run.model, error: true }
		}
		await this.patchRun(repoId, runKey, runId, (r) => {
			const f = r.findings.find((x) => x.id === findingId)
			if (f) f.atHead = result
		})
		return result
	}

	/** Stores a finished run the app put together (a commit-by-commit review's findings) and tells the window. */
	async addRun(repoId: string, run: AiRun): Promise<AiRun> {
		await this.persist(repoId, run)
		this.notify(structuredClone(run))
		return structuredClone(run)
	}

	/** Changes a stored run and tells the window; for what the app adds to a finished run (see checkAtHead). */
	async patchRun(repoId: string, runKey: string, runId: string, change: (r: AiRun) => void): Promise<AiRun | null> {
		let saved: AiRun | null = null
		await this.store.update((d) => {
			const r = d.repos[repoId]?.aiRuns?.[runKey]?.find((x) => x.id === runId)
			if (!r) return
			change(r)
			saved = r
		})
		if (!saved) return null
		const out = structuredClone(saved as AiRun)
		this.notify(out)
		return out
	}

	/**
	 * Writes a test that should fail on the head commit while the finding holds, in the style of the tests that import
	 * its file. It replaces the one shown. The test is only stored on the finding: nothing is written to disk or run.
	 */
	writeTest(access: ComparisonAccess, reviewId: string, findingId: string, picked: ModelSelection | null = null): Promise<AiRun> {
		return this.onDemand(
			access,
			reviewId,
			findingId,
			picked,
			'test',
			async (c): Promise<FindingReproducer> => {
				const at = new Date().toISOString()
				try {
					const examples = (await access.testExamples?.(c.finding.anchor.fileKey).catch(() => [])) ?? []
					const tools = c.tools(buildReproducerRequest(c.finding, c.around, examples, undefined))
					const response = await c.config.provider.review(
						buildReproducerRequest(c.finding, c.around, examples, tools),
						AbortSignal.timeout(300_000),
					)
					return { ...parseReproducer(response.output), model: c.modelId, at }
				} catch (e) {
					const why = e instanceof Error ? e.message : String(e)
					return { path: null, code: null, asserts: `No test written: ${why}`, model: c.modelId, at, error: true }
				}
			},
			(f, result) => {
				f.reproducer = result
			},
		)
	}

	/**
	 * Sends one request about a finding of a finished run and saves its result on the finding. The model you picked for
	 * questions answers, else the one that raised the finding. It gets the code around the finding and, when the run had
	 * them, lookups; MCP tools are never offered, because whether the run's text came from outsiders (which turns them
	 * off) is not stored. `goneFrom`: the finding is one run `goneFrom` did not raise again (see FindingHistory), asked
	 * about where it would be now; the run's model answers it, since the one that raised it ran on another snapshot.
	 */
	private async onDemand<T>(
		access: ComparisonAccess,
		reviewId: string,
		findingId: string,
		picked: ModelSelection | null,
		kind: 'verify' | 'test',
		ask: (c: {
			finding: Finding
			config: RunConfig
			modelId: string
			memberId: string | null
			around: Array<string>
			seen: Array<SeenLines> // the lines `around` shows
			tools: (draft: ProviderRequest) => ReviewTools | undefined
		}) => Promise<T>,
		save: (f: Finding, result: T, gone: GoneFinding | null) => void,
		goneFrom: string | null = null,
	): Promise<AiRun> {
		const { comparison } = access
		const repoId = comparison.repoId
		const goneIn = (r: AiRun | undefined) => (goneFrom ? r?.history?.gone.find((g) => g.finding.id === findingId) : undefined)
		const runs = this.runsFor(repoId, reviewId)
		const run = goneFrom ? runs.find((r) => r.id === goneFrom) : runs.find((r) => r.findings.some((x) => x.id === findingId))
		const gone = goneIn(run)
		const finding = goneFrom
			? gone && { ...gone.finding, anchor: gone.at ?? gone.finding.anchor }
			: run?.findings.find((x) => x.id === findingId)
		if (!run || !finding) throw new AppFail('not-found', 'That finding no longer exists.')
		if (run.status === 'running') throw new AppFail('ai-busy', 'Wait for this review run to finish first.')
		const busy = `${goneFrom ? 'check' : kind}:${findingId}`
		if (this.onDemandBusy.has(busy))
			throw new AppFail(
				'ai-busy',
				kind === 'verify' ? 'This finding is already being checked.' : 'A test for this finding is already being written.',
			)
		const member = finding.memberId && !goneFrom ? run.team?.members.find((m) => m.id === finding.memberId) : undefined
		// A check goes to the model picked for second looks, unless that is the model that raised the finding.
		const skeptic = kind === 'verify' ? (this.checker?.() ?? null) : null
		if (skeptic && skeptic.modelId !== (member?.model ?? run.model)) picked = skeptic
		const connectionId = picked?.connectionId ?? member?.connectionId ?? run.connectionId
		const modelId = picked?.modelId ?? member?.model ?? run.model
		if (!connectionId) throw new AppFail('invalid-input', 'This run does not record which model raised the finding. Run the review again.')
		let config: RunConfig
		try {
			config = await this.configFor({ connectionId, modelId }, kind, repoId)
		} catch (e) {
			throw new AppFail('ai-unavailable', `The model (${modelId}) is not available: ${e instanceof Error ? e.message : String(e)}`)
		}
		this.onDemandBusy.add(busy)
		let result: T
		try {
			const fileKey = finding.anchor.fileKey
			const inChange = comparison.files.some((f) => f.key === fileKey)
			const patch = inChange ? await access.loadPatch(fileKey).catch(() => null) : null
			const lines = inChange && finding.anchor.side === 'new' ? await access.loadFileLines(fileKey).catch(() => null) : null
			const l = config.provider.limits
			result = await ask({
				finding,
				config,
				modelId,
				memberId: picked ? null : (member?.id ?? null),
				around: codeAround(finding, patch, lines?.kind === 'text' ? lines.lines : null),
				seen: seenAround(finding, patch, lines?.kind === 'text' ? lines.lines : null),
				// Lookups get what the window has left after the request.
				tools: (draft) => {
					const room =
						capacityChars(l.contextWindow, outputBudget(l), draft.instructions.length + JSON.stringify(TOOL_DEFINITIONS).length) -
						draft.input.length
					return run.limitsUsed?.lookups === true && access.tools && room >= 2000 ? access.tools(lookupRoom(room), null) : undefined
				},
			})
		} finally {
			this.onDemandBusy.delete(busy)
		}
		let saved: AiRun | null = null
		await this.store.update((d) => {
			const r = d.repos[repoId]?.aiRuns?.[reviewId]?.find((x) => x.id === run.id)
			const g = goneIn(r)
			const f = goneFrom ? g?.finding : r?.findings.find((x) => x.id === findingId)
			if (!r || !f) return
			save(f, result, g ?? null)
			saved = r
		})
		if (!saved) throw new AppFail('not-found', 'That finding no longer exists.')
		const out = structuredClone(saved as AiRun)
		this.notify(out)
		return out
	}

	/**
	 * Asks `selection`'s model a question about lines of code you selected (or a whole file), with the change around them
	 * and, when the limits allow, lookups in the reviewed commits. `questionId` continues an earlier conversation about
	 * the same lines. The question is saved first; a failed answer is saved as an error message instead of being lost.
	 */
	async askCode(
		access: ComparisonAccess,
		reviewId: string,
		anchor: Anchor,
		question: string,
		questionId: string | null,
		selection: ModelSelection,
	): Promise<Array<CodeQuestion>> {
		const repoId = access.comparison.repoId
		const text = question.trim()
		if (!text) throw new AppFail('invalid-input', 'Write a question first.')
		if (text.length > MAX_CODE_QUESTION_CHARS)
			throw new AppFail('invalid-input', `Questions are limited to ${MAX_CODE_QUESTION_CHARS} characters.`)
		if (!access.comparison.files.some((f) => f.key === anchor.fileKey))
			throw new AppFail('not-found', 'That file is not part of this change.')
		const earlier = questionId ? this.questionsFor(repoId, reviewId).find((q) => q.id === questionId) : undefined
		if (questionId && !earlier) throw new AppFail('not-found', 'That conversation no longer exists.')
		if ((earlier?.messages.length ?? 0) >= MAX_CODE_MESSAGES)
			throw new AppFail('invalid-input', 'This conversation is full. Select the lines again to start a new one.')
		let config: RunConfig
		try {
			config = await this.configFor(selection, 'explain', repoId)
		} catch (e) {
			throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
		}
		const id = earlier?.id ?? randomUUID()
		const at = earlier?.anchor ?? anchor
		const history = earlier?.messages ?? []
		await this.addCodeMessage(repoId, reviewId, id, at, { id: randomUUID(), role: 'you', text, at: new Date().toISOString() })
		const patch = await access.loadPatch(at.fileKey).catch(() => null)
		const lines = await access.loadFileLines(at.fileKey).catch(() => null)
		// The full file is only one side; the old side's lines come from the excerpt and the diff.
		const fileLines = lines?.kind === 'text' && at.side !== 'old' ? lines.lines : null
		const pr = access.comparison.pr ? { title: access.comparison.pr.title, body: access.comparison.pr.body } : null
		const ask = { anchor: at, question: text, history, patch, fileLines, pr }
		const tools = lookupsFor(config, access, buildExplainRequest(ask))
		let reply: CodeMessage
		try {
			const response = await config.provider.review(buildExplainRequest({ ...ask, tools }), AbortSignal.timeout(180_000))
			reply = { id: randomUUID(), role: 'ai', text: parseExplain(response.output), at: new Date().toISOString(), model: selection.modelId }
		} catch (e) {
			const why = e instanceof Error ? e.message : String(e)
			reply = {
				id: randomUUID(),
				role: 'ai',
				text: `No answer: ${why}`,
				at: new Date().toISOString(),
				model: selection.modelId,
				error: true,
			}
		}
		return this.addCodeMessage(repoId, reviewId, id, at, reply)
	}

	/**
	 * Asks `selection`'s model what the change is for, what behaves differently and where to start reading, from the
	 * description, your notes, linked issues, the conversation, the commits and as much of the diff as fits; lookups
	 * reach the rest. Saved on the review (replacing an earlier one), so reopening it costs nothing.
	 */
	async explainChange(access: ComparisonAccess, reviewId: string, selection: ModelSelection): Promise<ChangeExplanation> {
		const { comparison } = access
		const repoId = comparison.repoId
		const busy = `overview:${reviewId}`
		if (this.onDemandBusy.has(busy)) throw new AppFail('ai-busy', 'This change is already being explained.')
		let config: RunConfig
		try {
			config = await this.configFor(selection, 'overview', repoId)
		} catch (e) {
			throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
		}
		this.onDemandBusy.add(busy)
		let explanation: ChangeExplanation
		try {
			const { background, commits, patches } = await this.wholeChange(access)
			const lookups = config.limits.lookups !== false && !!access.tools
			const l = config.provider.limits
			const room = capacityChars(
				l.contextWindow,
				outputBudget(l),
				OVERVIEW_INSTRUCTIONS.length + (lookups ? JSON.stringify(TOOL_DEFINITIONS).length : 0),
			)
			// With lookups, the change takes at most its share of the window and the lookups get the rest.
			const maxChars = Math.min(MAX_OVERVIEW_CHARS, lookups ? Math.floor(room * (1 - LOOKUP_RESERVE)) : room)
			const tools = lookups ? access.tools!(lookupRoom(room - maxChars)) : undefined
			const { request, omitted } = buildOverviewRequest({
				files: comparison.files,
				patches,
				background,
				commits,
				maxChars,
				tools,
			})
			const response = await config.provider.review(request, AbortSignal.timeout(300_000))
			explanation = parseOverview(response.output, comparison.files, omitted, selection.modelId)
		} catch (e) {
			if (e instanceof AppFail) throw e
			throw new AppFail('ai-unavailable', `No explanation: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			this.onDemandBusy.delete(busy)
		}
		await this.store.update((d) => {
			// Recorded first, so the explanation carries its record's id: "This is wrong" on it is counted there.
			if (d.repos[repoId]) explanation.textId = recordAiText(d.repos[repoId], textBy('explain', config, selection)).id
			const r = d.repos[repoId]?.reviews[reviewId]
			if (r) r.explanation = explanation
		})
		return structuredClone(explanation)
	}

	/**
	 * Asks `selection`'s model whether one commit's diff does what its message says, and nothing else of note. Only the
	 * message and that commit's diff are sent, no lookups. Saved on the review by commit, replacing an earlier check.
	 * With a daily or monthly budget reached it refuses, unless `overBudget`: you were told and chose to go on.
	 */
	async checkCommit(
		repoId: string,
		reviewId: string,
		input: Omit<CommitCheckInput, 'maxChars'>,
		selection: ModelSelection,
		overBudget: boolean,
	): Promise<CommitCheck> {
		const busy = `commit:${reviewId}:${input.entry.sha}`
		if (this.onDemandBusy.has(busy)) throw new AppFail('ai-busy', 'This commit is already being checked.')
		this.onDemandBusy.add(busy)
		let check: CommitCheck
		try {
			let config: RunConfig
			try {
				config = await this.configFor(selection, 'commit', repoId)
			} catch (e) {
				throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
			}
			const budget = this.budget?.check(connectionsOf([config])) ?? null
			if (budget?.over.length && !overBudget) throw new AppFail('over-budget', budget.over.join(' '))
			const l = config.provider.limits
			const room = capacityChars(l.contextWindow, outputBudget(l), COMMIT_CHECK_INSTRUCTIONS.length)
			const { request, omitted } = buildCommitCheckRequest({ ...input, maxChars: Math.min(MAX_COMMIT_CHECK_CHARS, room) })
			try {
				const response = await config.provider.review(request, AbortSignal.timeout(180_000))
				check = parseCommitCheck(response.output, input.entry.sha, input.files, omitted, selection.modelId)
			} catch (e) {
				throw new AppFail('ai-unavailable', `No check: ${e instanceof Error ? e.message : String(e)}`)
			}
		} finally {
			this.onDemandBusy.delete(busy)
		}
		await this.store.update((d) => {
			const r = d.repos[repoId]?.reviews[reviewId]
			if (r) r.commitChecks = { ...r.commitChecks, [check.sha]: check }
		})
		return structuredClone(check)
	}

	/** What checking these commits with `selection`'s model would send and cost, from the requests it would build. */
	estimateCommitChecks(inputs: Array<Omit<CommitCheckInput, 'maxChars'>>, selection: ModelSelection): CommitCheckEstimate {
		const info = this.models?.info(selection)
		if (!info) throw new AppFail('ai-unavailable', `“${selection.modelId}” is not offered any more.`)
		const room = capacityChars(info.limits.contextWindow, outputBudget(info.limits), COMMIT_CHECK_INSTRUCTIONS.length)
		let chars = 0
		for (const i of inputs) {
			const { request } = buildCommitCheckRequest({ ...i, maxChars: Math.min(MAX_COMMIT_CHECK_CHARS, room) })
			chars += request.instructions.length + request.input.length
		}
		const tokens = chars / CHARS_PER_TOKEN
		// As the review estimate measured for requests without lookups; the answer is a short JSON object.
		const input = { low: Math.round(tokens * 0.8), high: Math.round(tokens * 1.05) }
		const output = { low: inputs.length * 150, high: inputs.length * 900 }
		const p = info.price
		const priced = p && p.source !== 'subscription'
		return {
			requests: inputs.length,
			inputTokens: input,
			cost: priced
				? {
						low: (input.low * p.input + output.low * p.output) / 1_000_000,
						high: (input.high * p.input + output.high * p.output) / 1_000_000,
						estimated: p.source === 'catalog',
					}
				: null,
			subscription: p?.source === 'subscription',
			over: this.budget?.check([{ id: selection.connectionId, label: this.models!.label(selection.connectionId) }]).over ?? [],
		}
	}

	/**
	 * Asks `selection`'s model for its conclusion on the whole change, after the newest finished run: what the change does,
	 * whether the approach was a good one, what the findings add up to and what to follow up. With `question`, asks about
	 * the conclusion instead; each request sends the change again, with lookups, so the model can read any file. One
	 * request per review at a time. The question is saved first; a failed answer is saved as an error message.
	 */
	async conclude(
		access: ComparisonAccess,
		reviewId: string,
		question: string | null,
		selection: ModelSelection,
	): Promise<ChangeConclusion> {
		const { comparison } = access
		const repoId = comparison.repoId
		const text = question?.trim() ?? null
		if (text === '') throw new AppFail('invalid-input', 'Write a question first.')
		if (text && text.length > MAX_CONCLUSION_QUESTION_CHARS)
			throw new AppFail('invalid-input', `Questions are limited to ${MAX_CONCLUSION_QUESTION_CHARS} characters.`)
		const busy = `conclusion:${reviewId}`
		if (this.onDemandBusy.has(busy)) throw new AppFail('ai-busy', 'The AI is already working on this conclusion.')
		const earlier = this.store.read().repos[repoId]?.reviews[reviewId]?.conclusion ?? null
		const run =
			text === null
				? this.runsFor(repoId, reviewId).findLast((r) => r.status === 'completed' || r.status === 'partial')
				: this.runsFor(repoId, reviewId).find((r) => r.id === earlier?.runId)
		if (text !== null && !earlier) throw new AppFail('not-found', 'Write the conclusion first.')
		if (!run)
			throw new AppFail(
				'invalid-input',
				text === null
					? 'Run the AI review first. The conclusion builds on its findings.'
					: 'The review run this conclusion read no longer exists. Write the conclusion again.',
			)
		if (earlier && text !== null && earlier.messages.length >= MAX_CONCLUSION_MESSAGES)
			throw new AppFail('invalid-input', 'This conversation is full. Write the conclusion again to start over.')
		// Marked busy before the first await, so a second click that arrives meanwhile is turned away.
		this.onDemandBusy.add(busy)
		try {
			let config: RunConfig
			try {
				config = await this.configFor(selection, 'conclusion', repoId)
			} catch (e) {
				throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
			}
			const history = text === null ? [] : earlier!.messages
			if (text !== null)
				await this.addConclusionMessage(repoId, reviewId, { id: randomUUID(), role: 'you', text, at: new Date().toISOString() })
			let answer: CodeMessage
			let omitted = earlier?.omitted ?? []
			let verdict: MergeVerdict | null = null
			try {
				const { background, commits, patches } = await this.wholeChange(access)
				// Read first: it also gives the lookups the base branch's head ("tip").
				const [drift, overlap, merge] = await Promise.all([
					access.loadDrift ? access.loadDrift([], AbortSignal.timeout(60_000)).catch(() => null) : null,
					access.loadOverlap ? access.loadOverlap(AbortSignal.timeout(60_000)).catch(() => null) : null,
					text === null && access.loadMergeData ? access.loadMergeData(AbortSignal.timeout(60_000)).catch(() => null) : null,
				])
				const lookups = config.limits.lookups !== false && !!access.tools
				const l = config.provider.limits
				const instructions = conclusionInstructions(lookups, !!drift, !!overlap, !!merge)
				const room = capacityChars(
					l.contextWindow,
					outputBudget(l),
					instructions.length + (lookups ? JSON.stringify(TOOL_DEFINITIONS).length : 0),
				)
				// With lookups, the change takes at most its share of the window and the lookups get the rest.
				const maxChars = Math.min(MAX_CONCLUSION_CHARS, lookups ? Math.floor(room * (1 - LOOKUP_RESERVE)) : room)
				const tools = lookups ? access.tools!(lookupRoom(room - maxChars)) : undefined
				const stored = this.store.read().repos[repoId]?.reviews[reviewId]
				const built = buildConclusionRequest({
					files: comparison.files,
					patches,
					background,
					commits,
					maxChars,
					tools,
					run,
					decisions: stored?.findingDecisions ?? {},
					explanation: stored?.explanation ?? null,
					history,
					question: text,
					drift,
					overlap,
					merge,
				})
				if (text === null) omitted = built.omitted
				const response = await config.provider.review(built.request, AbortSignal.timeout(300_000))
				const parsed = parseConclusion(response.output)
				verdict =
					merge && parsed.merge ? { head: comparison.headSha, data: merge.score, ai: parsed.merge.score, why: parsed.merge.why } : null
				answer = {
					id: randomUUID(),
					role: 'ai',
					text: parsed.text,
					at: new Date().toISOString(),
					model: selection.modelId,
				}
			} catch (e) {
				// A new conclusion that failed saves nothing, so the one before it stays; a failed answer is kept in the conversation.
				if (text === null) throw new AppFail('ai-unavailable', `No conclusion: ${e instanceof Error ? e.message : String(e)}`)
				const why = e instanceof Error ? e.message : String(e)
				answer = {
					id: randomUUID(),
					role: 'ai',
					text: `No answer: ${why}`,
					at: new Date().toISOString(),
					model: selection.modelId,
					error: true,
				}
			}
			if (text === null) {
				const conclusion: ChangeConclusion = {
					runId: run.id,
					messages: [answer],
					omitted,
					findingIds: run.findings.map((f) => f.id),
					merge: verdict,
				}
				await this.store.update((d) => {
					if (d.repos[repoId]) answer.textId = recordAiText(d.repos[repoId], textBy('conclusion', config, selection)).id
					const r = d.repos[repoId]?.reviews[reviewId]
					if (r) r.conclusion = conclusion
				})
				return structuredClone(conclusion)
			}
			if (!answer.error)
				await this.store.update((d) => {
					if (d.repos[repoId]) answer.textId = recordAiText(d.repos[repoId], textBy('conclusion-answer', config, selection)).id
				})
			return this.addConclusionMessage(repoId, reviewId, answer)
		} finally {
			this.onDemandBusy.delete(busy)
		}
	}

	/** Appends to the conversation about the stored conclusion, then returns it. */
	private async addConclusionMessage(repoId: string, reviewId: string, m: CodeMessage): Promise<ChangeConclusion> {
		let saved: ChangeConclusion | null = null
		await this.store.update((d) => {
			const c = d.repos[repoId]?.reviews[reviewId]?.conclusion
			if (!c) return
			c.messages.push(m)
			saved = c
		})
		if (!saved) throw new AppFail('not-found', 'That conclusion no longer exists.')
		return structuredClone(saved as ChangeConclusion)
	}

	/**
	 * What an explanation or a conclusion reads besides the diff: the description, your notes, linked issues and the
	 * conversation (when GitHub answers), the commits, and every text file's patch.
	 */
	private async wholeChange(access: ComparisonAccess): Promise<{
		background: Background['sections']
		commits: Array<{ sha: string; subject: string; body: string }>
		patches: Map<string, PatchResult | null>
	}> {
		const { comparison } = access
		const late = AbortSignal.timeout(60_000)
		const extra = access.loadBackground ? await settlesBy(access.loadBackground(late), late).catch(() => null) : null
		const background = buildBackground({
			description: comparison.pr?.body ?? null,
			context: access.reviewContext?.() ?? null,
			issues: extra?.issues ?? [],
			discussion: extra?.discussion ?? null,
			takeover: extra?.takeover ?? null,
		})
		const commits = (await access.commits?.().catch(() => [])) ?? []
		const patches = new Map<string, PatchResult | null>()
		for (const f of comparison.files) if (!f.binary && !f.submodule) patches.set(f.key, await access.loadPatch(f.key).catch(() => null))
		return { background: background.sections, commits, patches }
	}

	/**
	 * Drafts your next reply in a GitHub thread, by `selection`'s model, from the thread, the code around it, the PR's
	 * text and, when your comment came from an AI finding, that finding. Nothing is posted: the draft is only put in
	 * the reply box, for you to edit and send. Only a record that a draft was made is saved, for Outcomes. `viewer` is your login, so the model knows which comments are yours.
	 */
	async draftReply(
		access: ComparisonAccess,
		reviewId: string,
		thread: DiscussionThread,
		viewer: string | null,
		findingId: string | null,
		selection: ModelSelection,
	): Promise<{ id: string; text: string }> {
		const repoId = access.comparison.repoId
		const busy = `reply:${thread.id}`
		if (this.onDemandBusy.has(busy)) throw new AppFail('ai-busy', 'A reply to this thread is already being drafted.')
		let config: RunConfig
		try {
			config = await this.configFor(selection, 'reply', repoId)
		} catch (e) {
			throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
		}
		this.onDemandBusy.add(busy)
		try {
			const finding = findingId
				? (this.runsFor(repoId, reviewId)
						.flatMap((r) => r.findings)
						.find((f) => f.id === findingId) ?? null)
				: null
			// A bot's thread: what the newest finished run's check found, so a reply can say why the bot is wrong.
			const check = thread.comments[0]?.bot
				? ([...this.runsFor(repoId, reviewId)]
						.reverse()
						.find((r) => (r.status === 'completed' || r.status === 'partial') && r.botChecks?.some((c) => c.threadId === thread.id))
						?.botChecks?.find((c) => c.threadId === thread.id) ?? null)
				: null
			const fileKey = thread.placed?.fileKey ?? null
			const patch = fileKey ? await access.loadPatch(fileKey).catch(() => null) : null
			const lines = fileKey && thread.side === 'new' ? await access.loadFileLines(fileKey).catch(() => null) : null
			const pr = access.comparison.pr ? { title: access.comparison.pr.title, body: access.comparison.pr.body } : null
			const context = {
				thread,
				viewer,
				finding,
				patch,
				fileLines: lines?.kind === 'text' ? lines.lines : null,
				pr,
				style: this.styleText(),
				check,
			}
			const tools = lookupsFor(config, access, buildReplyRequest(context))
			const response = await config.provider.review(buildReplyRequest({ ...context, tools }), AbortSignal.timeout(180_000))
			const text = withoutBotMentions(parseReply(response.output), thread)
			// Counted for Outcomes; the reply box says later whether it was sent and how much you changed (issue #289).
			let id = ''
			await this.store.update((d) => {
				if (d.repos[repoId]) id = recordAiText(d.repos[repoId], textBy('reply', config, selection)).id
			})
			return { id, text }
		} catch (e) {
			if (e instanceof AppFail) throw e
			throw new AppFail('ai-unavailable', `No draft: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			this.onDemandBusy.delete(busy)
		}
	}

	/** Drafts the summary of the review you are about to submit, from your comments in this snapshot (see summary.ts). */
	async draftSummary(access: ComparisonAccess, reviewId: string, event: ReviewEvent, selection: ModelSelection): Promise<string> {
		const repoId = access.comparison.repoId
		const busy = `summary:${reviewId}`
		if (this.onDemandBusy.has(busy)) throw new AppFail('ai-busy', 'A summary for this review is already being drafted.')
		let config: RunConfig
		try {
			config = await this.configFor(selection, 'summary', repoId)
		} catch (e) {
			throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
		}
		this.onDemandBusy.add(busy)
		try {
			const review = this.store.read().repos[repoId]?.reviews[reviewId]
			const findings = new Map(this.runsFor(repoId, reviewId).flatMap((r) => r.findings.map((f) => [f.id, f] as const)))
			const pr = access.comparison.pr ? { title: access.comparison.pr.title, body: access.comparison.pr.body } : null
			const response = await config.provider.review(
				buildSummaryRequest({ event, comments: review?.comments ?? [], findings, pr, style: this.styleText() }),
				AbortSignal.timeout(180_000),
			)
			return parseSummary(response.output)
		} catch (e) {
			if (e instanceof AppFail) throw e
			throw new AppFail('ai-unavailable', `No draft: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			this.onDemandBusy.delete(busy)
		}
	}

	/**
	 * Rewrites summary text you wrote (`partial`: a selected part of it) and checks the file:line references in it at the
	 * head commit, with the model for questions and its lookups (see rewrite.ts, issue #191).
	 */
	async rewriteSummary(
		access: ComparisonAccess,
		reviewId: string,
		event: ReviewEvent,
		text: string,
		partial: boolean,
		selection: ModelSelection,
	): Promise<SummaryRewrite> {
		const repoId = access.comparison.repoId
		const busy = `rewrite:${reviewId}`
		if (this.onDemandBusy.has(busy)) throw new AppFail('ai-busy', 'This summary is already being rewritten.')
		let config: RunConfig
		try {
			config = await this.configFor(selection, 'summary', repoId)
		} catch (e) {
			throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
		}
		this.onDemandBusy.add(busy)
		try {
			const citations = findCitations(text)
			const cited = access.headFiles ? await resolveCitations(citations, access.headFiles) : []
			const context = { text, partial, event, title: access.comparison.pr?.title ?? null, style: this.styleText(), cited }
			// Lookups as Ask gets them, and only when there is code to check.
			const l = config.provider.limits
			const room =
				capacityChars(
					l.contextWindow,
					outputBudget(l),
					buildRewriteRequest(context).instructions.length + JSON.stringify(TOOL_DEFINITIONS).length,
				) - rewriteInput(context).length
			const tools =
				config.limits.lookups !== false && access.tools && cited.some((x) => x.path !== null) && room >= 2000
					? access.tools(lookupRoom(room), null)
					: undefined
			const response = await config.provider.review(buildRewriteRequest(context, tools), AbortSignal.timeout(300_000))
			return parseRewrite(response.output, text, cited)
		} catch (e) {
			if (e instanceof AppFail) throw e
			throw new AppFail('ai-unavailable', `No rewrite: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			this.onDemandBusy.delete(busy)
		}
	}

	/** How many findings and requests checkConsistency would use for this review. */
	consistencyPlan(repoId: string, reviewId: string): { findings: number; requests: number } {
		const n = consistencyFindings(this.runsFor(repoId, reviewId)).length
		return { findings: n, requests: n * VARIANTS.length }
	}

	/**
	 * Sends the review's double-checks again in each variant (see consistency.ts, issue #196) with `selection`, and reports
	 * how often the verdict changes. You start it, but a budget you set that is reached refuses it. Nothing is saved.
	 */
	async checkConsistency(access: ComparisonAccess, reviewId: string, selection: ModelSelection): Promise<ConsistencyReport> {
		const { comparison } = access
		const repoId = comparison.repoId
		const picked = consistencyFindings(this.runsFor(repoId, reviewId))
		if (!picked.length)
			throw new AppFail(
				'invalid-input',
				'This review has no double-checked findings. Run a review with double-checks on, or check a fixed finding, first.',
			)
		const busy = `consistency:${reviewId}`
		if (this.onDemandBusy.has(busy)) throw new AppFail('ai-busy', 'The consistency check is already running for this review.')
		const label = this.models?.label(selection.connectionId) ?? selection.connectionId
		const over = this.budget?.check([{ id: selection.connectionId, label }]).over ?? []
		if (over.length) throw new AppFail('over-budget', over.join(' '))
		let config: RunConfig
		try {
			config = await this.configFor(selection, 'verify', repoId)
		} catch (e) {
			throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
		}
		this.onDemandBusy.add(busy)
		try {
			const rows: Array<ConsistencyRow> = []
			for (const { finding, since, kind } of picked) {
				const fileKey = finding.anchor.fileKey
				const inChange = comparison.files.some((x) => x.key === fileKey)
				const patch = inChange ? await access.loadPatch(fileKey).catch(() => null) : null
				const lines = inChange && finding.anchor.side === 'new' ? await access.loadFileLines(fileKey).catch(() => null) : null
				const around = codeAround(finding, patch, lines?.kind === 'text' ? lines.lines : null)
				const base = buildVerifyRequest(finding, null, [], undefined, around, since)
				// The variants of one finding go out together; findings one after another.
				const verdicts = await Promise.all(
					VARIANTS.map(async (v): Promise<ConsistencyVerdict> => {
						const req = variantRequest(base, v)
						if (!req) return 'failed'
						try {
							return parseVerification((await config.provider.review(req, AbortSignal.timeout(300_000))).output).verdict
						} catch {
							return 'failed'
						}
					}),
				)
				rows.push({
					findingId: finding.id,
					title: finding.title,
					place: placeOf(finding),
					kind,
					verdicts: Object.fromEntries(VARIANTS.map((v, i) => [v, verdicts[i]])) as ConsistencyRow['verdicts'],
				})
			}
			return { model: selection.modelId, at: new Date().toISOString(), rows, variants: summarize(rows) }
		} finally {
			this.onDemandBusy.delete(busy)
		}
	}

	/**
	 * What the pull request author's replies in another reviewer's thread do about the concern (issue #195), with the
	 * model for questions. The app asks this before an automatic verdict, not you, so it isn't asked once a budget you
	 * set is reached. Any failure comes back as `kind` null, and the concern stands.
	 */
	async judgeAuthorReply(
		repoId: string,
		thread: DiscussionThread,
		author: string,
		selection: ModelSelection,
	): Promise<{ kind: AuthorReplyKind | null; reason: string; model: string }> {
		const model = selection.modelId
		const label = this.models?.label(selection.connectionId) ?? selection.connectionId
		if (this.budget?.check([{ id: selection.connectionId, label }]).over.length)
			return { kind: null, reason: 'A budget you set is reached, so the reply was not checked.', model }
		try {
			const config = await this.configFor(selection, 'question', repoId)
			const response = await config.provider.review(buildAuthorReplyRequest(thread, author), AbortSignal.timeout(120_000))
			return { ...parseAuthorReply(response.output), model }
		} catch (e) {
			return { kind: null, reason: `Not checked: ${e instanceof Error ? e.message : String(e)}`, model }
		}
	}

	/**
	 * Whether the PR author's question on a posted finding asks what it means (issue #428), with the model for questions.
	 * Null when it can't be asked now (a budget, a failure): it's asked again the next time the thread is read.
	 */
	async judgeAuthorAsk(
		repoId: string,
		thread: DiscussionThread,
		reply: DiscussionComment,
		selection: ModelSelection,
	): Promise<{ asked: boolean; reason: string } | null> {
		const label = this.models?.label(selection.connectionId) ?? selection.connectionId
		if (this.budget?.check([{ id: selection.connectionId, label }]).over.length) return null
		try {
			const config = await this.configFor(selection, 'question', repoId)
			const response = await config.provider.review(buildAuthorAskRequest(thread, reply), AbortSignal.timeout(120_000))
			return parseAuthorAsk(response.output)
		} catch {
			return null
		}
	}

	/**
	 * Whether a commit after a merge fixed a problem the pull request brought in, and how serious (issue #328), with the
	 * model for questions. Null when it can't be asked now (no model, a budget, a failure): it's asked again next time.
	 */
	async judgeMergeFix(
		repoId: string,
		input: MergeFixInput,
		selection: ModelSelection | null,
	): Promise<{ level: FixLevel; why: string } | null> {
		if (!selection) return null
		const label = this.models?.label(selection.connectionId) ?? selection.connectionId
		if (this.budget?.check([{ id: selection.connectionId, label }]).over.length) return null
		try {
			const config = await this.configFor(selection, 'question', repoId)
			const response = await config.provider.review(buildMergeFixRequest(input), AbortSignal.timeout(120_000))
			return parseMergeFix(response.output)
		} catch {
			return null
		}
	}

	/** Writes your review style note from `examples` with the model for questions (see style.ts). */
	async buildReviewStyle(examples: StyleExamples, selection: ModelSelection): Promise<string> {
		const busy = 'style'
		if (this.onDemandBusy.has(busy)) throw new AppFail('ai-busy', 'Your review style is already being built.')
		let config: RunConfig
		try {
			config = await this.configFor(selection, 'style', null)
		} catch (e) {
			throw new AppFail('ai-unavailable', e instanceof Error ? e.message : String(e))
		}
		this.onDemandBusy.add(busy)
		try {
			const response = await config.provider.review(buildStyleRequest(examples), AbortSignal.timeout(180_000))
			return parseStyle(response.output)
		} catch (e) {
			if (e instanceof AppFail) throw e
			throw new AppFail('ai-unavailable', `No style note: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			this.onDemandBusy.delete(busy)
		}
	}

	/**
	 * Groups dismissed findings and drafts a reviewer note for each group (issue #278) with the model for questions. The
	 * app asks this on its own after you dismiss, so it is skipped (null) while a budget you set is reached.
	 */
	async draftNoteGroups(input: DraftInput, selection: ModelSelection): Promise<{ groups: Array<DraftGroup>; model: string } | null> {
		const label = this.models?.label(selection.connectionId) ?? selection.connectionId
		if (this.budget?.check([{ id: selection.connectionId, label }]).over.length) return null
		const config = await this.configFor(selection, 'notes', null)
		const response = await config.provider.review(buildNoteDraftRequest(input), AbortSignal.timeout(180_000))
		return { groups: parseNoteDraft(response.output, input), model: selection.modelId }
	}

	questionsFor(repoId: string, reviewId: string): Array<CodeQuestion> {
		return this.store.read().repos[repoId]?.reviews[reviewId]?.questions ?? []
	}

	async deleteCodeQuestion(repoId: string, reviewId: string, questionId: string): Promise<Array<CodeQuestion>> {
		await this.store.update((d) => {
			const r = d.repos[repoId]?.reviews[reviewId]
			if (r?.questions) r.questions = r.questions.filter((q) => q.id !== questionId)
		})
		return structuredClone(this.questionsFor(repoId, reviewId))
	}

	/** Appends to a conversation about code in the stored review, creating it on the first message. */
	private async addCodeMessage(repoId: string, reviewId: string, id: string, anchor: Anchor, m: CodeMessage): Promise<Array<CodeQuestion>> {
		await this.store.update((d) => {
			const r = d.repos[repoId]?.reviews[reviewId]
			if (!r) return
			const list = (r.questions ??= [])
			const q = list.find((x) => x.id === id)
			if (q) q.messages.push(m)
			else list.push({ id, anchor, messages: [m] })
		})
		return structuredClone(this.questionsFor(repoId, reviewId))
	}

	/** Appends to a finding's thread in the stored run (never a stale copy), then notifies. */
	private async addMessage(repoId: string, reviewId: string, runId: string, findingId: string, m: FindingMessage): Promise<AiRun> {
		let saved: AiRun | null = null
		await this.store.update((d) => {
			const run = d.repos[repoId]?.aiRuns?.[reviewId]?.find((r) => r.id === runId)
			const f = run?.findings.find((x) => x.id === findingId)
			if (!run || !f) return
			f.thread = [...(f.thread ?? []), m]
			saved = run
		})
		if (!saved) throw new AppFail('not-found', 'That finding no longer exists.')
		const run = structuredClone(saved as AiRun)
		this.notify(run)
		return run
	}

	private runOptions(config: RunConfig): RunnerOptions {
		return {
			provider: config.provider,
			limits: config.limits,
			levels: config.levels,
			provenance: { connectionId: config.connectionId, connectionLabel: config.connectionLabel, endpoint: config.endpoint },
			concurrency: this.concurrency,
			maxAttempts: 5,
			backoffMs: defaultBackoff,
			style: this.styleText(),
		}
	}

	/** Your review style note while it is on, for the comments the AI writes for you to post. */
	private styleText(): string | null {
		const s = this.store.read().reviewStyle
		return s?.on && s.text.trim() ? s.text : null
	}

	private async launch(
		access: ComparisonAccess,
		reviewId: string,
		input: Pick<RunInput, 'scope' | 'previousFindings' | 'retry' | 'carried' | 'commitOf'>,
		options: RunnerOptions,
		connectionIds: Array<string>,
		background: string | null = null,
	): Promise<AiRun> {
		const { comparison } = access
		const repoId = comparison.repoId
		const keys =
			input.scope.kind === 'file'
				? [input.scope.fileKey]
				: input.scope.kind === 'files'
					? input.scope.fileKeys
					: comparison.files.map((f) => f.key)
		// MCP tools ride on the lookups, so they are only connected when the run offers lookups.
		const lookups = input.retry ? input.retry.run.limitsUsed?.lookups === true : options.limits.lookups !== false
		let external: ExternalTools | null = null
		if (lookups && access.tools && access.openExternal) {
			try {
				external = await access.openExternal(AbortSignal.timeout(30_000))
			} catch (e) {
				external = null
				console.warn('MCP servers could not be connected:', e)
			}
		}
		const tools = access.tools
		// An image that can't be read (removed from disk) leaves the run without images rather than failing it.
		const images = await (access.contextImages?.() ?? Promise.resolve([])).catch((e: unknown) => {
			console.warn('Context images could not be read:', e)
			return []
		})
		// A retry compares with the run its run was compared with, and only if it was.
		const pinned = input.retry ? (input.retry.run.history?.from ?? null) : null
		const history =
			input.retry && !pinned
				? null
				: await (access.findingBaseline?.(pinned) ?? Promise.resolve(null)).catch((e: unknown) => {
						console.warn('The earlier snapshot could not be compared:', e)
						return null
					})
		const circling = input.retry
			? (input.retry.run.circling ?? [])
			: await (access.circling?.() ?? Promise.resolve([])).catch((e: unknown) => {
					console.warn('Earlier rounds could not be read:', e)
					return []
				})
		this.lingering.get(reviewId)?.handle.cancel('a new run started')
		// With every slot held by runs on other reviews, this one waits its turn.
		let held = this.slots.tryTake()
		const queue = held
			? undefined
			: async (signal: AbortSignal): Promise<void> => {
					await this.slots.acquire(signal)
					held = true
				}
		const handle = startRun(
			{
				...input,
				queue,
				history,
				reviewId,
				comparison,
				loadSources: () => loadSources(access, keys),
				loadRelated: access.findRelated?.bind(access),
				loadDrift: access.loadDrift?.bind(access),
				loadFacts: access.loadFacts?.bind(access),
				loadBackground: access.loadBackground?.bind(access),
				context: access.reviewContext?.() ?? null,
				images,
				tools: tools ? (budget, mcp) => tools.call(access, budget, mcp ? external : null) : undefined,
				external,
				automatic: background !== null,
				decisions: access.pastDecisions?.() ?? [],
				fileRecords: access.fileRecords?.(),
				notes: access.reviewerNotes?.() ?? [],
				earlier: input.retry ? (input.retry.run.earlier ?? null) : (access.earlierLimitations?.() ?? null),
				circling,
			},
			options,
			(run) => void this.persist(repoId, background ? { ...run, auto: true } : run),
			this.notifyBeat,
		)
		this.active.set(reviewId, { handle, repoId, reviewId, connectionIds, background })
		this.starting.delete(reviewId)
		void handle.done.finally(() => {
			if (this.active.get(reviewId)?.handle === handle) this.active.delete(reviewId)
			if (held) this.slots.release()
		})
		// Members the run did not wait for keep its tools (MCP servers) until they are done too.
		void handle.done.then(
			(r) => {
				if (r.team?.members.some((m) => m.late && m.status === 'running'))
					this.lingering.set(reviewId, { handle, repoId, reviewId, connectionIds })
			},
			() => {},
		)
		void handle.settled.finally(() => {
			if (this.lingering.get(reviewId)?.handle === handle) this.lingering.delete(reviewId)
			void external?.close()
		})
		if (background) handle.run.auto = true
		await this.persist(repoId, handle.run)
		return handle.run
	}

	/** Cancels the runs that use this connection (disconnected, endpoint changed or key replaced). */
	cancelForConnection(connectionId: string): void {
		for (const a of this.active.values()) if (a.connectionIds.includes(connectionId)) a.handle.cancel()
		for (const a of this.lingering.values()) if (a.connectionIds.includes(connectionId)) a.handle.cancel('its connection changed')
	}

	/** Cancels the runs in a repository whose folder is going away. */
	cancelRepo(repoId: string): void {
		for (const a of this.active.values()) if (a.repoId === repoId) a.handle.cancel()
		for (const a of this.lingering.values()) if (a.repoId === repoId) a.handle.cancel('its repository was removed')
	}

	/** Cancels the run, or, once it has finished, stops the members it did not wait for. */
	cancel(runId: string): boolean {
		const h = this.byRun(runId)
		if (!h) return false
		h.cancel()
		return true
	}

	async flush(): Promise<void> {
		const handles = [...this.active.values(), ...this.lingering.values()].map((a) => a.handle)
		if (!handles.length) return
		for (const h of handles) h.cancel('Review is quitting')
		await Promise.all(handles.map((h) => h.settled.catch(() => {})))
		await this.store.flush()
	}

	/** Stores first, then notifies, so a finding is always saved before the renderer can link a comment to it. */
	private persist(repoId: string, run: AiRun): Promise<void> {
		if (this.cleared.has(run.id)) return Promise.resolve()
		return this.store
			.update((d) => {
				const repo = d.repos[repoId]
				if (!repo) return
				// A reply the run suggests is counted for Outcomes once, when first stored; a reused one keeps its record. Not an
				// automatic review's: those may go out unread, which says nothing about how you edit them.
				for (const r of run.auto ? [] : (run.replies ?? []))
					if (r.stance !== 'none' && !r.textId && !r.error && r.connectionId)
						r.textId = recordAiText(repo, {
							feature: 'suggested-reply',
							connectionId: r.connectionId,
							connectionLabel: this.models?.label(r.connectionId) ?? r.connectionId,
							model: r.model ?? '',
						}).id
				const list = (repo.aiRuns[run.reviewId] ??= [])
				const i = list.findIndex((r) => r.id === run.id)
				if (i >= 0) list[i] = run
				else list.push(run)
				// ponytail: oldest unreferenced runs are dropped past 50 per review; archive instead if history matters
				const review = repo.reviews[run.reviewId]
				const used = new Set<string>([
					...Object.keys(review?.findingDecisions ?? {}),
					...(review?.comments ?? []).flatMap((c) => (c.findingId ? [c.findingId] : [])),
					...(review?.drafts ?? []).flatMap((x) => (x.findingId ? [x.findingId] : [])),
				])
				const referencedIds = new Set(list.flatMap((r) => r.findings.map((f) => f.repeatOf).filter((x): x is string => !!x)))
				for (let i = 0; list.length > MAX_RUNS_PER_REVIEW && i < list.length - 1;) {
					const r = list[i]
					if (r.findings.some((f) => used.has(f.id) || referencedIds.has(f.id))) i++
					else list.splice(i, 1)
				}
			})
			.then(() => this.notify(run))
			.catch((e) => console.error('[ai] could not persist run', e instanceof Error ? e.message : e))
	}
}

/**
 * The passes one model runs as. Focused passes: the same model as each default role, so every pass gets only its rules
 * and files. Bugs only: one pass (or the passes that own them) with just those rules, so only they are asked and shown.
 * None: one request set with every rule.
 */
/** An on-demand check with the references in its answer to lines it was never shown or looked up (see citations.ts). */
/** Lookups for a question-sized request: whatever the model's window has left after `draft`, the request without them. */
function lookupsFor(config: RunConfig, access: ComparisonAccess, draft: ProviderRequest): ReviewTools | undefined {
	const l = config.provider.limits
	const room =
		capacityChars(l.contextWindow, outputBudget(l), draft.instructions.length + JSON.stringify(TOOL_DEFINITIONS).length) -
		draft.input.length
	return config.limits.lookups !== false && access.tools && room >= 2000 ? access.tools(lookupRoom(room)) : undefined
}

function checkedCitations(v: FindingVerification, around: Array<SeenLines>, tools: ReviewTools | undefined): FindingVerification {
	return withUnread(v, unreadRefs(verificationTexts(v), new Seen().lines([...around, ...(tools?.log.seen ?? [])])))
}

/** Each connection a run uses, once. */
function connectionsOf(configs: Array<RunConfig>): Array<{ id: string; label: string }> {
	return [...new Map(configs.map((c) => [c.connectionId, { id: c.connectionId, label: c.connectionLabel }])).values()]
}

function passRoles(
	reviewer: Extract<ReviewerChoice, { kind: 'model' }>,
): Array<{ id: string; role: string; rules: ReadonlyArray<ReviewRule> }> {
	const only = reviewer.bugsOnly ? BUGS_ONLY_RULES : null
	return reviewer.passes
		? DEFAULT_TEAM_ROLES.map((r) => ({ ...r, rules: r.rules.filter((x) => !only || only.includes(x)) })).filter((r) => r.rules.length)
		: only
			? [{ id: 'bugs-only', role: 'Bugs & security', rules: only }]
			: []
}

async function loadSources(access: ComparisonAccess, keys: Array<string>): Promise<Array<FileSource>> {
	const out: Array<FileSource> = []
	for (const key of keys) {
		const file = access.comparison.files.find((f) => f.key === key)
		if (!file) continue
		const patch = await access.loadPatch(key)
		const fullText = patch.kind === 'text' && file.oldPath && file.newPath ? await access.loadFileLines(key) : null
		out.push({ file, patch, fullText })
	}
	return out
}
