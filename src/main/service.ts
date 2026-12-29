import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type {
	AfterMergeResult,
	NoteCheck,
	NoteSuggestion,
	NoteSuggestionAction,
	NotesRepo,
	ReviewerNote,
	ReviewerNoteEdit,
	AppClone,
	AiRun,
	ConsistencyReport,
	AuthorAskCheck,
	AuthorReplyCheck,
	DiscussionThread,
	FixedPatch,
	FixedThread,
	ThreadReply,
	CarriedRun,
	FileCoverage,
	Finding,
	IncrementalOffer,
	CleanRunOutcome,
	OutcomeFilter,
	OutcomeSummary,
	Takeover,
	TakeoverInfo,
	BranchPr,
	ChangeConclusion,
	ChangeExplanation,
	CodeQuestion,
	PastDecision,
	EarlierLimitations,
	BranchPreview,
	BrowserState,
	CompareTarget,
	Comparison,
	BaseDrift,
	Discussion,
	FileLinesResult,
	FindingLevel,
	GitHubMapping,
	LoadedComparison,
	MentionUser,
	ModelSelection,
	PatchResult,
	PrDescription,
	PrDetail,
	OverlapPr,
	PrGraph,
	PrPage,
	PrQuery,
	RepoInfo,
	RepoSession,
	RepoTab,
	Review,
	ReviewComment,
	ReviewContext,
	ContextImage,
	ReviewEvent,
	SummaryRewrite,
	ReviewerChoice,
	RunEstimate,
	ReviewRule,
	ReviewStyle,
	ReviewedPr,
	StylePr,
	ReviewTarget,
	SearchSlot,
	Side,
	FileReach,
	SymbolHit,
	SymbolKind,
	StackedBase,
	SymbolLookup,
	ReviewAiTexts,
	PyImportRef,
	TargetProbe,
	MergeScoreView,
	MergeOutcome,
	MergeFix,
	MergedPr,
	FixLevel,
	CirclingFile,
	PrAiReview,
} from '../shared/types.ts'
import {
	MAX_REVIEWER_NOTES,
	MAX_STEP_COMMITS,
	targetKey,
	type CommitCheck,
	type CommitCheckEstimate,
	type Anchor,
	type CommitEntry,
	type FindingVerification,
	type CommitList,
	type CommitView,
	commitRunKey,
	changeRisk,
} from '../shared/types.ts'
import type { CommitCheckInput } from './ai/commitCheck.ts'
import { circlingFiles } from './ai/decisions.ts'
import { exampleCount, MIN_EXAMPLES, newExamplesSince, STYLE_REFRESH_EVERY, styleBasis, styleExamples } from './ai/style.ts'
import {
	aheadBehind,
	commitsSince,
	AppFail,
	checkoutWorktree,
	removeWorktree,
	cloneGitHub,
	compareBranches,
	compareCommits,
	changesBetween,
	commitBody,
	commitsUpTo,
	commitMessages,
	listCommits,
	isSha,
	compareSnapshot,
	ensureCommits,
	filesAt,
	findRoot,
	isAncestor,
	isManagedClone,
	isPartialClone,
	setAppCloneRoots,
	mergeBase,
	ObjectUnavailable,
	pathsAt,
	readAt,
	readBlob,
	readPatch,
	readPatchBetween,
	readRepo,
	resolveBranchTarget,
	changesOf,
	sharedCommits,
	shortRef,
	git,
	type ComparisonData,
} from './git.ts'
import { findTakeover, takeoverFact, uncreditedAuthors } from './takeover.ts'
import { Mapper } from './linemap.ts'
import { hiddenInHunks, type HiddenLine } from '../shared/hiddenChars.ts'
import { OVERLAP_CONCLUSION_PRS, OVERLAP_DIFF_CHARS, OVERLAP_MAX_PRS, overlaps } from './overlap.ts'
import type { SinceReview } from '../shared/rangeDiff.ts'
import { lineUpCommits } from './sinceReview.ts'
import { cherryPickedFrom, type Backports } from '../shared/backports.ts'
import { findOriginals, MAX_OWN_COMMITS } from './backports.ts'
import { foldFixups } from './fixupFold.ts'
import { shiftRange, type CommitFileMap } from '../shared/commitStep.ts'
import { codeAround } from './ai/ask.ts'
import { authorAskCandidates } from './ai/authorAsk.ts'
import { errorOf, type GitHubService, type LinkedIssue } from './github.ts'
import { parsePatch, pickSection } from './patch.ts'
import { Publisher } from './publish.ts'
import { carryComments } from './carry.ts'
import { discussionOf, placeThreads } from './discussion.ts'
import { findReach } from './ai/reach.ts'
import { findRelated } from './ai/related.ts'
import { findImporters } from './ai/imports.ts'
import { MAX_EXAMPLE_CHARS } from './ai/reproduce.ts'
import { findSymbol, MAX_SYMBOL_HITS, pythonModuleFiles, type SymbolFrom } from './symbols.ts'
import { aiTextOf, citationResult, flagText, markReplySent, storeCitations } from './ai/aiText.ts'
import { findCitations, resolveCitations } from './ai/rewrite.ts'
import { issueRefs } from './ai/background.ts'
import { ContextImages, isImageType } from './contextImages.ts'
import { loadFacts, readMachineFiles } from './ai/facts.ts'
import type { MachineFile } from '../shared/machineFiles.ts'
import { fileRecords, noteChecks, summarizeOutcomes } from './ai/outcomes.ts'
import { addedRanges, AFTER_MERGE_DAYS, followAfterMerge, revertOf, type FollowTarget, type MergedRef } from './afterMerge.ts'
import { cleanRunOutcome, isCleanRun } from './cleanRuns.ts'
import type { MergeFixInput } from './ai/mergeFix.ts'
import { createReviewTools } from './ai/lookup.ts'
import type { McpService } from './ai/mcp.ts'
import type { AiController, ComparisonAccess } from './ai/controller.ts'
import { CI_FAILED, CI_PASSED, tallyChecks, type HeadChecks } from '../shared/ci.ts'
import { readBaseChecks, type BaseChecks } from './baseCi.ts'
import { autoAddFindings, autoMark, findingRoots, findingState, snapshotAi, withoutFindings } from '../shared/findings.ts'
import {
	dataScore,
	finalScore,
	MERGE_OUTCOME_DAYS,
	mergeOutcomes,
	trackRecord,
	tuneWeights,
	worstFix,
	type MergeFactors,
} from '../shared/mergeScore.ts'
import { publicRepo, screenFinding, screenReply } from '../shared/screen.ts'
import {
	canMarkSeen,
	inboxStatus,
	requestCount,
	sortInbox,
	waitsForYou,
	watchKey,
	withSeen,
	type HomeInbox,
	type WatchedPr,
} from '../shared/inbox.ts'
import type { MyReview } from '../shared/prStack.ts'
import { notesKeyOf, type RepoState, type ReviewStore, type StoreData } from './store.ts'
import { EVERYWHERE, maxNotes, notesKeysFor, wideScope } from '../shared/notes.ts'
import { applyGroups, bucketsToCheck, collectDismissals, draftInputFor, freeDismissals } from './notePatterns.ts'

import { aiStartScope, anchor, reviewUpdate } from './validate.ts'
import {
	carriedViewed,
	carryFindings,
	citersOfChangedFiles,
	mergeRechecks,
	planIncremental,
	trustGap,
	usersOfChangedNames,
} from './ai/incremental.ts'
import { findingBaseline, type Baseline } from './ai/history.ts'
import { loadFixedPatch } from './fixedPatch.ts'
import { fixedThread, fixedThreadCandidates, MAX_FIXED_CHECKS } from './fixedThreads.ts'
import { replyRows } from './threadReplies.ts'
import { CONVERSATION_THREAD, replyText } from '../shared/conversation.ts'
import { newestComment, othersConcerns } from './autoReview.ts'
import type { ContextFact, FileSource } from './ai/context.ts'

const PATCH_LIMIT = 1024 * 1024 // 1 MB of patch text renders normally
const PATCH_FORCE_LIMIT = 16 * 1024 * 1024
const CHANGED_LINES_LIMIT = 10_000
const FILE_LINES_LIMIT = 8 * 1024 * 1024
const MAX_DRIFT_PATHS = 500 // the pull request's files given to git log; a bigger PR is checked on its first ones
const MAX_DRIFT_COMMITS = 20 // base-branch commits listed
const PR_ATTEMPTS = 3
const MAX_EARLIER_LIMITATIONS = 12
const MAX_COMMIT_BODY = 4000
const MAX_EARLIER_COMMITS = 60
// How long after a dismissal the app looks for a pattern (issue #278): time to add a note to it.
const NOTE_CHECK_DELAY_MS = 30_000

/**
 * The notes an AI review of one commit is given: which commit of how many, its message, the earlier commits' subjects
 * (so it knows what was done before), then your own notes for the review.
 */
export function commitRunNotes(view: CommitView, index: number, commits: Array<CommitEntry>, yours: string): string {
	const body = view.body.length > MAX_COMMIT_BODY ? `${view.body.slice(0, MAX_COMMIT_BODY)}\n(message cut)` : view.body
	const earlier = index > 0 ? commits.slice(Math.max(0, index - MAX_EARLIER_COMMITS), index) : []
	return [
		`This review covers one commit${index >= 0 ? `, commit ${index + 1} of ${commits.length}` : ''}, on its own diff. Later commits may change this code again; judge this commit as it is, and do not guess about what comes after it.`,
		'',
		'The commit message:',
		view.entry.subject,
		...(body ? ['', body] : []),
		...(view.entry.folded
			? [
					'',
					'Its fixup commits are folded in, as they would be squashed into it before merging, so this is the commit in its final form:',
					...view.entry.folded.fixups.map((f) => `- ${f.subject}`),
				]
			: []),
		...(earlier.length
			? [
					'',
					`The commits before it, oldest first${index > earlier.length ? ` (the last ${earlier.length})` : ''}:`,
					...earlier.map((c) => `- ${c.subject}`),
				]
			: []),
		...(yours.trim() ? ['', 'The reviewer’s own notes for this pull request:', yours.trim()] : []),
	].join('\n')
}

function blobLines(buf: Buffer, truncated: boolean): FileLinesResult {
	if (truncated) return { kind: 'too-large', reason: `File exceeds ${mb(FILE_LINES_LIMIT)}` }
	if (buf.subarray(0, 8000).includes(0)) return { kind: 'binary' }
	const lines = buf.toString('utf8').split('\n')
	if (lines[lines.length - 1] === '') lines.pop()
	return { kind: 'text', lines: lines.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l)) }
}

export function defaultBrowserState(): BrowserState {
	return {
		view: 'browse',
		section: 'prs',
		prFilter: 'open',
		prQuery: '',
		branchQuery: '',
		selected: null,
		baseRef: null,
		expanded: ['sec:pinned', 'sec:local', 'sec:remotes'],
		pinned: [],
		scroll: {},
		prStacks: false,
	}
}

/** Repository reads and review persistence. Only repositories the user opened (or previously opened) can be addressed. */
export class ReviewService {
	private repos = new Map<string, RepoInfo>()
	private comparisons = new Map<string, ComparisonData>()
	private driftTips = new Map<string, string>() // by review: the base branch head a run read, for the lookups' "tip" version
	private takeoverHeads = new Map<string, string>() // by review: the head of the pull request it takes over, for version "original"
	// Commits opened on their own (parent..sha), most recent last; only the diff reads use them.
	private commitViews = new Map<string, ComparisonData>()
	// The commits to step through, fixups folded or not, by "root|base..head|separate" (folding writes stand-in commits).
	private stepLists = new Map<string, Promise<{ steps: Array<CommitEntry>; folded: number }>>()
	private separateFixups = new Set<string>() // reviews whose fixup! commits you asked to see on their own, this session
	private defaultBranches = new Map<string, string>() // GitHub repository → its default branch
	private originalPulls = new Map<string, { number: number; title: string; url: string } | null>() // "repo@commit" → its pull request
	private commitMappers = new Map<string, Mapper>() // "commit view id>head sha" → its line map, which caches what it reads
	private store: ReviewStore
	private images: ContextImages
	private watched: { at: number; prs: Array<WatchedPr> } | null = null
	private ai: AiController | null = null
	private mcp: McpService | null = null
	// Reviewer note suggestions (issue #278): the model for questions, who to tell, and the checks waiting or running by key.
	private notePatterns: { model: () => ModelSelection | null; changed: (key: string) => void } | null = null
	private noteTimers = new Map<string, ReturnType<typeof setTimeout>>()
	private noteChecking = new Map<string, Promise<void>>()
	// Posted findings the PR author asked about (issue #428): the model for questions, and the threads being judged now.
	private askModel: (() => ModelSelection | null) | null = null
	private askJudging = new Set<string>()
	private github: GitHubService | null
	private loadGen = 0
	private opening: AbortController | null = null
	private searching = new Map<SearchSlot, AbortController>()
	private publisher: Publisher | null
	private branchPrs = new Map<string, { at: number; value: BranchPr }>()
	private unseenComments = new Map<string, Set<string>>() // review id → comments an automatic review added
	private baseCi = new Map<string, BaseChecks | null>() // "repo@merge base" → its control, once every check there has finished

	constructor(store: ReviewStore, github: GitHubService | null = null) {
		this.store = store
		this.images = new ContextImages(join(store.dir, 'context-images'))
		this.github = github
		this.publisher = github && new Publisher(store, github, (reviewId, key) => this.hunksFor(reviewId, key))
	}

	/** The 3-line-context hunks GitHub shows for a file, or null when it has no text diff (binary, too large). */
	private async hunksFor(reviewId: string, fileKey: string) {
		const data = this.comparisons.get(reviewId)
		if (!data) throw new AppFail('not-found', 'Open this review before publishing it.')
		const stack = data.comparison.stackedOn
		if (!stack) {
			const p = await this.loadPatch(reviewId, fileKey, false)
			return p.kind === 'text' ? p.hunks : null
		}
		// GitHub diffs this PR from the merge base, not from the merged PR's last commit, so lines are placed on that diff.
		const { file } = this.file(reviewId, fileKey)
		if (file.binary || !file.newPath) return null
		const { text, truncated } = await readPatchBetween(
			data.root,
			stack.githubBaseSha,
			data.comparison.headSha,
			file.newPath,
			PATCH_FORCE_LIMIT,
		)
		if (truncated) return null
		const section = parsePatch(text).find((s) => !s.isDeleted)
		if (!section) return []
		if (section.binary) return null
		// Its old side is the code before the merged PR, which this comparison's old line numbers don't describe.
		return section.hunks.map((h) => ({ ...h, lines: h.lines.map((l) => ({ ...l, oldNo: null })) }))
	}

	private requirePublisher(repoId: string): Publisher {
		this.repo(repoId)
		if (!this.publisher) throw new AppFail('github-failed', 'GitHub is not available.')
		return this.publisher
	}

	publishPlan(repoId: string, reviewId: string) {
		return this.requirePublisher(repoId).plan(repoId, reviewId)
	}

	publishComments(repoId: string, reviewId: string, commentIds: ReadonlyArray<string>, outsideDiff: 'file' | 'skip') {
		return this.requirePublisher(repoId).publish(repoId, reviewId, commentIds, outsideDiff)
	}

	submitReview(repoId: string, reviewId: string, event: ReviewEvent, body: string) {
		return this.requirePublisher(repoId).submit(repoId, reviewId, event, body)
	}

	async replyToThread(repoId: string, reviewId: string, threadId: string, body: string, resolve: boolean): Promise<void> {
		this.repo(repoId)
		const pr = this.store.read().repos[repoId]?.reviews[reviewId]?.pr
		if (!pr) throw new AppFail('not-found', 'Open this pull request review first.')
		// Read before posting: once your reply is the newest comment, the suggestion and what it closes are no longer offered.
		const closes =
			threadId === CONVERSATION_THREAD && resolve
				? ((await this.threadReplies(repoId, reviewId)).find((r) => r.threadId === CONVERSATION_THREAD)?.closes ?? [])
				: []
		return this.postReply(pr, threadId, body, resolve, closes)
	}

	/**
	 * A reply in the pull request's conversation (issue #398) is a new comment there; `resolve` there resolves `closes`,
	 * your threads it agrees are settled (issue #403). One that can't be resolved stays open: the reply is already out.
	 */
	private async postReply(
		pr: { repo: string; number: number },
		threadId: string,
		body: string,
		resolve: boolean,
		closes: Array<string> = [],
	): Promise<void> {
		const gh = this.requireGitHub()
		if (threadId !== CONVERSATION_THREAD) return gh.replyToThread(pr.repo, pr.number, threadId, body, resolve)
		if (!body.trim()) throw new AppFail('invalid-input', 'Write a reply first.')
		await gh.commentOnPr(pr.repo, pr.number, body)
		if (resolve)
			for (const id of closes)
				await gh.replyToThread(pr.repo, pr.number, id, '', true).catch((e) => console.warn('A thread could not be resolved:', e))
	}

	/**
	 * Your open threads from findings that the newest finished run of this review found gone (issue #193), each with its
	 * double-check and the commit to name when replying. Empty for a branch review or when GitHub can't be read.
	 */
	async fixedThreads(repoId: string, reviewId: string): Promise<Array<FixedThread>> {
		this.repo(repoId)
		const run = this.newestFinished(repoId, reviewId)
		const review = this.store.read().repos[repoId]?.reviews[reviewId]
		const data = this.comparisons.get(reviewId)
		if (!run?.history || !review?.pr || !data || !run.history.gone.some((g) => g.state === 'fixed' && g.comment)) return []
		const d = await this.prDiscussion(repoId, reviewId)
		if (d.status === 'unavailable') return []
		const from = run.history.from.headSha
		const rows: Array<FixedThread> = []
		for (const c of fixedThreadCandidates(run, review, d)) {
			const a = c.gone.at ?? c.gone.finding.anchor
			const path = a.newPath ?? a.oldPath
			// The one commit since the earlier snapshot that touched the file, when there is exactly one; else the head.
			let commit = run.headSha
			if (path && !run.history.rewritten) {
				const touched = await commitsSince(data.root, from, run.headSha, [path], 2).catch(() => null)
				if (touched?.touching === 1 && touched.commits[0]) commit = touched.commits[0].sha
			}
			rows.push(fixedThread(run.id, c, commit, from))
		}
		const skipped = review.skippedReplies ?? {}
		return rows.filter((r) => skipped[r.threadId] !== r.newest)
	}

	/** The replies the newest finished run suggests that are still worth sending (see replyRows). */
	async threadReplies(repoId: string, reviewId: string): Promise<Array<ThreadReply>> {
		this.repo(repoId)
		const run = this.newestFinished(repoId, reviewId)
		if (!run?.replies?.some((r) => r.stance !== 'none')) return []
		const d = await this.prDiscussion(repoId, reviewId)
		if (d.status === 'unavailable') return []
		return replyRows(run, d, this.store.read().repos[repoId]?.reviews[reviewId]?.skippedReplies)
	}

	/**
	 * Posts the replies automatic review run `runId` suggests (issue #356, Submit mode), each under the AI mark, one at a
	 * time; an agreeing reply in a thread you started resolves it, and one in the conversation the threads it closes. A reply with a sign screenReply looks for, or one GitHub
	 * refuses, isn't posted: it stays offered in the review for you. Only replies still current are posted (see replyRows).
	 */
	async postAutoReplies(repoId: string, reviewId: string, runId: string): Promise<{ posted: number; held: number }> {
		const run = this.store.read().repos[repoId]?.aiRuns[reviewId]?.find((r) => r.id === runId)
		const review = this.store.read().repos[repoId]?.reviews[reviewId]
		const out = { posted: 0, held: 0 }
		if (!run?.replies?.some((r) => r.stance !== 'none') || !review?.pr) return out
		const d = await this.prDiscussion(repoId, reviewId)
		if (d.status === 'unavailable') return out
		for (const r of replyRows(run, d, review.skippedReplies)) {
			if (r.held || screenReply(r.reply, review.pr.repo).length) {
				out.held++
				continue
			}
			try {
				const body = `${autoMark(r.model ?? run.model)}\n\n${replyText(r)}`
				await this.postReply(review.pr, r.threadId, body, (r.yours && r.stance === 'settled') || !!r.closes?.length, r.closes)
				out.posted++
			} catch (e) {
				console.warn('A suggested reply could not be posted:', e)
				out.held++
			}
		}
		return out
	}

	/** You skipped the reply offered in `threadId` at comment `newest`: not offered again until someone writes there. */
	async skipThreadReply(repoId: string, reviewId: string, threadId: string, newest: string): Promise<void> {
		this.repo(repoId)
		await this.store.update((d) => {
			const r = d.repos[repoId]?.reviews[reviewId]
			if (r) r.skippedReplies = { ...(r.skippedReplies ?? {}), [threadId]: newest }
		})
	}

	/**
	 * What changed at gone finding `findingId` of run `runId` between the head it was raised on and the run's (issue
	 * #215), for checking a "fixed" verdict by eye. Read from Git; no model is asked.
	 */
	async fixedPatch(repoId: string, reviewId: string, runId: string, findingId: string): Promise<FixedPatch> {
		this.repo(repoId)
		const run = this.store.read().repos[repoId]?.aiRuns[reviewId]?.find((r) => r.id === runId)
		const gone = run?.history?.gone.find((g) => g.finding.id === findingId)
		if (!run?.history || !gone) throw new AppFail('not-found', 'That finding is no longer listed as gone.')
		const data = this.loaded(reviewId)
		const rewritten = run.history.rewritten ? { base: data.comparison.headSha === run.headSha ? data.comparison.baseSha : null } : false
		return loadFixedPatch(data.root, run.history.from.headSha, run.headSha, gone, rewritten)
	}

	/**
	 * After run `runId` finishes: double-checks the gone findings behind your open threads (at most MAX_FIXED_CHECKS), so
	 * the review can offer to resolve the confirmed ones. Started by the app, so a budget you set stops it.
	 */
	async checkFixedThreads(repoId: string, reviewId: string, runId: string, picked: ModelSelection | null): Promise<void> {
		if (this.newestFinished(repoId, reviewId)?.id !== runId) return
		const ids = (await this.fixedThreads(repoId, reviewId))
			.filter((r) => r.state === 'unchecked')
			.map((r) => r.findingId)
			.slice(0, MAX_FIXED_CHECKS)
		if (!ids.length) return
		const { ai, access } = this.aiAccess(reviewId)
		await ai.checkFixedMany(access, reviewId, runId, ids, picked)
	}

	/**
	 * What the PR author's replies do in other reviewers' `threads` (see AutoReviewDeps.judgeReplies, issue #195). A
	 * judgement of the same newest comment is reused; new ones are kept on the review. One that couldn't be made (no model
	 * for questions, a budget, a failure) isn't kept, so it's asked again next time, and its concern stands meanwhile.
	 */
	async judgeAuthorReplies(
		repoId: string,
		reviewId: string,
		threads: Array<DiscussionThread>,
		author: string,
		selection: ModelSelection | null,
	): Promise<Record<string, AuthorReplyCheck>> {
		const kept = this.store.read().repos[repoId]?.reviews[reviewId]?.authorReplies ?? {}
		const out: Record<string, AuthorReplyCheck> = {}
		const fresh: Array<AuthorReplyCheck> = []
		for (const t of threads) {
			const newest = newestComment(t)
			if (!newest) continue
			const had = kept[t.id]
			if (had && had.newest === newest && had.kind !== null) {
				out[t.id] = had
				continue
			}
			const judged =
				!selection || !this.ai
					? { kind: null, reason: 'No model for questions is set, so the reply was not checked.', model: null }
					: t.commentsOmitted
						? { kind: null, reason: 'GitHub left some of its comments out, so the reply was not checked.', model: null }
						: await this.ai.judgeAuthorReply(repoId, t, author, selection)
			const check: AuthorReplyCheck = { threadId: t.id, newest, at: new Date().toISOString(), ...judged }
			out[t.id] = check
			if (check.kind !== null) fresh.push(check)
		}
		if (fresh.length)
			await this.store.update((d) => {
				const r = d.repos[repoId]?.reviews[reviewId]
				if (r) r.authorReplies = { ...(r.authorReplies ?? {}), ...Object.fromEntries(fresh.map((c) => [c.threadId, c])) }
			})
		return out
	}

	/**
	 * Judges, in the background, the PR author's first-reply questions on posted findings (issue #428) and keeps each
	 * answer on the snapshot the finding's comment was made in. One that couldn't be judged is asked again next read.
	 */
	private async judgeAuthorAsks(repoId: string, author: string | null, threads: Array<DiscussionThread>): Promise<void> {
		const selection = this.askModel?.() ?? null
		const reviews = Object.values(this.store.read().repos[repoId]?.reviews ?? {})
		if (!author || !selection || !this.ai) return
		for (const c of authorAskCandidates(reviews, threads, author)) {
			if (this.askJudging.has(c.thread.id)) continue
			this.askJudging.add(c.thread.id)
			try {
				const judged = await this.ai.judgeAuthorAsk(repoId, c.thread, c.reply, selection)
				if (!judged) continue
				const check: AuthorAskCheck = {
					threadId: c.thread.id,
					findingId: c.findingId,
					reply: c.reply.id,
					...judged,
					model: selection.modelId,
					at: new Date().toISOString(),
				}
				await this.store.update((d) => {
					const r = d.repos[repoId]?.reviews[c.reviewId]
					if (r) r.authorAsks = { ...(r.authorAsks ?? {}), [check.threadId]: check }
				})
			} finally {
				this.askJudging.delete(c.thread.id)
			}
		}
	}

	/**
	 * The merge score as it stands now (issue #328): the data score from the newest finished run's findings, CI, other
	 * reviewers' threads, hidden characters, base-branch drift and file risk, and the conclusion's AI score when it judged
	 * this head. Reads GitHub but asks no model: replies in others' threads count as judged only when a judgement was kept.
	 */
	async mergeScore(repoId: string, reviewId: string, signal?: AbortSignal): Promise<MergeScoreView> {
		const stored = this.store.read().repos[repoId]?.reviews[reviewId]
		if (!stored) throw new AppFail('not-found', 'Open this review first.')
		const tuning = tuneWeights(mergeOutcomes(Object.values(this.store.read().repos)))
		const factors = tuning.state === 'tuned' ? tuning.factors : {}
		const { score, parts } = await this.mergeData(repoId, reviewId, signal, factors)
		const v = stored.conclusion?.merge ?? null
		const verdict = v && v.head === stored.headSha ? v : null
		const final = verdict ? finalScore(score, verdict) : null
		// The score you saw last for this head is the one its outcome is held against once it merges.
		const seen = stored.mergeSeen
		if (!seen || seen.head !== stored.headSha || seen.data !== score || seen.final !== final)
			await this.store.update((d) => {
				const r = d.repos[repoId]?.reviews[reviewId]
				if (r)
					r.mergeSeen = {
						head: stored.headSha,
						data: score,
						final,
						at: new Date().toISOString(),
						parts: parts.map((x) => ({ key: x.key, base: x.base })),
					}
			})
		const repos = Object.values(this.store.read().repos)
		const record = trackRecord(final ?? score, mergeOutcomes(repos.filter((r) => r.repoId === repoId)), mergeOutcomes(repos))
		return { data: score, parts, final, verdict, tuned: tuning.state === 'tuned', factors, record }
	}

	/** `factors`: the tuned weights (see tuneWeights); worked out from the store when not given. */
	async mergeData(repoId: string, reviewId: string, signal?: AbortSignal, factors?: MergeFactors): Promise<ReturnType<typeof dataScore>> {
		if (!factors) {
			const tuning = tuneWeights(mergeOutcomes(Object.values(this.store.read().repos)))
			factors = tuning.state === 'tuned' ? tuning.factors : {}
		}
		const stored = this.store.read().repos[repoId]?.reviews[reviewId]
		if (!stored) throw new AppFail('not-found', 'Open this review first.')
		const run = this.newestFinished(repoId, reviewId)
		const runs = this.store.read().repos[repoId]?.aiRuns[reviewId] ?? []
		const roots = findingRoots(runs)
		const byId = new Map(runs.flatMap((r) => r.findings.map((f) => [f.id, f] as const)))
		const risk = new Map((run?.coverage.files ?? []).map((f) => [f.fileKey, f.risk?.level ?? null]))
		const findings = (run?.findings ?? [])
			.filter((f) => !f.mergedInto && !f.heldBack && findingState(stored, roots, f, byId) !== 'dismissed')
			.filter((f) => !(f.verification?.verdict === 'wrong' && !f.verification.error) && f.debate?.outcome !== 'withdrawn')
			.map((f) => ({ title: f.title, severity: f.severity, losesData: !!f.reach?.losesData, fileRisk: risk.get(f.anchor.fileKey) ?? null }))
		const pr = stored.pr
		const [ci, others, hidden, drift] = await Promise.all([
			pr ? this.headChecks(repoId, reviewId).catch(() => null) : undefined,
			pr
				? this.prDiscussion(repoId, reviewId).then(
						(d) => {
							if (d.status === 'unavailable') return null
							const o = othersConcerns(d, {
								viewer: this.github?.status().login ?? null,
								author: pr.author ?? null,
								botChecks: run?.botChecks ?? [],
								replies: stored.authorReplies ?? {},
							})
							return { changes: o.changes.length, threads: o.threads.length, bots: o.bots.length }
						},
						() => null,
					)
				: undefined,
			this.hiddenChars(reviewId).then(
				(l) => l.length,
				() => 0,
			),
			pr
				? this.baseDrift(repoId, reviewId, signal).then(
						(d) => (d.error ? null : d.touching),
						() => null,
					)
				: null,
		])
		return dataScore({ findings, ci, others, hidden, drift, risk: changeRisk(run?.coverage.files ?? []) }, factors)
	}

	private newestFinished(repoId: string, reviewId: string): AiRun | null {
		const runs = this.store.read().repos[repoId]?.aiRuns[reviewId] ?? []
		return [...runs].reverse().find((r) => (r.status === 'completed' || r.status === 'partial') && !r.commitOf) ?? null
	}

	/** People who can be @mentioned in the open PR review's repository; empty without a token (GitHub needs one). */
	async mentionable(repoId: string, reviewId: string, query: string): Promise<Array<MentionUser>> {
		this.repo(repoId)
		const pr = this.store.read().repos[repoId]?.reviews[reviewId]?.pr
		if (!pr) throw new AppFail('not-found', 'Open this pull request review first.')
		return this.requireGitHub().mentionable(pr.repo, query)
	}

	/**
	 * The open PR review's existing activity on GitHub, placed on this snapshot. Read-only, and never fatal: a failed
	 * read comes back as `unavailable` so the UI never implies the PR has no history.
	 */
	async prDiscussion(repoId: string, reviewId: string): Promise<Discussion> {
		this.repo(repoId)
		const stored = this.store.read().repos[repoId]?.reviews[reviewId]
		const data = this.comparisons.get(reviewId)
		if (!stored?.pr || !data) throw new AppFail('not-found', 'Open this pull request review first.')
		const empty = { threads: 0, comments: 0, reviews: 0, conversation: 0 }
		try {
			const activity = await this.requireGitHub().activity(stored.pr.repo, stored.pr.number)
			const d = discussionOf(data.comparison, activity, await placeThreads(data.root, data.comparison, activity))
			this.judgeAuthorAsks(repoId, stored.pr.author ?? null, d.threads).catch((e) =>
				console.warn('Author questions could not be checked:', e),
			)
			return d
		} catch (e) {
			const reason = `The existing discussion couldn't be read from GitHub, so earlier comments may exist that aren't shown. ${errorOf(e).message}`
			return {
				status: 'unavailable',
				reason,
				fetchedAt: new Date().toISOString(),
				prHead: null,
				threads: [],
				reviews: [],
				conversation: [],
				omitted: empty,
			}
		}
	}

	/**
	 * For a pull request run: the base-branch commits since it branched off that touch its files, then those touching
	 * `used` (files of code the change uses, from the related code), as the "Since this pull request branched" fact rule
	 * "drift" works from. Remembers the base branch's head for the lookups' "tip" version. Null when nothing moved.
	 */
	private async driftFact(repoId: string, reviewId: string, used: Array<string>, signal?: AbortSignal): Promise<ContextFact | null> {
		const d = await this.baseDrift(repoId, reviewId, signal)
		if (d.error || !d.tip || !d.behind) return null
		this.driftTips.set(reviewId, d.tip)
		const data = this.comparisons.get(reviewId)!
		const changed = new Set(data.comparison.files.flatMap((f) => [f.oldPath, f.newPath]).filter((p): p is string => !!p))
		const others = [...new Set(used)].filter((p) => !changed.has(p)).slice(0, MAX_DRIFT_PATHS)
		const u = others.length ? await commitsSince(this.repo(repoId).root, d.mergeBase, d.tip, others, MAX_DRIFT_COMMITS, signal) : null
		const usedCommits = (u?.commits ?? []).filter((c) => !d.commits.some((x) => x.sha === c.sha))
		if (!d.commits.length && !usedCommits.length) return null
		const line = (c: BaseDrift['commits'][number]): string =>
			`- ${c.sha.slice(0, 7)} ${c.subject} (${c.author}, ${c.at.slice(0, 10)}): ${c.files.join(', ')}`
		const text = [
			...(d.commits.length
				? [
						`Commits that touch files this pull request changes (${d.touching}${d.touching > d.commits.length ? `, newest ${d.commits.length} listed` : ''}):`,
						...d.commits.map(line),
					]
				: []),
			...(usedCommits.length
				? ['Commits that touch code this pull request uses, in files it does not change:', ...usedCommits.map(line)]
				: []),
		].join('\n')
		return {
			kind: 'drift',
			title: `Since this pull request branched (${d.baseRef} moved from ${d.mergeBase.slice(0, 7)} to ${d.tip.slice(0, 7)}: ${d.behind} commit${d.behind === 1 ? '' : 's'})`,
			text,
			fileKeys: null,
		}
	}

	/**
	 * The pull request this review's pull request takes over (see findTakeover), read from GitHub; `threads` also reads
	 * the review threads still open there. Null when it takes none over.
	 */
	private async findTakeoverOf(repoId: string, reviewId: string, threads: boolean, signal?: AbortSignal): Promise<Takeover | null> {
		const data = this.comparisons.get(reviewId)
		const pr = data?.comparison.pr
		const gh = this.github
		if (!pr || !gh) return null
		return findTakeover(
			{ repo: pr.repo, number: pr.number, body: pr.body ?? '' },
			{
				detail: (n) => gh.detail(pr.repo, n, signal),
				isIssue: (n) => gh.isIssue(pr.repo, n, signal),
				...(threads ? { activity: (n: number) => gh.activity(pr.repo, n, signal) } : {}),
				// The original's commits are fetched by id, like the pull request's own; nothing is checked out.
				shared: async (d) => {
					const repo = this.repo(repoId)
					await ensureCommits(repo.root, fetchRemote(repo, [d.repo]), [d.baseSha, d.headSha], signal)
					return sharedCommits(
						repo.root,
						{ base: d.baseSha, head: d.headSha },
						{ base: data.comparison.baseSha, head: data.comparison.headSha },
					)
				},
			},
		)
	}

	/**
	 * For the PR info: the pull request this one takes over, and who wrote the original's commits without credit here
	 * (issue #168). Shown in the app only, never posted. Reading the commits failing leaves `uncredited` null.
	 */
	async takeoverInfo(repoId: string, reviewId: string): Promise<TakeoverInfo | null> {
		this.repo(repoId)
		const pr = this.comparisons.get(reviewId)?.comparison.pr
		const t = await this.findTakeoverOf(repoId, reviewId, false)
		if (!t || !pr) return null
		if (t.status === 'unreadable')
			return {
				number: t.number,
				url: `https://github.com/${t.repo}/pull/${t.number}`,
				title: null,
				how: t.how,
				unreadable: t.reason,
				uncredited: null,
			}
		const o = t.original
		const gh = this.requireGitHub()
		const uncredited = await Promise.all([gh.prCommits(o.repo, o.number), gh.prCommits(pr.repo, pr.number)])
			.then(([theirs, ours]) => uncreditedAuthors(theirs, ours))
			.catch(() => null)
		return { number: o.number, url: o.url, title: o.title, how: o.how, unreadable: null, uncredited }
	}

	/** Files the open pull request adds or changes that run on the machine of whoever opens the folder (issue #443). */
	async machineFiles(repoId: string, reviewId: string): Promise<Array<MachineFile>> {
		this.repo(repoId)
		const data = this.comparisons.get(reviewId)
		if (!data?.comparison.pr) throw new AppFail('not-found', 'Open this pull request review first.')
		const c = data.comparison
		return readMachineFiles(data.root, c.baseSha, c.headSha, c.files)
	}

	/**
	 * Other open pull requests into the same base that change some of the same files (issue #304), most shared files
	 * first. Null when the PR isn't in the mapped repository's open PRs, or there's no GitHub token.
	 */
	async overlappingPrs(repoId: string, reviewId: string): Promise<Array<OverlapPr> | null> {
		this.repo(repoId)
		const data = this.comparisons.get(reviewId)
		const pr = data?.comparison.pr
		if (!pr) throw new AppFail('not-found', 'Open this pull request review first.')
		const repo = this.githubRepoFor(repoId)
		if (repo.toLowerCase() !== pr.repo.toLowerCase()) return null
		const gh = this.requireGitHub()
		const graph = await gh.openPrGraph(repo)
		const self = graph?.nodes.find((n) => n.number === pr.number)
		if (!graph || !self) return null
		// The graph is newest first, so a busy base keeps the PRs being worked on now.
		const others = graph.nodes.filter((n) => n.number !== pr.number && n.baseRef === self.baseRef).slice(0, OVERLAP_MAX_PRS)
		if (!others.length) return []
		const files = await gh.prFilePaths(repo, others)
		const own = data.comparison.files.flatMap((f) => [f.newPath, f.oldPath].filter((p): p is string => !!p))
		return overlaps(
			own,
			others.map((n) => ({ ...n, paths: files.get(n.number) ?? [] })),
		)
	}

	/**
	 * The overlapping PRs (see overlappingPrs) for the Conclusion: each one's description and its diffs for the shared
	 * files, the most shared first. Null when none overlap.
	 */
	private async overlapFact(repoId: string, reviewId: string, signal?: AbortSignal): Promise<{ title: string; text: string } | null> {
		const prs = (await this.overlappingPrs(repoId, reviewId))?.slice(0, OVERLAP_CONCLUSION_PRS)
		if (!prs?.length) return null
		const repo = this.githubRepoFor(repoId)
		const gh = this.requireGitHub()
		const clip = (t: string, max: number): string => (t.length > max ? `${t.slice(0, max)}\n…(cut)` : t)
		const parts = await Promise.all(
			prs.map(async (p) => {
				const [d, files] = await Promise.all([
					gh.description(repo, p.number, signal).catch(() => null),
					gh.prPatches(repo, p.number, signal).catch(() => null),
				])
				const shared = new Set(p.files)
				const diffs = (files ?? [])
					.filter((f) => shared.has(f.filename))
					.map((f) => `--- ${f.filename}\n${f.patch ?? '(no diff from GitHub: binary or too large)'}`)
				return [
					`Pull request #${p.number}: ${p.title}${p.draft ? ' (draft)' : ''}${p.author ? `, by @${p.author}` : ''}`,
					`Shared files: ${p.files.join(', ')}`,
					`Its description:\n${clip(d?.body.trim() || '(none)', 2000)}`,
					files ? `Its diffs for the shared files:\n${clip(diffs.join('\n\n'), OVERLAP_DIFF_CHARS)}` : 'Its diffs could not be read.',
				].join('\n')
			}),
		)
		return { title: 'Other open pull requests changing the same files', text: parts.join('\n\n') }
	}

	/**
	 * What the author changed since your review when the branch was force-pushed (issue #274): the commits on `from` (the
	 * head your last review was on) and on the head now, lined up by `git range-diff` with the base branch's commits left
	 * out of both. When they can't be lined up one to one (squashed), the whole change before and after instead.
	 * `from` is fetched from GitHub when it isn't in the clone. Never fatal: a failure says why.
	 */
	async sinceReview(repoId: string, reviewId: string, from: string): Promise<SinceReview> {
		const repo = this.repo(repoId)
		const stored = this.store.read().repos[repoId]?.reviews[reviewId]
		const data = this.comparisons.get(reviewId)
		if (!stored?.pr || !data) throw new AppFail('not-found', 'Open this pull request review first.')
		if (!isSha(from)) throw new AppFail('invalid-input', 'Invalid commit id.')
		const c = data.comparison
		const out: SinceReview = { from, to: c.headSha, rewritten: false, squashed: false, commits: [], error: null }
		if (from === c.headSha) return out
		const short = from.slice(0, 7)
		try {
			await ensureCommits(repo.root, fetchRemote(repo, [stored.pr.repo]), [from])
		} catch (e) {
			// Had the head only moved on, your review's commit would be in it, and so in the clone: it was rewritten.
			return {
				...out,
				rewritten: true,
				error: `Your last review was on ${short}, which isn't in this clone and couldn't be fetched from GitHub (${errorOf(e).message}), so the commits can't be lined up.`,
			}
		}
		if (await isAncestor(repo.root, from, c.headSha)) return out
		out.rewritten = true
		try {
			return { ...out, ...(await lineUpCommits(repo.root, { base: c.baseSha, from, head: c.headSha, baseLabel: shortRef(c.baseRef) })) }
		} catch (e) {
			return { ...out, error: `The commits couldn't be lined up: ${errorOf(e).message}` }
		}
	}

	/**
	 * A pull request into a branch other than the default one, its commits matched with their originals on the default
	 * branch (issue #275). Null for one into the default branch. Never fatal: a failure says why.
	 */
	async backports(repoId: string, reviewId: string, signal?: AbortSignal): Promise<Backports | null> {
		const repo = this.repo(repoId)
		const stored = this.store.read().repos[repoId]?.reviews[reviewId]
		const data = this.comparisons.get(reviewId)
		if (!stored?.pr || !data) throw new AppFail('not-found', 'Open this pull request review first.')
		const pr = stored.pr
		const gh = this.requireGitHub()
		let main = this.defaultBranches.get(pr.repo)
		if (!main) {
			main = await gh.defaultBranch(pr.repo, signal)
			this.defaultBranches.set(pr.repo, main)
		}
		if (pr.baseRef === main) return null
		const out: Backports = { defaultBranch: main, commits: [], error: null }
		const c = data.comparison
		try {
			const tip = await gh.branchHead(pr.repo, main, signal)
			await ensureCommits(repo.root, fetchRemote(repo, [pr.repo]), [tip], signal)
			Object.assign(out, await findOriginals(repo.root, { base: c.baseSha, head: c.headSha, mainTip: tip, mainLabel: main }))
		} catch (e) {
			// Only worth saying when the commits say they're backports; otherwise this is an ordinary pull request.
			const own = await commitMessages(repo.root, c.baseSha, c.headSha, MAX_OWN_COMMITS)
			return own.some((x) => cherryPickedFrom(x.body))
				? { ...out, error: `The commits couldn't be matched with ${main}: ${errorOf(e).message}` }
				: out
		}
		// The pull request each original came in with; a lookup that fails just leaves the link out.
		const originals = [...new Set(out.commits.flatMap((x) => (x.original && x.original !== x.sha ? [x.original] : [])))].slice(0, 30)
		await Promise.all(
			originals.map(async (sha) => {
				const key = `${pr.repo}@${sha}`
				if (this.originalPulls.has(key)) return
				const p = await gh.pullOfCommit(pr.repo, sha, main, signal).catch(() => undefined)
				if (p !== undefined) this.originalPulls.set(key, p)
			}),
		)
		for (const x of out.commits) if (x.original) x.pr = this.originalPulls.get(`${pr.repo}@${x.original}`) ?? null
		return out
	}

	/**
	 * What landed on the pull request's base branch since it branched off (see BaseDrift): the branch's head is read from
	 * GitHub now and fetched, then the clone's history between says what changed. Never fatal: a failure says why.
	 */
	async baseDrift(repoId: string, reviewId: string, signal?: AbortSignal): Promise<BaseDrift> {
		const repo = this.repo(repoId)
		const stored = this.store.read().repos[repoId]?.reviews[reviewId]
		const data = this.comparisons.get(reviewId)
		if (!stored?.pr || !data) throw new AppFail('not-found', 'Open this pull request review first.')
		const pr = stored.pr
		const from = data.comparison.baseSha
		const out: BaseDrift = {
			baseRef: pr.baseRef,
			tip: null,
			mergeBase: from,
			behind: null,
			touching: 0,
			commits: [],
			url: `https://github.com/${pr.repo}`,
			error: null,
		}
		try {
			const tip = await this.requireGitHub().branchHead(pr.repo, pr.baseRef, signal)
			out.tip = tip
			await ensureCommits(repo.root, fetchRemote(repo, [pr.repo]), [tip], signal)
			const paths = [...new Set(data.comparison.files.flatMap((f) => [f.oldPath, f.newPath]).filter((p): p is string => !!p))]
			const r = await commitsSince(repo.root, from, tip, paths.slice(0, MAX_DRIFT_PATHS), MAX_DRIFT_COMMITS, signal)
			if (!r) {
				out.error = `The history between ${from.slice(0, 7)} and ${pr.baseRef} (${tip.slice(0, 7)}) isn't in this clone, so Review can't tell what changed on ${pr.baseRef}.`
				return out
			}
			return { ...out, ...r }
		} catch (e) {
			return { ...out, error: errorOf(e).message }
		}
	}

	/**
	 * The checks GitHub reports now for the snapshot's head commit, so an approval can be weighed against CI that failed
	 * or has not finished. Read fresh each time; CI can fail after the review was opened.
	 */
	async headChecks(repoId: string, reviewId: string): Promise<HeadChecks> {
		const pr = this.openPrOf(repoId, reviewId)
		const { headSha, baseSha } = this.store.read().repos[repoId].reviews[reviewId]
		const gh = this.requireGitHub()
		const [head, base] = await Promise.all([
			gh.checks(pr.repo, headSha),
			// Failures are shown without the comparison when the base can't be read; never hidden.
			this.baseChecks(this.repo(repoId).root, pr.repo, baseSha).catch(() => null),
		])
		return tallyChecks(head, base)
	}

	/**
	 * The CI a head failure is compared with (see readBaseChecks). Kept once every check there has finished, since it
	 * can't change after that; read again otherwise.
	 */
	private async baseChecks(root: string, repo: string, mergeBase: string, signal?: AbortSignal): Promise<BaseChecks | null> {
		const key = `${repo}@${mergeBase}`
		if (this.baseCi.has(key)) return this.baseCi.get(key)!
		const gh = this.requireGitHub()
		const found = await readBaseChecks(root, mergeBase, (sha) => gh.checks(repo, sha, signal), signal)
		const settled = (r: string) => CI_FAILED.has(r) || CI_PASSED.has(r)
		if (found && found.checks.runs.every((r) => settled(r.result)) && found.checks.statuses.every((x) => settled(x.result)))
			this.baseCi.set(key, found)
		return found
	}

	/** The open PR review's description, read from GitHub each time (it can change without a new commit). */
	prDescription(repoId: string, reviewId: string): Promise<PrDescription> {
		const pr = this.openPrOf(repoId, reviewId)
		return this.requireGitHub().description(pr.repo, pr.number)
	}

	previewDescription(repoId: string, reviewId: string, text: string): Promise<string> {
		const pr = this.openPrOf(repoId, reviewId)
		return this.requireGitHub().renderMarkdown(pr.repo, text)
	}

	/**
	 * Saves a new description on GitHub, then gives it to this review's next AI run too: the run sends the loaded
	 * comparison's description, which would otherwise stay as it was when the review was opened.
	 */
	async updateDescription(repoId: string, reviewId: string, expected: string, body: string): Promise<PrDescription> {
		const pr = this.openPrOf(repoId, reviewId)
		const saved = await this.requireGitHub().updateDescription(pr.repo, pr.number, expected, body)
		const clipped = saved.body.slice(0, 8000)
		const loaded = this.comparisons.get(reviewId)?.comparison.pr
		if (loaded) loaded.body = clipped
		await this.store.update((d) => {
			const p = d.repos[repoId]?.reviews[reviewId]?.pr
			if (p) p.body = clipped
		})
		return saved
	}

	private openPrOf(repoId: string, reviewId: string): { repo: string; number: number } {
		this.repo(repoId)
		const pr = this.store.read().repos[repoId]?.reviews[reviewId]?.pr
		if (!pr) throw new AppFail('not-found', 'Open this pull request review first.')
		return pr
	}

	/**
	 * What a PR review's reviewer is told besides the description: the issues the PR closes or its description mentions,
	 * the pull request it takes over, and the conversation so far. A part failing becomes a note; the run goes on with
	 * what could be read.
	 */
	private async prBackground(
		repoId: string,
		reviewId: string,
		signal: AbortSignal,
	): Promise<{
		issues: Array<LinkedIssue>
		discussion: Discussion | null
		takeover: Takeover | null
		takeoverFact: ContextFact | null
		takeoverFiles: Array<string> // what the original changed, for checking where a dropped behaviour was
		notes: Array<string>
	}> {
		const data = this.comparisons.get(reviewId)
		const pr = data?.comparison.pr
		const gh = this.github
		if (!pr || !gh) return { issues: [], discussion: null, takeover: null, takeoverFact: null, takeoverFiles: [], notes: [] }
		const notes: Array<string> = []
		const takeover = this.findTakeoverOf(repoId, reviewId, true, signal).catch((e) => {
			if (signal.aborted) throw e
			notes.push(`Whether this pull request takes over another could not be checked: ${errorOf(e).message}`)
			return null
		})
		const [issues, discussion, original] = await Promise.all([
			gh.linkedIssues(pr.repo, pr.number, issueRefs(pr.body ?? '', pr.repo, pr.number), signal).catch((e) => {
				if (signal.aborted) throw e
				notes.push(`Linked issues could not be read from GitHub, so the reviewer did not see them: ${errorOf(e).message}`)
				return []
			}),
			this.prDiscussion(repoId, reviewId),
			takeover,
		])
		if (discussion.status === 'unavailable')
			notes.push(`The PR conversation was not sent to the reviewer. ${discussion.reason ?? ''}`.trim())
		if (original?.status === 'unreadable')
			notes.push(
				`This pull request takes over #${original.number}, which could not be read, so the reviewer only knows it exists: ${original.reason}`,
			)
		else if (original?.original.partial)
			notes.push(`#${original.original.number}, which this pull request takes over: ${original.original.partial}`)
		this.takeoverHeads.delete(reviewId)
		let changed: ContextFact | null = null
		let files: Array<string> = []
		if (original?.status === 'read') {
			const o = original.original
			const changes = await changesOf(data!.root, o.baseSha, o.headSha)
			if (!changes)
				notes.push(`What #${o.number} changed couldn't be read from Git, so the reviewer can't tell what this pull request drops from it.`)
			else {
				const here = new Set(data!.comparison.files.flatMap((f) => [f.oldPath, f.newPath]).filter((p): p is string => !!p))
				changed = takeoverFact(o, changes, here)
				files = changes.map((c) => c.path)
				this.takeoverHeads.set(reviewId, o.headSha)
			}
		}
		return { issues, discussion, takeover: original, takeoverFact: changed, takeoverFiles: files, notes }
	}

	attachAi(ai: AiController): void {
		this.ai = ai
	}

	/** Turns on note suggestions: `model` is the model for questions, `changed` hears a repository's suggestions change. */
	attachNotePatterns(model: () => ModelSelection | null, changed: (key: string) => void): void {
		this.notePatterns = { model, changed }
	}

	/** Turns on judging the PR author's questions on posted findings (issue #428) with the model for questions. */
	attachAuthorAsks(model: () => ModelSelection | null): void {
		this.askModel = model
	}

	attachMcp(mcp: McpService): void {
		this.mcp = mcp
	}

	/** The root of an open repository, where MCP servers are started and Claude Code's project settings are read. */
	repoRoot(repoId: string | null): string | null {
		return repoId ? (this.repos.get(repoId)?.root ?? null) : null
	}

	async open(dir: string): Promise<RepoSession> {
		const root = await findRoot(dir)
		const repo = await readRepo(root)
		this.repos.set(repo.id, repo)
		// Switching repositories abandons network work that belongs to the previous one.
		this.cancelOpen()
		for (const c of this.searching.values()) c.abort()
		this.loadGen++
		await this.store.update((d) => {
			d.lastRepoId = repo.id
			if (!d.openRepoIds?.includes(repo.id)) d.openRepoIds = [...(d.openRepoIds ?? []), repo.id]
			const s = (d.repos[repo.id] ??= { repoId: repo.id, root, selectedBase: null, activeReviewId: null, reviews: {}, aiRuns: {} })
			s.root = root
			s.githubResolved = mapping(repo, s.githubRepo ?? null).selected
		})
		return this.session(repo)
	}

	/** Opens a repository from the store by id (e.g. from a notification), without a folder dialog. */
	async openKnown(repoId: string): Promise<RepoSession> {
		const s = this.store.read().repos[repoId]
		if (!s) throw new AppFail('not-found', 'That repository is not known to the app. Open it first.')
		return this.open(s.root)
	}

	/** Stores an image for a review's context; the bytes are checked here, whatever the renderer claims. */
	async addContextImage(name: string, bytes: Uint8Array): Promise<ContextImage> {
		const stored = await this.images.add(bytes)
		return { ...stored, name: name.trim().slice(0, 255) || 'image', addedAt: new Date().toISOString() }
	}

	async contextImage(id: string, mediaType: unknown): Promise<string> {
		if (!isImageType(mediaType)) throw new AppFail('invalid-input', 'Invalid image type.')
		return `data:${mediaType};base64,${(await this.images.read(id, mediaType)).toString('base64')}`
	}

	/** Closes a repository's tab; the repository stays known (reviews, notifications). Returns the tabs left. */
	async closeTab(repoId: string): Promise<Array<RepoTab>> {
		await this.store.update((d) => {
			d.openRepoIds = (d.openRepoIds ?? []).filter((id) => id !== repoId)
			// A closed repository is never what the next start restores; that is another tab, or the empty state.
			if (d.lastRepoId === repoId) d.lastRepoId = d.openRepoIds[0] ?? null
		})
		return this.tabs()
	}

	tabs(): Array<RepoTab> {
		const d = this.store.read()
		// The background check stores what it last saw; while it is off (disconnected, notifications off) that is stale.
		const gh = this.github
		const watch = gh && gh.notifications.enabled && gh.status().state === 'connected' ? d.inboxWatch?.state : undefined
		return (d.openRepoIds ?? []).flatMap((id) => {
			const s = d.repos[id]
			if (!s) return []
			const repo = s.githubRepo ?? s.githubResolved
			return [{ id, name: basename(s.root), root: s.root, requests: watch && repo ? requestCount(watch, repo) : null }]
		})
	}

	/** GitHub repositories ("owner/name", lower case) of every repository opened in the app, mapped to their ids. */
	knownGitHubRepos(): Map<string, string> {
		const out = new Map<string, string>()
		const repos = Object.values(this.store.read().repos)
		// A clone you opened yourself wins over the app's own clone of the same repository.
		for (const s of [...repos.filter((r) => isManagedClone(r.root)), ...repos.filter((r) => !isManagedClone(r.root))]) {
			const gh = s.githubRepo ?? s.githubResolved
			if (gh) out.set(gh.toLowerCase(), s.repoId)
		}
		return out
	}

	/**
	 * Opens a GitHub repository ("owner/name") without a clone of your own: the app clones it into `parent`/name (with
	 * the GitHub token, for private repositories), remembers the clone as its own so it can be deleted here, and opens it
	 * like any other. A clone the app already knows is opened instead.
	 */
	async openGitHubClone(repo: string, parent: string, signal?: AbortSignal): Promise<RepoSession> {
		const known = this.knownGitHubRepos().get(repo.toLowerCase())
		if (known) return this.openKnown(known)
		const { root, created } = await cloneGitHub(repo, parent, signal)
		await this.store.update((d) => {
			d.cloneParent = parent
			if (created) (d.appClones ??= {})[root] = { repo, at: new Date().toISOString() }
		})
		setAppCloneRoots(Object.keys(this.store.read().appClones ?? {}))
		return this.open(root)
	}

	/** The folders the app cloned itself, with their size on disk. */
	async appClones(): Promise<Array<AppClone>> {
		const d = this.store.read()
		const byRoot = new Map(Object.values(d.repos).map((r) => [r.root, r.repoId]))
		return Promise.all(
			Object.entries(d.appClones ?? {}).map(async ([root, c]) => ({
				repoId: byRoot.get(root) ?? root,
				repo: c.repo,
				root,
				at: c.at,
				missing: !(await exists(root)),
				bytes: await folderSize(root).catch(() => null),
			})),
		)
	}

	/**
	 * Deletes one of the app's own clones: `trash` moves the folder to the Trash first, so nothing is forgotten if that
	 * fails; then the app forgets the repository, with its reviews. Folders you cloned yourself are never deleted.
	 */
	async deleteAppClone(repoId: string, trash: (path: string) => Promise<void>): Promise<Array<RepoTab>> {
		const d = this.store.read()
		const root = d.repos[repoId]?.root ?? repoId
		if (!d.appClones?.[root]) throw new AppFail('invalid-input', 'That folder was not cloned by the app, so it is not deleted here.')
		// Already gone (deleted by hand): there is nothing to move, only the app's record of it to forget.
		if (await exists(root)) await trash(root)
		// Its worktrees can't work without it; they go to the Trash too, with anything you changed in them.
		if (await exists(this.worktreesOf(root))) await trash(this.worktreesOf(root))
		this.ai?.cancelRepo(repoId)
		this.repos.delete(repoId)
		await this.store.update((d) => {
			delete d.repos[repoId]
			delete d.appClones![root]
			d.openRepoIds = (d.openRepoIds ?? []).filter((id) => id !== repoId)
			if (d.lastRepoId === repoId) d.lastRepoId = d.openRepoIds[0] ?? null
		})
		setAppCloneRoots(Object.keys(this.store.read().appClones ?? {}))
		return this.tabs()
	}

	/**
	 * The pull request's head, checked out in its own worktree in the app's data folder (one per pull request, moved to
	 * the latest head each time), for opening in an editor. Your own folder and branch are never touched.
	 */
	async prWorktree(repoId: string, reviewId: string): Promise<string> {
		const repo = this.repo(repoId)
		const pr = this.store.read().repos[repoId]?.reviews[reviewId]?.pr
		const data = this.comparisons.get(reviewId)
		if (!pr || !data) throw new AppFail('not-found', 'Open this pull request review first.')
		const dir = join(this.worktreesOf(repo.root), `${pr.repo.split('/')[1]}-pr-${pr.number}`)
		await checkoutWorktree(repo.root, dir, data.comparison.headSha)
		return dir
	}

	// A pull request's folder name is what the editor's title shows; the hash keeps two clones of one repository apart.
	private worktreesOf(root: string): string {
		return join(this.store.dir, 'worktrees', createHash('sha256').update(root).digest('hex').slice(0, 8))
	}

	/**
	 * Removes the worktrees "Open in editor" made for pull requests GitHub now reports merged or closed. One with changes
	 * or new files in it stays, as does any whose state can't be read. Returns how many were removed.
	 */
	async sweepWorktrees(): Promise<number> {
		if (!this.github) return 0
		let removed = 0
		for (const s of Object.values(this.store.read().repos)) {
			const prs = new Map(Object.values(s.reviews).flatMap((r) => (r.pr ? [[`${r.pr.repo}#${r.pr.number}`, r.pr] as const] : [])))
			for (const pr of prs.values()) {
				const dir = join(this.worktreesOf(s.root), `${pr.repo.split('/')[1]}-pr-${pr.number}`)
				if (!(await exists(dir))) continue
				const state = (await this.github.detail(pr.repo, pr.number).catch(() => null))?.state
				if ((state === 'merged' || state === 'closed') && (await removeWorktree(s.root, dir))) removed++
			}
		}
		return removed
	}

	/** One of the app's own clones: its folder, GitHub repository, and whether the folder is still there. */
	async appCloneOf(repoId: string): Promise<{ root: string; repo: string; missing: boolean }> {
		const d = this.store.read()
		const root = d.repos[repoId]?.root ?? repoId
		const c = d.appClones?.[root]
		if (!c) throw new AppFail('not-found', 'That folder was not cloned by the app.')
		return { root, repo: c.repo, missing: !(await exists(root)) }
	}

	async restoreLast(): Promise<RepoSession | null> {
		const d = this.store.read()
		const s = d.lastRepoId ? d.repos[d.lastRepoId] : undefined
		if (!s) return null
		const exists = await stat(s.root).then(
			(st) => st.isDirectory(),
			() => false,
		)
		if (!exists) return null
		return this.open(s.root)
	}

	async refresh(repoId: string): Promise<RepoSession> {
		return this.session(await this.reread(repoId))
	}

	private async reread(repoId: string): Promise<RepoInfo> {
		const repo = await readRepo(this.repo(repoId).root)
		this.repos.set(repo.id, repo)
		return repo
	}

	cancelOpen(): boolean {
		const had = !!this.opening
		this.opening?.abort()
		this.opening = null
		return had
	}

	async loadComparison(repoId: string, target: CompareTarget): Promise<LoadedComparison> {
		this.repo(repoId)
		const gen = ++this.loadGen
		this.cancelOpen()
		const ctl = new AbortController()
		this.opening = ctl
		let data: ComparisonData
		let notice: string | null = null
		try {
			if (target.kind === 'snapshot') {
				const stored = this.store.read().repos[repoId]?.reviews[target.reviewId]
				if (!stored) throw new AppFail('not-found', 'That review no longer exists.')
				data = await compareSnapshot(this.repo(repoId).root, snapshotOf(stored))
			} else if (target.target.kind === 'branch') {
				const repo = await this.reread(repoId)
				data = await compareBranches(repo, target.target.headRef, target.target.baseRef)
			} else if (target.target.kind === 'commits') {
				const t = target.target
				data = await compareCommits(this.repo(repoId), t.from, t.to, t.mergeBase)
			} else {
				;({ data, notice } = await this.openPr(repoId, target.target, ctl.signal))
			}
		} finally {
			if (this.opening === ctl) this.opening = null
		}
		// A newer open request (or a repository switch) supersedes this one; its result must not become active.
		if (gen !== this.loadGen || ctl.signal.aborted) throw new AppFail('cancelled', 'A newer review was opened.')
		const c = data.comparison
		this.comparisons.set(c.id, data)
		const carry = target.kind === 'target' ? await this.carry(repoId, data, target.from ?? null) : null
		const context = target.kind === 'target' ? this.carriedContext(repoId, c, target.from ?? null) : null
		const viewed = target.kind === 'target' ? await this.viewedToCarry(repoId, data, target.from ?? null) : null
		if (gen !== this.loadGen) throw new AppFail('cancelled', 'A newer review was opened.')
		for (const more of [carry?.notice, viewed?.notice]) if (more) notice = notice ? `${notice} ${more}` : more
		await this.saveSnapshot(repoId, c, carry, context, viewed?.viewed ?? [], true)
		return {
			comparison: c,
			review: this.store.read().repos[repoId].reviews[c.id],
			aiRuns: this.ai?.runsFor(repoId, c.id) ?? [],
			notice,
		}
	}

	/**
	 * Opens a pull request for an automatic review without touching what is on screen: no open request is superseded,
	 * no run is cancelled and the repository's active review stays as it is. Comments carry over as when you open it.
	 */
	async openInBackground(repoId: string, pr: { repo: string; number: number }, signal: AbortSignal): Promise<Comparison> {
		if (!this.repos.has(repoId)) {
			const s = this.store.read().repos[repoId]
			if (!s) throw new AppFail('not-found', 'That repository is not known to the app. Open it first.')
			this.repos.set(repoId, await readRepo(s.root))
		}
		const { data } = await this.openPr(repoId, { kind: 'pr', repo: pr.repo, number: pr.number }, signal)
		const c = data.comparison
		this.comparisons.set(c.id, data)
		const viewed = await this.viewedToCarry(repoId, data, null)
		await this.saveSnapshot(repoId, c, await this.carry(repoId, data, null), this.carriedContext(repoId, c, null), viewed.viewed, false)
		return c
	}

	/** Starts an automatic review's run; it keeps going when you open other reviews. */
	startAutoAi(reviewId: string, choice: ReviewerChoice, label: string): Promise<AiRun> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.start(access, reviewId, { kind: 'all' }, choice, { background: label })
	}

	/**
	 * Starts an automatic review's run on new commits: only the files whose diff changed since the newest finished run,
	 * carrying that run's results for the rest. Returns why not when nothing can be carried or nothing changed.
	 */
	async startAutoIncremental(reviewId: string, choice: ReviewerChoice, label: string): Promise<AiRun | { refused: string }> {
		const plan = await this.incrementalPlan(reviewId, choice)
		if (!plan) return { refused: 'There is no earlier run to build on.' }
		if (plan.offer.refused !== null) return { refused: plan.offer.refused }
		if (!plan.offer.review.length) return { refused: `No file's diff changed since ${plan.offer.from.headSha.slice(0, 7)}.` }
		const { ai, access } = this.aiAccess(reviewId)
		return ai.start(access, reviewId, { kind: 'files', fileKeys: plan.offer.review }, choice, {
			background: label,
			carried: { from: plan.offer.from, files: plan.files, findings: plan.findings, recheck: plan.offer.recheck },
		})
	}

	/**
	 * Adds a finished automatic run's findings at `levels` to the stored review as comments and returns their ids. They
	 * are kept through the window's saves until it has seen them, so a review open on screen can't drop them. Carried
	 * findings are left out: the earlier review already posted them, or left them for a person on purpose.
	 *
	 * `yours`: a run you started, on screen or not. Its comments wait for you to read and publish, so nothing is held
	 * back or marked; `late` adds only the findings of the members the run didn't wait for, so a comment you deleted since
	 * the run finished doesn't come back.
	 */
	async addAutoFindings(
		repoId: string,
		reviewId: string,
		runId: string,
		levels: ReadonlyArray<FindingLevel>,
		prepared = false,
		yours: { late: boolean } | null = null,
	): Promise<Array<string>> {
		let ids: Array<string> = []
		await this.store.update((d) => {
			const repo = d.repos[repoId]
			const r = repo?.reviews[reviewId]
			const runs = repo?.aiRuns[reviewId] ?? []
			const run = runs.find((x) => x.id === runId)
			if (!r || !run) return
			const res = yours
				? autoAddFindings(r, yours.late ? { ...run, findings: run.findings.filter((f) => f.late) } : run, runs, findingRoots(runs), levels)
				: autoAddFindings(
						r,
						run,
						runs,
						findingRoots(runs),
						levels,
						// Nobody reads these before they go out: a finding whose text needs a person stays in the app.
						(f) => !!f.carried || screenFinding(f, r.pr?.repo ?? null, publicRepo(r.pr)).length > 0,
						// The model that raised it: in a team, its member's.
						(f) => autoMark(run.team?.members.find((m) => m.id === f.memberId)?.model ?? run.model, prepared),
						prepared,
					)
			if (!res.added) return
			r.comments = res.review.comments
			r.findingDecisions = res.review.findingDecisions
			r.updatedAt = new Date().toISOString()
			ids = res.commentIds
		})
		if (ids.length) {
			const unseen = this.unseenComments.get(reviewId) ?? new Set()
			for (const id of ids) unseen.add(id)
			this.unseenComments.set(reviewId, unseen)
		}
		return ids
	}

	/** Stores a comparison's review (created on first open, else updated with carried comments). */
	private async saveSnapshot(
		repoId: string,
		c: Comparison,
		carry: { comments: Array<ReviewComment> } | null,
		context: ReviewContext | null,
		viewed: Array<string>, // carried from the snapshot it replaces; only a new snapshot takes them
		activate: boolean,
	): Promise<void> {
		const now = new Date().toISOString()
		await this.store.update((d) => {
			const s = d.repos[repoId]
			const existing = s.reviews[c.id]
			if (existing) {
				existing.target ??= c.target
				existing.pr ??= c.pr
				if (carry?.comments.length) {
					const have = new Set([...(existing.carriedOrigins ?? []), ...existing.comments.map((x) => x.carried?.originId ?? x.id)])
					const add = carry.comments.filter((x) => !have.has(x.carried!.originId))
					existing.comments.push(...add)
					existing.carriedOrigins = [...(existing.carriedOrigins ?? []), ...add.map((x) => x.carried!.originId)]
					if (add.length) existing.updatedAt = now
				}
			} else {
				s.reviews[c.id] = {
					id: c.id,
					repoId,
					baseRef: c.baseRef,
					baseTipSha: c.baseTipSha,
					baseSha: c.baseSha,
					headSha: c.headSha,
					headRef: c.headRef,
					target: c.target,
					pr: c.pr,
					...(c.stackedOn ? { stackedOn: c.stackedOn } : {}),
					createdAt: now,
					updatedAt: now,
					comments: carry?.comments ?? [],
					drafts: [],
					viewed,
					findingDecisions: {},
					...(carry?.comments.length ? { carriedOrigins: carry.comments.map((x) => x.carried!.originId) } : {}),
					...(context ? { context } : {}),
				}
			}
			if (activate) s.activeReviewId = c.id
		})
	}

	/**
	 * Comments to carry into the snapshot `data` from `from`, or, when this snapshot is new, from the latest snapshot
	 * of the same target (for a pull request, else the latest review of its head branch). The earlier snapshot is
	 * never changed. A failure here (for example the earlier commits were garbage-collected) never blocks opening.
	 */
	private async carry(
		repoId: string,
		data: ComparisonData,
		from: string | null,
	): Promise<{ comments: Array<ReviewComment>; notice: string | null } | null> {
		const c = data.comparison
		const reviews = this.store.read().repos[repoId]?.reviews ?? {}
		const existing = reviews[c.id]
		let src = from && from !== c.id ? reviews[from] : undefined
		if (!src && !existing) src = this.predecessor(repoId, c, Object.values(reviews))
		if (!src?.comments.length) return null
		const skip = new Set([...(existing?.carriedOrigins ?? []), ...(existing?.comments.map((x) => x.carried?.originId ?? x.id) ?? [])])
		const label = `${src.pr ? 'snapshot' : 'branch review'} ${src.baseSha.slice(0, 7)}…${src.headSha.slice(0, 7)}`
		try {
			const comments = await carryComments(data.root, src, c, skip)
			if (!comments.length) return null
			const outdated = comments.filter((x) => x.carried?.outdated).length
			const n = comments.length
			return {
				comments,
				notice: `Carried ${n} comment${n === 1 ? '' : 's'} over from ${label}.${outdated ? ` ${outdated} ${outdated === 1 ? 'is' : 'are'} outdated because the code changed; ${outdated === 1 ? 'it shows' : 'they show'} the old code.` : ''} The earlier snapshot keeps its own copy.`,
			}
		} catch (e) {
			return { comments: [], notice: `Comments could not be carried over from ${label}: ${errorOf(e).message}` }
		}
	}

	/** The context you gave the reviewer, copied into a new snapshot from the one it replaces (as comments are). */
	private carriedContext(repoId: string, c: Comparison, from: string | null): ReviewContext | null {
		const reviews = this.store.read().repos[repoId]?.reviews ?? {}
		if (reviews[c.id]) return null
		const src = (from && from !== c.id ? reviews[from] : undefined) ?? this.predecessor(repoId, c, Object.values(reviews))
		return src?.context ? structuredClone(src.context) : null
	}

	/**
	 * Files marked viewed in the snapshot a new one replaces (the one comments carry from) whose diff is the same here, to
	 * stay viewed (issue #273). Nothing for a snapshot that exists already, or when the earlier commits are gone.
	 */
	private async viewedToCarry(
		repoId: string,
		data: ComparisonData,
		from: string | null,
	): Promise<{ viewed: Array<string>; notice: string | null }> {
		const c = data.comparison
		const reviews = this.store.read().repos[repoId]?.reviews ?? {}
		const none = { viewed: [], notice: null }
		if (reviews[c.id]) return none
		const src = (from && from !== c.id ? reviews[from] : undefined) ?? this.predecessor(repoId, c, Object.values(reviews))
		if (!src?.viewed.length) return none
		let viewed: Array<string>
		try {
			const before = await changesBetween(data.root, src.baseSha, src.headSha, false)
			viewed = carriedViewed(src.viewed, before, { files: c.files, blobs: data.blobs })
		} catch {
			return none
		}
		// Files you had viewed that are still in the comparison but changed: say so, or they quietly come back unticked.
		const changed = src.viewed.filter((k) => !viewed.includes(k) && c.files.some((f) => f.key === k)).length
		const n = viewed.length
		const kept = n
			? `${n} file${n === 1 ? '' : 's'} you marked viewed ${n === 1 ? 'is' : 'are'} unchanged and stay${n === 1 ? 's' : ''} viewed.`
			: ''
		const unticked = changed ? `${changed} changed since and ${changed === 1 ? 'is' : 'are'} unticked.` : ''
		return { viewed, notice: [kept, unticked].filter(Boolean).join(' ') || null }
	}

	/**
	 * Findings the reviewer dismissed in any snapshot of this comparison's target (the same pull request, else the same
	 * branch), newest first, one per place and title.
	 */
	private pastDecisions(repoId: string, c: Comparison): Array<PastDecision> {
		const repo = this.store.read().repos[repoId]
		if (!repo) return []
		const key = targetKey(targetOf(c))
		const out: Array<PastDecision> = []
		for (const r of Object.values(repo.reviews)) {
			if (r.id !== c.id && targetKey(targetOf(r)) !== key) continue
			const byId = new Map((repo.aiRuns[r.id] ?? []).flatMap((run) => run.findings.map((f) => [f.id, f] as const)))
			for (const [id, d] of Object.entries(r.findingDecisions)) {
				const f = byId.get(id)
				if (d.status !== 'dismissed' || !f) continue
				out.push({
					path: f.anchor.newPath ?? f.anchor.oldPath ?? f.anchor.fileKey,
					line: f.anchor.startLine,
					title: f.title,
					category: f.category ?? null,
					reason: d.reason ?? null,
					note: d.note ?? null,
					decidedAt: d.decidedAt,
				})
			}
		}
		const seen = new Set<string>()
		return out
			.sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))
			.filter((d) => {
				const k = `${d.path}\u0000${d.title}`
				if (seen.has(k)) return false
				seen.add(k)
				return true
			})
			.slice(0, 80)
	}

	/**
	 * What the newest finished run of this comparison's target (the same pull request, else the same branch) could not
	 * settle, so the next run settles it first. Fixture runs and runs that settled everything give nothing.
	 */
	private earlierLimitations(repoId: string, c: Comparison): EarlierLimitations | null {
		const repo = this.store.read().repos[repoId]
		if (!repo) return null
		const key = targetKey(targetOf(c))
		const runs = Object.values(repo.reviews)
			.filter((r) => r.id === c.id || targetKey(targetOf(r)) === key)
			.flatMap((r) => repo.aiRuns[r.id] ?? [])
			.filter((run) => (run.status === 'completed' || run.status === 'partial') && !run.fixture && run.finishedAt)
			.sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))
		const last = runs[0]
		return last?.limitations.length
			? { runId: last.id, headSha: last.headSha, items: last.limitations.slice(0, MAX_EARLIER_LIMITATIONS) }
			: null
	}

	/** Files where earlier rounds of this comparison's target kept finding new problems in code the base lacks (issue #367). */
	private async circling(repoId: string, c: Comparison, root: string): Promise<Array<CirclingFile>> {
		const repo = this.store.read().repos[repoId]
		if (!repo) return []
		const key = targetKey(targetOf(c))
		const runs = Object.values(repo.reviews)
			.filter((r) => r.id === c.id || targetKey(targetOf(r)) === key)
			.flatMap((r) => repo.aiRuns[r.id] ?? [])
		return circlingFiles(runs, c.headSha, async (path) => {
			const r = await readAt(root, c.baseSha, path, FILE_LINES_LIMIT)
			return r && r.buf.toString('utf8')
		})
	}

	private predecessor(repoId: string, c: Comparison, reviews: Array<Review>): Review | undefined {
		const latest = (xs: Array<Review>) => xs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
		const key = targetKey(targetOf(c))
		const same = latest(reviews.filter((r) => r.id !== c.id && targetKey(targetOf(r)) === key))
		if (same || !c.pr) return same
		// A pull request's first snapshot picks up the review of its head branch, if there is one.
		const [owner, branch] = c.pr.headLabel.includes(':') ? c.pr.headLabel.split(/:(.*)/s) : [c.pr.repo.split('/')[0], c.pr.headLabel]
		const head = `${owner}:${branch}`.toLowerCase()
		const repo = this.repo(repoId)
		return latest(
			reviews.filter((r) => {
				const t = targetOf(r)
				return !r.pr && t.kind === 'branch' && pushHead(repo, t.headRef)?.toLowerCase() === head
			}),
		)
	}

	/**
	 * Resolves a pull request to one consistent (base, head) pair, fetches exactly those commits into app-owned refs
	 * and compares merge-base(base, head)..head. Metadata is re-read after the fetch; if the PR moved in between, the
	 * newer pair is fetched instead, so a comparison never mixes two versions of the PR.
	 */
	private async openPr(repoId: string, t: Extract<ReviewTarget, { kind: 'pr' }>, signal: AbortSignal) {
		const gh = this.requireGitHub()
		const repo = this.repo(repoId)
		let d = await gh.detail(t.repo, t.number, signal)
		let changed = false
		for (let attempt = 1; ; attempt++) {
			const remote = fetchRemote(repo, [d.repo, t.repo])
			let unavailable: AppFail | null = null
			try {
				await ensureCommits(repo.root, remote, [d.baseSha, d.headSha], signal)
			} catch (e) {
				if (!(e instanceof ObjectUnavailable)) throw e
				unavailable = e
			}
			const again = await gh.detail(t.repo, t.number, signal)
			const moved = again.headSha !== d.headSha || again.baseSha !== d.baseSha
			if (moved) {
				changed = true
				d = again
				if (attempt < PR_ATTEMPTS) continue
				throw new AppFail('pr-changed', `#${t.number} kept changing while it was loading. Try again in a moment.`)
			}
			if (unavailable) throw historicalError(d, unavailable.message)
			d = again
			break
		}
		const baseSha = await mergeBase(repo.root, d.baseSha, d.headSha, prHeadLabel(d), d.baseRef ?? 'base')
		if (baseSha === d.headSha && d.state !== 'open' && d.state !== 'draft') {
			throw new AppFail(
				'pr-unavailable',
				`GitHub's recorded base for #${d.number} (${d.baseSha.slice(0, 7)}) already contains its head commit, so the original comparison cannot be reconstructed here. Open it on GitHub to see the changes as they were reviewed.`,
			)
		}
		const stack = await this.stackedBase(repo.root, fetchRemote(repo, [d.repo, t.repo]), t, d, baseSha, signal)
		const data = await compareSnapshot(repo.root, {
			repoId,
			baseRef: d.baseRef ?? 'base',
			baseTipSha: d.baseSha,
			baseSha: stack && 'base' in stack ? stack.base : baseSha,
			...(stack && 'base' in stack ? { stackedOn: stack.stackedOn } : {}),
			headSha: d.headSha,
			headRef: prHeadLabel(d),
			target: { kind: 'pr', repo: t.repo, number: t.number },
			pr: {
				repo: d.repo,
				number: d.number,
				title: d.title,
				url: d.url,
				state: d.state,
				baseRef: d.baseRef ?? '',
				headLabel: prHeadLabel(d),
				baseSha: d.baseSha,
				headSha: d.headSha,
				body: d.body.slice(0, 8000),
				author: d.author,
				authorAssociation: d.authorAssociation ?? null,
				private: d.repoPrivate ?? null,
			},
		})
		const notes = [
			changed
				? `#${d.number} was updated while it was loading. Showing the latest consistent version (head ${d.headSha.slice(0, 7)}).`
				: null,
			stack && 'base' in stack
				? `#${d.number} was stacked on #${stack.stackedOn.number}, which was squash- or rebase-merged into ${d.baseRef ?? 'its base'}. Showing only #${d.number}’s own changes, compared with #${stack.stackedOn.number}’s last commit (${stack.base.slice(0, 7)}). GitHub’s diff of #${d.number} still includes #${stack.stackedOn.number}’s changes.`
				: (stack?.note ?? null),
		].filter(Boolean)
		return { data, notice: notes.length ? notes.join(' ') : null }
	}

	/**
	 * When this pull request was stacked on another that was then squash- or rebase-merged, its base branch has that
	 * PR's changes as new commits, so merge-base..head would show them again. Returns the merged PR's last commit that
	 * this one contains, to compare with instead. Null when the merge base is right: the merged PR landed as a merge
	 * commit, or this PR has since merged or been rebased onto its base. A failed lookup never stops the review from
	 * opening; it gives the usual comparison and a note.
	 */
	private async stackedBase(
		root: string,
		remote: string,
		t: { repo: string; number: number },
		d: { baseSha: string; headSha: string; baseRef: string | null },
		normal: string,
		signal: AbortSignal,
	): Promise<{ base: string; stackedOn: StackedBase } | { note: string } | null> {
		let parent: Awaited<ReturnType<GitHubService['mergedStackParent']>>
		try {
			parent = await this.requireGitHub().mergedStackParent(t.repo, t.number, signal)
		} catch (e) {
			if (signal.aborted) throw e
			return {
				note: `Could not check whether #${t.number} was stacked on a merged pull request (${errorOf(e).message}), so it is compared with the merge base and may show that pull request’s changes too.`,
			}
		}
		if (!parent) return null
		try {
			await ensureCommits(root, remote, [parent.headSha, parent.mergeCommit], signal)
			// Landed as a merge commit, or this PR already merged its base since: the merge base is right.
			if (await isAncestor(root, parent.mergeCommit, normal)) return null
			// Landed on some other branch than this PR's base.
			if (!(await isAncestor(root, parent.mergeCommit, d.baseSha))) return null
			const base = await mergeBase(root, parent.headSha, d.headSha, `#${t.number}`, `#${parent.number}`)
			// Rebased onto its base since, so it no longer contains the merged PR's commits.
			if (base === normal || !(await isAncestor(root, normal, base))) return null
			return { base, stackedOn: { ...parent, githubBaseSha: normal } }
		} catch (e) {
			if (signal.aborted) throw e
			return {
				note: `#${t.number} was stacked on #${parent.number}, which was merged, but its last commit could not be read (${errorOf(e).message}), so #${parent.number}’s changes may show here too.`,
			}
		}
	}

	/** Detects new commits on the open review's target. Reads only; nothing is fetched. */
	async probeTarget(repoId: string, reviewId: string): Promise<TargetProbe> {
		const stored = this.store.read().repos[repoId]?.reviews[reviewId]
		if (!stored) throw new AppFail('not-found', 'That review no longer exists.')
		const target = targetOf(stored)
		try {
			if (target.kind === 'pr') {
				const d = await this.requireGitHub().detail(target.repo, target.number)
				const head = d.headSha !== stored.headSha
				// The base branch's tip moving (a busy main) leaves merge-base..head as it was; only a retarget changes the diff.
				const base = !!stored.pr && (d.baseRef ?? '') !== stored.pr.baseRef
				const summary = head ? `New head ${d.headSha.slice(0, 7)}` : base ? `Retargeted to ${d.baseRef}` : null
				return { repo: null, changed: head || base, summary, error: null }
			}
			// Pinned to the SHAs it was opened with: there is nothing newer to update to.
			if (target.kind === 'commits') return { repo: null, changed: false, summary: null, error: null }
			const repo = await this.reread(repoId)
			const s = await resolveBranchTarget(repo, target.headRef, target.baseRef)
			const head = s.headSha !== stored.headSha
			const base = s.baseSha !== stored.baseSha
			const summary = head
				? `${target.headRef === 'HEAD' ? 'HEAD' : shortRef(target.headRef)} is now at ${s.headSha.slice(0, 7)}`
				: base
					? `The merge base with ${shortRef(target.baseRef)} is now ${s.baseSha.slice(0, 7)}`
					: null
			return { repo, changed: head || base, summary, error: null }
		} catch (e) {
			return { repo: null, changed: false, summary: null, error: errorOf(e) }
		}
	}

	async branchPreview(repoId: string, headRef: string, baseRef: string): Promise<BranchPreview> {
		const repo = this.repo(repoId)
		try {
			const s = await resolveBranchTarget(repo, headRef, baseRef)
			const ab = await aheadBehind(repo.root, s.baseTipSha, s.headSha)
			return {
				headSha: s.headSha,
				baseTipSha: s.baseTipSha,
				mergeBase: s.baseSha,
				ahead: ab?.ahead ?? null,
				behind: ab?.behind ?? null,
				error: null,
			}
		} catch (e) {
			const find = (r: string) => repo.branches.find((b) => b.ref === r)?.sha ?? ''
			return { headSha: find(headRef), baseTipSha: find(baseRef), mergeBase: null, ahead: null, behind: null, error: errorOf(e) }
		}
	}

	/** A newer search in the same slot (the list or the quick-open palette) cancels the previous one. */
	async searchPrs(repoId: string, query: PrQuery, slot: SearchSlot = 'list'): Promise<PrPage> {
		const repo = this.githubRepoFor(repoId)
		this.searching.get(slot)?.abort()
		const ctl = new AbortController()
		this.searching.set(slot, ctl)
		try {
			const page = await this.requireGitHub().search(repo, query, ctl.signal)
			return query.filter === 'inbox' ? this.withInboxStatus(repoId, page) : page
		} catch (e) {
			// Replaced by a newer search: an expected outcome the renderer ignores, not a failure to log.
			if (ctl.signal.aborted) throw new AppFail('cancelled', 'Cancelled.')
			throw e
		} finally {
			if (this.searching.get(slot) === ctl) this.searching.delete(slot)
		}
	}

	async branchPr(repoId: string, headRef: string): Promise<BranchPr> {
		const repo = this.githubRepoFor(repoId)
		const info = this.repo(repoId)
		// refs/remotes/pr/<n> style refs (fetched with `git fetch origin pull/<n>/head:…`) belong to no configured remote.
		const b = info.branches.find((x) => x.ref === headRef)
		if (b?.kind === 'remote' && !info.remotes.some((r) => r.name === b.remote) && /^\d{1,9}$/.test(b.short))
			return { repo, head: `#${b.short}`, prs: [await this.requireGitHub().detail(repo, Number(b.short))] }
		const head = pushHead(info, headRef)
		if (!head) return { repo, head: null, prs: [] }
		const key = `${repo}|${head}`
		const hit = this.branchPrs.get(key)
		// ponytail: 2-minute cache per head keeps branch browsing within the anonymous rate limit; no invalidation on push.
		if (hit && Date.now() - hit.at < 120_000) return hit.value
		const rank = (s: string): number => (s === 'open' || s === 'draft' ? 0 : 1)
		const prs = (await this.requireGitHub().pullsForHead(repo, head)).sort(
			(a, b) => rank(a.state) - rank(b.state) || b.updatedAt.localeCompare(a.updatedAt),
		)
		const value = { repo, head, prs: prs.slice(0, 5) }
		if (this.branchPrs.size > 200) this.branchPrs.clear()
		this.branchPrs.set(key, { at: Date.now(), value })
		return value
	}

	/** Details for the preview and an open PR review, with who approved or reviewed it. A failed review read leaves `review` null. */
	async prDetail(repoId: string, number: number): Promise<PrDetail> {
		const repo = this.githubRepoFor(repoId)
		const gh = this.requireGitHub()
		const d = await gh.detail(repo, number)
		const review = await gh.prReviews(repo, number, d.headSha, d.author).catch(() => null)
		return { ...d, review }
	}

	private withInboxStatus(repoId: string, page: PrPage): PrPage {
		const viewer = this.github?.status().login ?? null
		const d = this.store.read()
		const seen = d.repos[repoId]?.seenPrs ?? {}
		const repo = this.githubRepoFor(repoId)
		// New commits you marked as seen, at the head the background check last saw (the search does not give heads).
		const seenCommits = (n: number): boolean => {
			const key = watchKey({ repo, number: n })
			const head = d.seenHeads?.[key]
			return !!head && d.inboxWatch?.state[key]?.head === head
		}
		const items = page.items.flatMap((pr) => {
			let inbox = inboxStatus(pr, viewer, pr.reviewRequested === 'you', !!seen[pr.number])
			if (inbox === 'updated' && seenCommits(pr.number)) inbox = 'reviewed'
			return inbox ? [{ ...pr, inbox }] : []
		})
		return { ...page, items: sortInbox(items), total: items.length }
	}

	/**
	 * Every pull request waiting for you, in every repository, from the background check's last look. Reads only the
	 * store, so it is free to call often.
	 */
	/** What became of AI findings in every repository's reviews: read from the store, nothing is fetched. */
	outcomes(filter: OutcomeFilter): OutcomeSummary {
		const d = this.store.read()
		return summarizeOutcomes(Object.values(d.repos), filter, new Date(), d.reviewerNotes ?? {})
	}

	/**
	 * Follows the findings of every reviewed pull request that merged past the merge, for Outcomes (see afterMerge.ts):
	 * one GitHub read per pull request not settled yet, its merge commit and the base branch's commit at the window's end
	 * fetched by id, and the lines followed in Git. Nothing is checked out or run. One pull request that can't be read
	 * doesn't stop the others; it is named in `problems`.
	 *
	 * A pull request whose merge score was seen (issue #328) also has its own added lines followed for 30 days, and each
	 * commit that changed them is put to `judge` (the model for questions): was it a fix, and how serious. Without a
	 * judge, or when one can't answer, the commit waits unjudged and is asked about next time.
	 */
	async followMerged(
		repoId: string | null,
		now = new Date(),
		judge?: (repoId: string, input: MergeFixInput) => Promise<{ level: FixLevel; why: string } | null>,
	): Promise<{ followed: number; problems: Array<string> }> {
		const gh = this.requireGitHub()
		const problems: Array<string> = []
		let followed = 0
		for (const s of Object.values(this.store.read().repos)) {
			if (repoId !== null && s.repoId !== repoId) continue
			const byPr = new Map<string, Array<Review>>() // "owner/name#N" → its reviewed snapshots with findings or a clean run
			for (const r of Object.values(s.reviews)) {
				if (!r.pr || (!r.mergeSeen && !s.aiRuns[r.id]?.some((x) => !x.fixture && (x.findings.length || isCleanRun(x))))) continue
				const key = `${r.pr.repo}#${r.pr.number}`
				byPr.set(key, [...(byPr.get(key) ?? []), r])
			}
			for (const reviews of byPr.values()) {
				const { repo, number } = reviews[0].pr!
				const known = s.merged?.[String(number)]
				const outcomeSettled = known?.outcome === null || (!!known?.outcome && worstFix(known.outcome) !== null)
				if (known === null || (known?.done && known.outcome !== undefined && outcomeSettled && known.clean !== undefined)) continue
				try {
					const d = await gh.detail(repo, number)
					if (d.state === 'closed') {
						await this.store.update((x) => void ((x.repos[s.repoId].merged ??= {})[String(number)] = null))
						continue
					}
					if (!d.mergedAt || !d.mergeCommit) continue // still open
					if (!d.baseRef) throw new AppFail('github-failed', 'GitHub no longer reports the branch it merged into.')
					const ends = Date.parse(d.mergedAt) + AFTER_MERGE_DAYS * 86_400_000
					const until = new Date(Math.min(now.getTime(), ends)).toISOString()
					const tip = await gh.branchTipAt(repo, d.baseRef, until)
					if (!tip) throw new AppFail('github-failed', `GitHub lists no commit on ${d.baseRef} by ${until}.`)
					// The snapshot that merged, else the newest one reviewed.
					const review =
						reviews.find((r) => r.headSha === d.headSha) ?? [...reviews].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
					const info = this.repos.get(s.repoId) ?? (await readRepo(s.root))
					await ensureCommits(s.root, fetchRemote(info, [repo]), [review.headSha, d.mergeCommit, tip])
					// Reverted and changed are settled. Untouched lines are followed again, and so are unknown ones: right after a
					// merge, GitHub may not list its commit yet.
					const settled = settledLines(known?.findings)
					const targets: Array<FollowTarget> = []
					for (const run of s.aiRuns[review.id] ?? []) {
						if (run.fixture) continue
						for (const f of run.findings) {
							const a = f.anchor
							if (settled[f.id] || a.side !== 'new' || !a.newPath || a.startLine === null) continue
							targets.push({ id: f.id, path: a.newPath, start: a.startLine, end: a.endLine ?? a.startLine })
						}
					}
					const pr = { repo, number, title: d.title, mergeCommit: d.mergeCommit }
					const results = await followAfterMerge(s.root, review.headSha, pr, tip, targets)
					// Only the head that merged: a score seen on an earlier head says nothing about what merged.
					const outcome =
						review.headSha === d.headSha
							? await this.followOutcome(s.root, review, pr, d.mergedAt, d.baseRef, known?.outcome, now, (input) =>
									judge ? judge(s.repoId, input) : Promise.resolve(null),
								)
							: null
					const clean = await this.followClean(s, reviews, pr, d.author, tip, known?.clean)
					const merged: MergedPr = {
						repo,
						title: d.title,
						mergeCommit: d.mergeCommit,
						mergedAt: d.mergedAt,
						baseRef: d.baseRef,
						until,
						done: now.getTime() >= ends,
						findings: { ...settled, ...Object.fromEntries(results) },
						outcome,
						clean,
					}
					await this.store.update((x) => void ((x.repos[s.repoId].merged ??= {})[String(number)] = merged))
					followed += results.size
				} catch (e) {
					problems.push(`${repo}#${number}: ${errorOf(e).message}`)
				}
			}
			await this.store.update((x) => void (x.repos[s.repoId].followedAt = now.toISOString()))
		}
		return { followed, problems }
	}

	/**
	 * A merged pull request's clean run against what others found (issue #446). The discussion is read from GitHub once,
	 * the first time; after that only a revert of the merge is looked for, in Git, until the window ends.
	 */
	private async followClean(
		s: RepoState,
		reviews: Array<Review>,
		pr: MergedRef,
		author: string | null,
		tip: string,
		known: CleanRunOutcome | null | undefined,
	): Promise<CleanRunOutcome | null> {
		let clean = known
		if (clean === undefined) {
			const runs = reviews.flatMap((r) => s.aiRuns[r.id] ?? [])
			if (!runs.some(isCleanRun)) return null
			const activity = await this.requireGitHub().activity(pr.repo, pr.number)
			// The commits threads were written on and the heads the runs read. One that can't be fetched (a force-push
			// GitHub has let go of) only leaves its own threads or run out.
			const info = this.repos.get(s.repoId) ?? (await readRepo(s.root))
			const shas = new Set([
				...runs.map((r) => r.headSha),
				...activity.threads.flatMap((t) => (t.originalCommit ? [t.originalCommit] : [])),
			])
			for (const sha of shas) await ensureCommits(s.root, fetchRemote(info, [pr.repo]), [sha]).catch(() => {})
			clean = await cleanRunOutcome({ root: s.root, reviews, runs: s.aiRuns, activity, author })
		}
		if (!clean || clean.miss || !clean.last) return clean
		const revert = await revertOf(s.root, pr, tip)
		if (!revert) return clean
		const url = `https://github.com/${pr.repo}/commit/${revert.sha}`
		return { ...clean, looked: true, miss: { by: 'revert', what: revert.subject, url } }
	}

	/**
	 * A merged pull request's own lines over the 30 days after it merged, against the merge score seen for the head that
	 * merged (issue #328). Null when no score was seen for that head. Lines that changed are settled; untouched and unknown
	 * ones are followed again until the window passes. Each new commit that changed them is judged; unjudged ones are asked again.
	 */
	private async followOutcome(
		root: string,
		review: Review,
		pr: MergedRef,
		mergedAt: string,
		baseRef: string,
		known: MergeOutcome | null | undefined,
		now: Date,
		judge: (input: MergeFixInput) => Promise<{ level: FixLevel; why: string } | null>,
	): Promise<MergeOutcome | null> {
		const seen = review.mergeSeen?.head === review.headSha ? review.mergeSeen : null
		if (!seen) return null
		let outcome: MergeOutcome = known ?? { score: seen, until: mergedAt, done: false, lines: {}, fixes: [] }
		if (!outcome.done) {
			const ends = Date.parse(mergedAt) + MERGE_OUTCOME_DAYS * 86_400_000
			const until = new Date(Math.min(now.getTime(), ends)).toISOString()
			const tip = await this.requireGitHub().branchTipAt(pr.repo, baseRef, until)
			if (!tip) throw new AppFail('github-failed', `GitHub lists no commit on ${baseRef} by ${until}.`)
			const info = this.repos.get(review.repoId) ?? (await readRepo(root))
			await ensureCommits(root, fetchRemote(info, [pr.repo]), [review.baseSha, tip])
			const settled = settledLines(outcome.lines)
			const targets = (await addedRanges(root, review.baseSha, review.headSha)).filter((t) => !settled[t.id])
			const lines = { ...settled, ...Object.fromEntries(await followAfterMerge(root, review.headSha, pr, tip, targets)) }
			const fixes = [...outcome.fixes]
			for (const r of Object.values(lines))
				if (r.commit && (r.state === 'changed' || r.state === 'reverted') && !fixes.some((f) => f.sha === r.commit!.sha))
					fixes.push({ ...r.commit, reverted: r.state === 'reverted', level: r.state === 'reverted' ? 'blocking' : null, why: null })
			outcome = { ...outcome, until, done: now.getTime() >= ends, lines, fixes }
		}
		const fixes: Array<MergeFix> = []
		for (const f of outcome.fixes) {
			if (f.level !== null) {
				fixes.push(f)
				continue
			}
			const paths = [
				...new Set(
					Object.entries(outcome.lines)
						.filter(([, r]) => r.commit?.sha === f.sha)
						.map(([id]) => id.slice(0, id.lastIndexOf(':'))),
				),
			]
			const diff = async (args: Array<string>): Promise<string> => {
				const r = await git(root, args, 4 * 1024 * 1024)
				return r.code === 0 ? r.stdout.toString('utf8') : ''
			}
			const [prDiff, message, commitDiff] = await Promise.all([
				diff(['diff', '--no-color', '--no-ext-diff', review.baseSha, review.headSha, '--', ...paths]),
				diff(['show', '-s', '--format=%B', f.sha]),
				diff(['show', '--no-color', '--no-ext-diff', '--format=', f.sha]),
			])
			const days = Math.max(0, Math.round((Date.parse(f.at) - Date.parse(mergedAt)) / 86_400_000))
			const j = await judge({
				pr: { repo: pr.repo, number: pr.number, title: pr.title },
				prDiff,
				commit: { sha: f.sha, message, diff: commitDiff },
				days,
			})
			fixes.push(j ? { ...f, level: j.level, why: j.why } : f)
		}
		return { ...outcome, fixes }
	}

	homeInbox(): HomeInbox {
		const d = this.store.read()
		const gh = this.github
		if (!gh || gh.status().state !== 'connected') return { state: 'disconnected', at: null, prs: [] }
		const watch = d.inboxWatch
		const login = gh.status().login
		// Another account's last look says nothing about this one.
		if (!watch?.prs || (login && watch.login && watch.login.toLowerCase() !== login.toLowerCase()))
			return { state: 'ready', at: null, prs: [] }
		const known = this.knownGitHubRepos()
		const muted = new Set(d.mutedRepos ?? [])
		return {
			state: 'ready',
			at: watch.at,
			prs: watch.prs
				.map((p) => withSeen(p, d.seenHeads))
				.filter(waitsForYou)
				.map((p) => ({
					...p,
					repoId: known.get(p.repo.toLowerCase()) ?? null,
					muted: muted.has(p.repo.toLowerCase()),
					appClone: isManagedClone(d.repos[known.get(p.repo.toLowerCase()) ?? '']?.root ?? ''),
				})),
		}
	}

	/** The newest AI review of every pull request that has one, on whichever of its snapshots. */
	prAiReviews(): Array<PrAiReview> {
		const newest = new Map<string, PrAiReview>()
		for (const repo of Object.values(this.store.read().repos))
			for (const r of Object.values(repo.reviews)) {
				const ai = r.pr && snapshotAi(repo.aiRuns?.[r.id] ?? [])
				if (!r.pr || !ai) continue
				const pr = watchKey(r.pr)
				if (!newest.has(pr) || newest.get(pr)!.ai.at < ai.at) newest.set(pr, { pr, headSha: r.headSha, ai })
			}
		return [...newest.values()]
	}

	async setRepoMuted(repo: string, muted: boolean): Promise<HomeInbox> {
		const key = repo.toLowerCase()
		await this.store.update((d) => {
			const rest = (d.mutedRepos ?? []).filter((r) => r !== key)
			d.mutedRepos = muted ? [...rest, key] : rest
		})
		return this.homeInbox()
	}

	/**
	 * Marks the new commits on a pull request you reviewed as seen, up to `head`: it stops waiting for you until the
	 * next push. Only for one the background check lists because of those commits, at that head.
	 */
	async markCommitsSeen(repo: string, number: number, head: string): Promise<HomeInbox> {
		const key = watchKey({ repo, number })
		const pr = this.store.read().inboxWatch?.prs?.find((p) => watchKey(p) === key)
		if (!pr || !canMarkSeen(pr)) throw new AppFail('not-found', `${repo}#${number} is not waiting for you because of new commits.`)
		if (pr.head !== head) throw new AppFail('invalid-input', `${repo}#${number} has newer commits; look again before marking them seen.`)
		await this.store.update((d) => void ((d.seenHeads ??= {})[key] = head))
		return this.homeInbox()
	}

	async markPrSeen(repoId: string, number: number): Promise<boolean> {
		if (!this.store.read().repos[repoId]) throw new AppFail('not-found', 'That repository is not open.')
		await this.store.update((d) => {
			const seen = (d.repos[repoId].seenPrs ??= {})
			seen[number] = new Date().toISOString()
			const keys = Object.keys(seen)
			// ponytail: oldest marks past 1,000 are dropped; those PRs would show as "new" again if re-requested unseen
			if (keys.length > 1000)
				for (const k of keys.sort((a, b) => seen[a].localeCompare(seen[b])).slice(0, keys.length - 1000)) delete seen[k]
		})
		return true
	}

	prGraph(repoId: string): Promise<PrGraph | null> {
		return this.requireGitHub().openPrGraph(this.githubRepoFor(repoId))
	}

	/**
	 * Where you stand on each open PR of this repository that involves you, by number: your review is wanted (requested,
	 * or new commits since you reviewed) or you're up to date. From the same two searches the notification check runs,
	 * shared across repositories and cached briefly. Null without a GitHub token.
	 */
	/** Review requests changed (seen by the background check): the next myReviews asks GitHub again. */
	forgetMyReviews(): void {
		this.watched = null
	}

	async myReviews(repoId: string): Promise<Record<number, MyReview> | null> {
		const gh = this.github
		const repo = mapping(this.repo(repoId), this.store.read().repos[repoId]?.githubRepo ?? null).selected
		if (!gh || !repo) return null
		if (!this.watched || Date.now() - this.watched.at > MY_REVIEWS_TTL_MS) {
			const r = await gh.watchRequests()
			if (!r) return null
			this.watched = { at: Date.now(), prs: r.prs }
		}
		return myReviewsIn(this.watched.prs, repo)
	}

	async setGitHubRepo(repoId: string, repo: string): Promise<GitHubMapping> {
		const info = this.repo(repoId)
		if (!mapping(info, null).candidates.some((c) => c.repo === repo))
			throw new AppFail('invalid-input', 'That repository is not one of the remotes.')
		await this.store.update((d) => {
			d.repos[repoId].githubRepo = repo
		})
		return mapping(info, repo)
	}

	async saveBrowserState(repoId: string, state: BrowserState): Promise<boolean> {
		this.repo(repoId)
		await this.store.update((d) => {
			d.repos[repoId].browser = state
		})
		return true
	}

	/**
	 * Added lines whose hidden or direction-changing characters are worth stopping an approval for (issue #223). Files too
	 * large to show are not read, like in the diff.
	 */
	async hiddenChars(comparisonId: string): Promise<Array<HiddenLine>> {
		const out: Array<HiddenLine> = []
		for (const f of this.loaded(comparisonId).comparison.files) {
			if (f.binary || f.submodule || !f.newPath || !f.additions) continue
			const p = await this.loadPatch(comparisonId, f.key, false).catch(() => null)
			if (p?.kind !== 'text') continue
			for (const l of hiddenInHunks(f.key, f.newPath, p.hunks)) {
				const found = l.found.filter((h) => h.warn)
				if (found.length) out.push({ ...l, found })
			}
		}
		return out
	}

	async loadPatch(comparisonId: string, fileKey: string, force: boolean): Promise<PatchResult> {
		const { data, file } = this.file(comparisonId, fileKey)
		if (file.binary) return { kind: 'binary' }
		const changed = (file.additions ?? 0) + (file.deletions ?? 0)
		if (!force && changed > CHANGED_LINES_LIMIT) {
			return {
				kind: 'too-large',
				reason: `${changed.toLocaleString()} changed lines (display limit ${CHANGED_LINES_LIMIT.toLocaleString()})`,
				canForce: true,
			}
		}
		const limit = force ? PATCH_FORCE_LIMIT : PATCH_LIMIT
		const { text, truncated } = await readPatch(data, file, limit)
		if (truncated) {
			return force
				? { kind: 'too-large', reason: `Patch exceeds the hard limit of ${mb(PATCH_FORCE_LIMIT)}`, canForce: false }
				: { kind: 'too-large', reason: `Patch exceeds ${mb(PATCH_LIMIT)}`, canForce: true }
		}
		const section = pickSection(parsePatch(text), file.status)
		if (!section) return { kind: 'text', hunks: [], bytes: 0 }
		if (section.binary) return { kind: 'binary' }
		return { kind: 'text', hunks: section.hunks, bytes: Buffer.byteLength(text) }
	}

	/** Full text of the newer version (older for deletions), used to expand unchanged context. */
	async loadFileLines(comparisonId: string, fileKey: string): Promise<FileLinesResult> {
		const { data } = this.file(comparisonId, fileKey)
		const b = data.blobs.get(fileKey)
		const blob = b?.newBlob ?? b?.oldBlob
		if (!blob) return { kind: 'text', lines: [] }
		const { buf, truncated } = await readBlob(data.root, blob, FILE_LINES_LIMIT)
		return blobLines(buf, truncated)
	}

	/** Any file at the head commit (base for `side: 'old'`), for the read-only view of files outside the change. */
	async loadFileAt(comparisonId: string, path: string, side: Side): Promise<FileLinesResult> {
		const data = this.loaded(comparisonId)
		const sha = side === 'old' ? data.comparison.baseSha : data.comparison.headSha
		const r = await readAt(data.root, sha, path, FILE_LINES_LIMIT)
		if (!r) throw new AppFail('not-found', `${path} is not in the ${side === 'old' ? 'base' : 'head'} commit.`)
		return blobLines(r.buf, r.truncated)
	}

	/** Which of `paths` (from file references in a finding's text) are files at the head commit. */
	async filesAtHead(comparisonId: string, paths: Array<string>): Promise<Array<string>> {
		const data = this.loaded(comparisonId)
		return [...(await filesAt(data.root, data.comparison.headSha, paths))]
	}

	/**
	 * Go to definition and find uses: text matches at one commit in the clicked file's language, with the lines this
	 * change touched marked. `from` is the clicked file and line.
	 */
	async lookupSymbol(
		comparisonId: string,
		name: string,
		side: Side,
		kind: SymbolKind,
		from: SymbolFrom | null = null,
	): Promise<SymbolLookup> {
		const data = this.loaded(comparisonId)
		const c = data.comparison
		const found = await findSymbol(data.root, side === 'old' ? c.baseSha : c.headSha, name, side, kind, from)
		await this.markChanged(c, side, [...found.hits, ...(found.others ?? [])])
		return found
	}

	/** Fills in which hits are in changed files, and on lines the change added (head) or removed (base). */
	private async markChanged(c: Comparison, side: Side, hits: Array<SymbolHit>): Promise<void> {
		const byPath = new Map(
			c.files.flatMap((f) => ((side === 'old' ? f.oldPath : f.newPath) ? [[(side === 'old' ? f.oldPath : f.newPath)!, f]] : [])),
		)
		const changed = new Map<string, Set<number>>() // file key → the lines it added (head) or removed (base)
		for (const h of hits) {
			const f = byPath.get(h.path)
			if (!f) continue
			h.fileKey = f.key
			if (!changed.has(f.key)) {
				const p = await this.loadPatch(c.id, f.key, false).catch(() => null)
				const lines = p?.kind === 'text' ? p.hunks.flatMap((x) => x.lines) : []
				changed.set(
					f.key,
					new Set(lines.flatMap((l) => (side === 'old' ? (l.kind === 'del' ? [l.oldNo!] : []) : l.kind === 'add' ? [l.newNo!] : []))),
				)
			}
			h.inDiff = changed.get(f.key)!.has(h.line)
		}
	}

	private reach = new WeakMap<ComparisonData, Promise<Record<string, FileReach>>>()

	/** What each changed file reaches (issue #466), searched once per loaded comparison. */
	async loadReach(comparisonId: string): Promise<Record<string, FileReach> | null> {
		const data = this.loaded(comparisonId)
		const c = data.comparison
		// A partial clone (every app clone is one) downloads file contents as they are read, and this search reads every
		// file. A run on this commit has already done that, so wait for one.
		if (await isPartialClone(data.root)) {
			const runs = this.store.read().repos[c.repoId]?.aiRuns[comparisonId] ?? []
			if (!runs.some((r) => r.headSha === c.headSha && r.coverage.related)) return null
		}
		let p = this.reach.get(data)
		if (!p) {
			p = this.searchReach(data)
			p.catch(() => this.reach.delete(data))
			this.reach.set(data, p)
		}
		return p
	}

	private async searchReach(data: ComparisonData): Promise<Record<string, FileReach>> {
		const c = data.comparison
		const sources: Array<FileSource> = []
		// shortcut: only the first 200 changed files, as the import trace; raise both if larger changes need it.
		for (const file of c.files.slice(0, 200)) sources.push({ file, patch: await this.loadPatch(c.id, file.key, false), fullText: null })
		const out = await findReach(data.root, c.headSha, sources)
		await this.markChanged(
			c,
			'new',
			Object.values(out).flatMap((r) => Object.values(r.groups).flat()),
		)
		return out
	}

	/**
	 * ⌘/Ctrl-click in a Python import (issue #287): the files of the module it names. A name imported with `from a.b import
	 * c` that is no module of a.b is looked up by name, keeping only definitions in a.b's files when there are any.
	 */
	async lookupImport(comparisonId: string, side: Side, from: string | null, ref: PyImportRef): Promise<SymbolLookup> {
		const data = this.loaded(comparisonId)
		const c = data.comparison
		const sha = side === 'old' ? c.baseSha : c.headSha
		const paths = await this.pathsCached(data.root, sha)
		const files = pythonModuleFiles(paths, from, ref)
		const dotted = '.'.repeat(ref.level) + ref.parts.join('.')
		if (files.length || !ref.name) {
			const byPath = new Map(
				c.files.flatMap((f) => ((side === 'old' ? f.oldPath : f.newPath) ? [[(side === 'old' ? f.oldPath : f.newPath)!, f.key]] : [])),
			)
			const hits = files
				.slice(0, MAX_SYMBOL_HITS.definition)
				.map((path) => ({ path, line: 1, text: dotted, fileKey: byPath.get(path) ?? null, inDiff: false }))
			return { name: dotted, side, kind: 'definition', by: 'module', hits, truncated: files.length > hits.length }
		}
		const name = ref.parts[ref.parts.length - 1]
		const found = await this.lookupSymbol(comparisonId, name, side, 'definition', { path: from, line: null })
		const home = new Set(pythonModuleFiles(paths, from, { ...ref, parts: ref.parts.slice(0, -1), name: false }))
		const inHome = found.hits.filter((h) => home.has(h.path))
		return inHome.length ? { ...found, hits: inHome, truncated: false } : found
	}

	// Every file path at the last few commits looked up, for resolving imports without listing the tree on each click.
	private paths = new Map<string, Promise<Array<string>>>()
	private pathsCached(root: string, sha: string): Promise<Array<string>> {
		const key = `${root}\0${sha}`
		let p = this.paths.get(key)
		if (!p) {
			p = pathsAt(root, sha).then((x) => x ?? [])
			p.catch(() => this.paths.delete(key))
			this.paths.set(key, p)
			while (this.paths.size > 4) this.paths.delete(this.paths.keys().next().value!)
		}
		return p
	}

	async saveReview(input: unknown): Promise<{ savedAt: string }> {
		const o = input as Partial<Review> | null
		const repoId = typeof o?.repoId === 'string' ? o.repoId : ''
		const id = typeof o?.id === 'string' ? o.id : ''
		const stored = this.store.read().repos[repoId]?.reviews[id]
		if (!stored || !this.repos.has(repoId)) throw new AppFail('not-found', 'This review is not open.')
		// Comments and decisions may point at findings of the review's own runs or of its commits' runs.
		const runs = [...(this.ai?.runsFor(repoId, id) ?? []), ...this.commitRunsOf(repoId, id)]
		const next = reviewUpdate(input, stored, findingRoots(runs))
		// Comments an automatic review added that this window has not loaded yet stay; once it saves them, it owns them.
		const unseen = this.unseenComments.get(id)
		if (unseen) {
			for (const c of next.comments) unseen.delete(c.id)
			next.comments.push(...stored.comments.filter((c) => unseen.has(c.id)))
			if (!unseen.size) this.unseenComments.delete(id)
		}
		for (const i of next.context?.images ?? [])
			if (!this.images.has(i.id, i.mediaType)) throw new AppFail('invalid-input', `The image “${i.name}” is not stored; add it again.`)
		const savedAt = new Date().toISOString()
		await this.store.update((d) => {
			Object.assign(d.repos[repoId].reviews[id], next, { updatedAt: savedAt })
		})
		// A new dismissal with a reason may complete a pattern across pull requests (issue #278).
		const dismissed = (r: Pick<Review, 'findingDecisions'>, fid: string): string | null => {
			const x = r.findingDecisions[fid]
			return x?.status === 'dismissed' && x.reason ? x.reason : null
		}
		if (Object.keys(next.findingDecisions).some((fid) => dismissed(next, fid) && dismissed(next, fid) !== dismissed(stored, fid)))
			this.scheduleNoteCheck(repoId)
		return { savedAt }
	}

	async startAi(reviewId: string, scopeInput: unknown, selection: ModelSelection | ReviewerChoice, overBudget = false): Promise<AiRun> {
		const { ai, access } = this.aiAccess(reviewId)
		const scope = aiStartScope(scopeInput, new Set(access.comparison.files.map((f) => f.key)))
		if (scope.kind !== 'changed') return ai.start(access, reviewId, scope, selection, { overBudget })
		const choice: ReviewerChoice = 'kind' in selection ? selection : { kind: 'model', selection }
		const plan = await this.incrementalPlan(reviewId, choice)
		// The offer was made when the dialog opened; a run that finished since, or a changed setting, can withdraw it.
		if (!plan || plan.offer.refused !== null)
			throw new AppFail('invalid-input', `${plan?.offer.refused ?? 'There is no earlier run to build on.'} Review all files instead.`)
		return ai.start(access, reviewId, { kind: 'files', fileKeys: plan.offer.review }, choice, {
			carried: { from: plan.offer.from, files: plan.files, findings: plan.findings, recheck: plan.offer.recheck },
			overBudget,
		})
	}

	/** What a run would send and cost; the changed-files scope estimates the files the incremental run would send. */
	async estimateAi(reviewId: string, choice: ReviewerChoice, scopeInput: unknown): Promise<RunEstimate> {
		const { ai, access } = this.aiAccess(reviewId)
		const scope = aiStartScope(scopeInput, new Set(access.comparison.files.map((f) => f.key)))
		if (scope.kind !== 'changed') return ai.estimate(access, scope, choice)
		const plan = await this.incrementalPlan(reviewId, choice)
		if (!plan || plan.offer.refused !== null) return ai.estimate(access, { kind: 'all' }, choice)
		const carried = new Set(plan.files.filter((f) => f.state === 'carried').map((f) => f.fileKey))
		return ai.estimate(access, { kind: 'files', fileKeys: plan.offer.review }, choice, carried)
	}

	/** Whether a run with `choice` can review only the files whose diff changed since the newest finished run. */
	async incrementalOffer(reviewId: string, choice: ReviewerChoice): Promise<IncrementalOffer | null> {
		return (await this.incrementalPlan(reviewId, choice))?.offer ?? null
	}

	/**
	 * The newest finished run of this review's pull request or branch, when it is on an earlier snapshot, and what a run
	 * with `choice` would carry from it. Null when there is none, or when this snapshot already has a newer finished run.
	 */
	private async incrementalPlan(
		reviewId: string,
		choice: ReviewerChoice,
	): Promise<{ offer: IncrementalOffer; files: Array<FileCoverage>; findings: Array<Finding> } | null> {
		const { ai } = this.aiAccess(reviewId)
		const data = this.loaded(reviewId)
		const c = data.comparison
		const repo = this.store.read().repos[c.repoId]
		const earlier = this.finishedRuns(c)[0]
		if (!earlier || earlier.reviewId === c.id) return null
		const from: CarriedRun = { runId: earlier.id, reviewId: earlier.reviewId, headSha: earlier.headSha }
		const print = ai.reviewerPrint(choice)
		const gap = print ? trustGap(earlier, print) : 'That review team no longer exists.'
		if (gap) return { offer: { from, refused: gap }, files: [], findings: [] }
		let before: Awaited<ReturnType<typeof changesBetween>>
		try {
			before = await changesBetween(data.root, earlier.baseSha, earlier.headSha, false)
		} catch {
			return {
				offer: { from, refused: `The commits the run on ${from.headSha.slice(0, 7)} reviewed are no longer in this clone.` },
				files: [],
				findings: [],
			}
		}
		const planned = planIncremental(earlier, from, before, { files: c.files, blobs: data.blobs })
		const since = await this.changedSince(data, earlier.headSha, planned.review)
		const carried = planned.carry.filter((f) => f.state === 'carried').map((f) => f.fileKey)
		const recheck = mergeRechecks(
			usersOfChangedNames(
				since,
				await Promise.all(
					carried.map(async (fileKey) => ({
						fileKey,
						patch: await this.loadPatch(reviewId, fileKey, false).catch((): PatchResult => ({ kind: 'binary' })),
					})),
				),
			),
			citersOfChangedFiles(
				earlier.findings,
				carried,
				since.map((s) => s.file),
			),
		)
		const again = new Set(recheck.map((r) => r.fileKey))
		const review = c.files.map((f) => f.key).filter((k) => planned.review.includes(k) || again.has(k))
		const kept = planned.carry.filter((f) => !again.has(f.fileKey))
		const carry = kept.filter((f) => f.state === 'carried').map((f) => f.fileKey)
		if (!carry.length)
			return { offer: { from, refused: `Every file changed since the run on ${from.headSha.slice(0, 7)}.` }, files: [], findings: [] }
		const earlierReview = repo.reviews[earlier.reviewId]
		return {
			offer: { from, review, carry, recheck, refused: null },
			files: kept,
			findings: carryFindings(earlier, from, earlierReview, repo.aiRuns[earlier.reviewId] ?? [], kept, c),
		}
	}

	/** Finished runs of every snapshot of the comparison's pull request or branch, newest first. */
	private finishedRuns(c: Comparison): Array<AiRun> {
		const repo = this.store.read().repos[c.repoId]
		const key = targetKey(targetOf(c))
		return Object.values(repo.reviews)
			.filter((r) => r.id === c.id || targetKey(targetOf(r)) === key)
			.flatMap((r) => repo.aiRuns[r.id] ?? [])
			.filter((run) => (run.status === 'completed' || run.status === 'partial') && run.finishedAt)
			.sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))
	}

	/**
	 * What a run on this snapshot is compared with: the newest finished run on a snapshot opened before it (or `pinned`),
	 * with its findings moved here. Null when there is none, or when its commits are no longer in this clone.
	 */
	private async findingBaseline(reviewId: string, pinned: CarriedRun | null): Promise<Baseline | null> {
		const data = this.loaded(reviewId)
		const c = data.comparison
		const repo = this.store.read().repos[c.repoId]
		const opened = repo.reviews[c.id]?.createdAt
		const earlier = pinned
			? repo.aiRuns[pinned.reviewId]?.find((r) => r.id === pinned.runId)
			: this.finishedRuns(c).find((r) => r.reviewId !== c.id && !!opened && repo.reviews[r.reviewId]?.createdAt < opened)
		const review = earlier && repo.reviews[earlier.reviewId]
		if (!earlier || !review) return null
		try {
			return await findingBaseline(data.root, earlier, review, repo.aiRuns[earlier.reviewId] ?? [], c)
		} catch {
			return null
		}
	}

	/**
	 * Each of `keys`' diff between `since` and the comparison's head: what changed in those files after the earlier run.
	 * A diff too large to read, or one that can't be read, is left out.
	 */
	private async changedSince(data: ComparisonData, since: string, keys: Array<string>): Promise<Array<FileSource>> {
		const out: Array<FileSource> = []
		for (const key of keys) {
			const file = data.comparison.files.find((x) => x.key === key)
			const path = file?.newPath ?? file?.oldPath
			if (!file || !path || file.binary) continue
			const r = await readPatchBetween(data.root, since, data.comparison.headSha, path, PATCH_LIMIT).catch(() => null)
			const section = r && !r.truncated ? parsePatch(r.text)[0] : undefined
			if (section && !section.binary)
				out.push({ file, patch: { kind: 'text', hunks: section.hunks, bytes: r!.text.length }, fullText: null })
		}
		return out
	}

	/**
	 * Clears the AI findings of the review's pull request or branch, on every snapshot of it, so the next run starts
	 * fresh: nothing to repeat, carry over or compare with, and no dismissals or open questions handed to the reviewer.
	 * The runs go, those on its single commits too (a commit-by-commit review would reuse them), with the decisions,
	 * conclusions and not yet posted comments made from them (see withoutFindings), so Outcomes no longer counts them.
	 * Comments already on GitHub and reviewer notes stay.
	 */
	async clearFindings(reviewId: string): Promise<Review> {
		const c = this.loaded(reviewId).comparison
		const key = targetKey(targetOf(c))
		const same = (r: Review): boolean => r.id === c.id || targetKey(targetOf(r)) === key
		// Where its runs are stored: under each snapshot, and under each of its commits (see commitRunKey).
		const runKeys = (repo: RepoState): Array<string> => [
			...Object.values(repo.reviews)
				.filter(same)
				.map((r) => r.id),
			...Object.keys(repo.aiRuns).filter((k) => k.startsWith('commit:') && repo.aiRuns[k].some((r) => r.commitOf?.target === key)),
		]
		const before = this.store.read().repos[c.repoId]
		if (before) this.ai?.forget(c.repoId, runKeys(before))
		await this.store.update((d) => {
			const repo = d.repos[c.repoId]
			if (!repo) return
			const keys = runKeys(repo)
			const findings = new Set(keys.flatMap((k) => (repo.aiRuns[k] ?? []).flatMap((run) => run.findings.map((f) => f.id))))
			for (const next of withoutFindings(Object.values(repo.reviews).filter(same), findings)) {
				const r = repo.reviews[next.id]
				Object.assign(r, { comments: next.comments, drafts: next.drafts, findingDecisions: next.findingDecisions })
				delete r.conclusion
				if (r.prepared) r.prepared = null
				this.unseenComments.delete(r.id)
			}
			for (const k of keys) delete repo.aiRuns[k]
		})
		const stored = this.store.read().repos[c.repoId]?.reviews[c.id]
		if (!stored) throw new AppFail('not-found', 'This review is not open.')
		return structuredClone(stored)
	}

	async retryAiRules(reviewId: string, runId: string, rules: Array<ReviewRule>): Promise<AiRun> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.retryRules(access, reviewId, runId, rules)
	}

	async askFinding(reviewId: string, findingId: string, question: string, model: ModelSelection | null): Promise<AiRun> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.ask(access, reviewId, findingId, question, model)
	}

	/** Up to two tests that import the changed file, read at the head commit, as examples for a test the AI writes. */
	private async testExamples(data: ComparisonData, fileKey: string): Promise<Array<{ path: string; text: string }>> {
		const file = data.comparison.files.find((f) => f.key === fileKey)
		if (!file) return []
		const [traced] = await findImporters(data.root, data.comparison.headSha, [{ file, patch: { kind: 'binary' }, fullText: null }])
		const out: Array<{ path: string; text: string }> = []
		for (const path of (traced?.tests ?? []).slice(0, 2)) {
			const r = await readAt(data.root, data.comparison.headSha, path, MAX_EXAMPLE_CHARS * 4)
			if (!r) continue
			const text = r.buf.toString('utf8')
			out.push({ path, text: text.length > MAX_EXAMPLE_CHARS ? `${text.slice(0, MAX_EXAMPLE_CHARS)}\n… (cut)` : text })
		}
		return out
	}

	async writeTest(reviewId: string, findingId: string, model: ModelSelection | null): Promise<AiRun> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.writeTest(access, reviewId, findingId, model)
	}

	async verifyFinding(reviewId: string, findingId: string, model: ModelSelection | null): Promise<AiRun> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.verify(access, reviewId, findingId, model)
	}

	/** Asks whether a finding the newest run did not raise again is still in the code; see AiController.checkFixed. */
	async checkFixed(reviewId: string, runId: string, findingId: string, model: ModelSelection | null): Promise<AiRun> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.checkFixed(access, reviewId, runId, findingId, model)
	}

	async askCode(
		reviewId: string,
		anchorInput: unknown,
		question: string,
		questionId: string | null,
		selection: ModelSelection,
	): Promise<Array<CodeQuestion>> {
		const { ai, access } = this.aiAccess(reviewId)
		const stored = this.store.read().repos[access.comparison.repoId].reviews[reviewId]
		return ai.askCode(access, reviewId, anchor(anchorInput, stored), question, questionId, selection)
	}

	/** What the change is for and where to start reading, from the AI; see AiController.explainChange. */
	async explainChange(reviewId: string, selection: ModelSelection): Promise<ChangeExplanation> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.explainChange(access, reviewId, selection)
	}

	/** The AI's conclusion on the whole change, or an answer about it; see AiController.conclude. */
	async conclude(reviewId: string, question: string | null, selection: ModelSelection): Promise<ChangeConclusion> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.conclude(access, reviewId, question, selection)
	}

	/**
	 * Drafts your reply in one of the PR's GitHub threads (see AiController.draftReply). The thread is read from GitHub
	 * again, so the draft answers its newest comment.
	 */
	async draftReply(repoId: string, reviewId: string, threadId: string, selection: ModelSelection): Promise<{ id: string; text: string }> {
		const { ai, access } = this.aiAccess(reviewId)
		const d = await this.prDiscussion(repoId, reviewId)
		if (d.status === 'unavailable') throw new AppFail('github-failed', d.reason ?? 'The thread could not be read from GitHub.')
		const thread = d.threads.find((t) => t.id === threadId)
		if (!thread) throw new AppFail('not-found', 'That thread is no longer on this pull request.')
		// Your comment that started it, to give the model the finding it came from.
		const first = thread.comments[0]
		const stored = this.store.read().repos[repoId]?.reviews[reviewId]
		const own = first
			? stored?.comments.find((c) => {
					const pub = stored.publication?.comments[c.id]
					return (pub && (pub.githubId === first.id || pub.url === first.url)) || (!!first.url && c.carried?.published?.url === first.url)
				})
			: undefined
		return ai.draftReply(access, reviewId, thread, d.viewer ?? null, own?.findingId ?? null, selection)
	}

	/** A drafted reply went out (issue #289): `sent` is the part of the reply that came from the draft `draft`. */
	async replySent(repoId: string, textId: string, draft: string, sent: string): Promise<void> {
		await this.store.update((d) => {
			const repo = d.repos[repoId]
			if (repo) markReplySent(repo, textId, draft, sent)
		})
	}

	/** "This is wrong" on the review's explanation, conclusion or an answer, or taken back (issue #289). */
	async flagAiText(reviewId: string, textId: string, flag: { note: string | null } | null): Promise<ReviewAiTexts> {
		const repoId = this.loaded(reviewId).comparison.repoId
		let found = false
		await this.store.update((d) => {
			const repo = d.repos[repoId]
			found = !!repo && flagText(repo, reviewId, textId, flag)
		})
		if (!found) throw new AppFail('not-found', 'That AI text is no longer recorded.')
		const r = this.store.read().repos[repoId]?.reviews[reviewId]
		return structuredClone({ explanation: r?.explanation ?? null, conclusion: r?.conclusion ?? null })
	}

	/**
	 * Opens the file:line references in the review's explanation or a conclusion message at the head commit (issue #289),
	 * after the text is shown, so it appears as fast as before. Only whether each file and line exists is checked; no
	 * model is asked whether the code says what the text claims.
	 */
	async checkAiCitations(reviewId: string, textId: string): Promise<ReviewAiTexts> {
		const { access } = this.aiAccess(reviewId)
		const repoId = access.comparison.repoId
		const review = this.store.read().repos[repoId]?.reviews[reviewId]
		const text = review ? aiTextOf(review, textId) : null
		if (text === null) throw new AppFail('not-found', 'That AI text is no longer on this review.')
		const resolved = access.headFiles ? await resolveCitations(findCitations(text), access.headFiles) : []
		const result = citationResult(resolved)
		await this.store.update((d) => {
			const repo = d.repos[repoId]
			if (repo) storeCitations(repo, reviewId, textId, result)
		})
		const r = this.store.read().repos[repoId]?.reviews[reviewId]
		return structuredClone({ explanation: r?.explanation ?? null, conclusion: r?.conclusion ?? null })
	}

	/** Drafts the summary of the review you are about to submit with `event` (see AiController.draftSummary). */
	async draftSummary(reviewId: string, event: ReviewEvent, selection: ModelSelection): Promise<string> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.draftSummary(access, reviewId, event, selection)
	}

	/** Rewrites summary text you wrote and checks what it cites (see AiController.rewriteSummary). */
	async rewriteSummary(
		reviewId: string,
		event: ReviewEvent,
		text: string,
		partial: boolean,
		selection: ModelSelection,
	): Promise<SummaryRewrite> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.rewriteSummary(access, reviewId, event, text, partial, selection)
	}

	/** See AiController.consistencyPlan (issue #196). */
	consistencyPlan(reviewId: string): { findings: number; requests: number } {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.consistencyPlan(access.comparison.repoId, reviewId)
	}

	/** See AiController.checkConsistency (issue #196). */
	checkConsistency(reviewId: string, selection: ModelSelection): Promise<ConsistencyReport> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.checkConsistency(access, reviewId, selection)
	}

	/**
	 * Every home reviewer notes can be kept in. First the wider ones (issue #448): every repository, then every
	 * repository of each owner seen here. Then the repositories (issue #278): one per GitHub repository, however many
	 * clones of it are open, else each clone on its own; plus any that still have notes but are no longer open here.
	 */
	notesRepos(repoId: string | null): { repos: Array<NotesRepo>; current: string | null } {
		const d = this.store.read()
		const labels = new Map<string, string>()
		for (const s of Object.values(d.repos)) {
			const key = notesKeyOf(s)
			if (!labels.has(key) || !isManagedClone(s.root)) labels.set(key, key.startsWith('local:') ? basename(s.root) : key)
		}
		const stored = Object.keys(d.reviewerNotes ?? {})
		for (const key of stored) if (!labels.has(key) && !wideScope(key)) labels.set(key, key.replace(/^local:/, ''))
		const entry = (key: string, label: string): NotesRepo => ({ key, label, notes: d.reviewerNotes?.[key]?.length ?? 0 })
		const repos = [...labels].map(([key, label]) => entry(key, label))
		repos.sort((a, b) => a.label.localeCompare(b.label))
		// "*" sorts before every owner's name.
		const wide = [
			...new Set([EVERYWHERE, ...[...labels.keys()].flatMap((k) => notesKeysFor(k).slice(1)), ...stored.filter(wideScope)]),
		].sort()
		const s = repoId ? d.repos[repoId] : undefined
		const label = (k: string): string => wideScope(k)!.replace(/^e/, 'E')
		return { repos: [...wide.map((k) => entry(k, label(k))), ...repos], current: s ? notesKeyOf(s) : null }
	}

	reviewerNotes(key: string): Array<ReviewerNote> {
		return this.store.read().reviewerNotes?.[key] ?? []
	}

	async saveReviewerNote(key: string, edit: ReviewerNoteEdit): Promise<Array<ReviewerNote>> {
		let out: Array<ReviewerNote> = []
		await this.store.update((d) => {
			const list = [...(d.reviewerNotes?.[key] ?? [])]
			const now = new Date().toISOString()
			const { id, ...rest } = edit
			if (id === null) {
				if (list.length >= maxNotes(key)) throw new AppFail('invalid-input', `${notesFull(key)}.`)
				list.push({ id: randomUUID(), ...rest, addedAt: now, editedAt: null })
			} else {
				const i = list.findIndex((n) => n.id === id)
				if (i < 0) throw new AppFail('not-found', 'That note no longer exists.')
				const cur = list[i]
				const changed = cur.text !== rest.text || cur.rule !== rest.rule || cur.paths.join('\n') !== rest.paths.join('\n')
				list[i] = { ...cur, ...rest, editedAt: changed ? now : cur.editedAt }
			}
			d.reviewerNotes = { ...d.reviewerNotes, [key]: list }
			out = list
		})
		return out
	}

	async deleteReviewerNote(key: string, id: string): Promise<Array<ReviewerNote>> {
		let out: Array<ReviewerNote> = []
		await this.store.update((d) => {
			const list = (d.reviewerNotes?.[key] ?? []).filter((n) => n.id !== id)
			const next = { ...d.reviewerNotes }
			if (list.length) next[key] = list
			else delete next[key]
			d.reviewerNotes = next
			out = list
		})
		return out
	}

	/**
	 * Moves a note to another home as it is (issue #448): to its owner or to every repository, or back to one
	 * repository. It keeps its id and the dismissals it came from, so nothing is suggested again for them.
	 */
	async moveReviewerNote(from: string, id: string, to: string): Promise<Array<ReviewerNote>> {
		let out: Array<ReviewerNote> = []
		await this.store.update((d) => {
			const list = d.reviewerNotes?.[from] ?? []
			const note = list.find((n) => n.id === id)
			if (!note) throw new AppFail('not-found', 'That note no longer exists.')
			out = list
			if (to === from) return
			const there = d.reviewerNotes?.[to] ?? []
			if (there.length >= maxNotes(to)) throw new AppFail('invalid-input', `${notesFull(to)}. Delete one there first.`)
			out = list.filter((n) => n !== note)
			const next = { ...d.reviewerNotes, [to]: [...there, note] }
			if (out.length) next[from] = out
			else delete next[from]
			d.reviewerNotes = next
		})
		return out
	}

	/** How each reviewer note of a repository is doing (issue #278), in the notes' order. */
	noteChecks(key: string): Array<NoteCheck> {
		const d = this.store.read()
		return noteChecks(Object.values(d.repos), d.reviewerNotes ?? {}, key)
	}

	/** The notes suggested from your dismissals for a repository, newest first. */
	noteSuggestions(key: string): Array<NoteSuggestion> {
		return [...(this.store.read().noteSuggestions?.[key] ?? [])].sort((a, b) => b.at.localeCompare(a.at))
	}

	/**
	 * Accept turns a suggestion into a note that keeps the dismissals it came from; Not now and Never keep it, so its
	 * dismissals don't make it again; undoing a Never drops it, so they count again.
	 */
	async settleNoteSuggestion(key: string, id: string, action: NoteSuggestionAction): Promise<Array<NoteSuggestion>> {
		await this.store.update((d) => {
			const list = [...(d.noteSuggestions?.[key] ?? [])]
			const i = list.findIndex((x) => x.id === id)
			if (i < 0) throw new AppFail('not-found', 'That suggestion no longer exists.')
			const s = list[i]
			if (action.kind === 'accept') {
				const notes = d.reviewerNotes?.[key] ?? []
				if (notes.length >= MAX_REVIEWER_NOTES)
					throw new AppFail('invalid-input', `A repository can have at most ${MAX_REVIEWER_NOTES} reviewer notes. Delete one first.`)
				const note: ReviewerNote = {
					id: randomUUID(),
					text: action.text,
					rule: s.rule,
					paths: action.paths,
					on: true,
					addedAt: new Date().toISOString(),
					editedAt: null,
					from: s.from,
				}
				d.reviewerNotes = { ...d.reviewerNotes, [key]: [...notes, note] }
				list.splice(i, 1)
			} else if (action.kind === 'undo') list.splice(i, 1)
			else list[i] = { ...s, state: action.kind, laterAt: action.kind === 'later' ? s.from.length : null }
			const next = { ...d.noteSuggestions }
			if (list.length) next[key] = list
			else delete next[key]
			d.noteSuggestions = next
		})
		this.notePatterns?.changed(key)
		return this.noteSuggestions(key)
	}

	/** Checks a repository for dismissal patterns a little after you dismiss, so a note you add straight after counts. */
	private scheduleNoteCheck(repoId: string): void {
		const repo = this.store.read().repos[repoId]
		if (!repo || !this.notePatterns) return
		const key = notesKeyOf(repo)
		clearTimeout(this.noteTimers.get(key))
		const t = setTimeout(() => {
			this.noteTimers.delete(key)
			void this.checkDismissalPatterns(key).catch((e) => console.warn('Dismissal patterns could not be checked:', e))
		}, NOTE_CHECK_DELAY_MS)
		t.unref?.()
		this.noteTimers.set(key, t)
	}

	/**
	 * Looks for rules and reasons with enough dismissals no note or suggestion holds (notePatterns.ts), and asks the
	 * model for questions to group each and draft notes. Without that model, or with a budget reached, nothing is asked.
	 * One check per repository at a time; a check asked for meanwhile runs after it.
	 */
	checkDismissalPatterns(key: string): Promise<void> {
		const running = this.noteChecking.get(key)
		const next = (running ?? Promise.resolve()).then(() => this.checkPatternsNow(key))
		const tracked = next.finally(() => {
			if (this.noteChecking.get(key) === tracked) this.noteChecking.delete(key)
		})
		this.noteChecking.set(key, tracked)
		return tracked
	}

	private async checkPatternsNow(key: string): Promise<void> {
		const selection = this.notePatterns?.model() ?? null
		if (!selection || !this.ai) return
		const d = this.store.read()
		const notes = d.reviewerNotes?.[key] ?? []
		const suggestions = d.noteSuggestions?.[key] ?? []
		// A note moved to a wider home (issue #448) still holds the dismissals it came from.
		const held = notesKeysFor(key).flatMap((k) => d.reviewerNotes?.[k] ?? [])
		const free = freeDismissals(collectDismissals(d, key), held, suggestions)
		let surfaced = 0
		for (const bucket of bucketsToCheck(free, notes, suggestions, d.noteChecks?.[key] ?? {})) {
			const { input, groups, labels } = draftInputFor(bucket, notes, suggestions)
			const drafted = await this.ai.draftNoteGroups(input, selection)
			if (!drafted) return // a budget is reached: try again after the next dismissal
			await this.store.update((s) => {
				// Read again: you may have settled a suggestion or changed a note while the model answered.
				const out = applyGroups(
					bucket,
					drafted.groups,
					groups,
					labels,
					s.reviewerNotes?.[key] ?? [],
					s.noteSuggestions?.[key] ?? [],
					drafted.model,
				)
				surfaced += out.surfaced
				if (out.notes.length) s.reviewerNotes = { ...s.reviewerNotes, [key]: out.notes }
				if (out.suggestions.length) s.noteSuggestions = { ...s.noteSuggestions, [key]: out.suggestions }
				s.noteChecks = { ...s.noteChecks, [key]: { ...s.noteChecks?.[key], [bucket.id]: bucket.hash } }
			})
		}
		if (surfaced) this.notePatterns?.changed(key)
	}

	/** Your review style note, or null until it is built. */
	reviewStyle(): ReviewStyle | null {
		return this.store.read().reviewStyle ?? null
	}

	/**
	 * Builds your review style note from your comments in the app and your review comments on GitHub. A note you edited
	 * by hand is kept: the new one waits in `proposed` until you take or drop it.
	 */
	async buildReviewStyle(selection: ModelSelection, auto: number | null = null): Promise<ReviewStyle> {
		if (!this.ai) throw new AppFail('ai-unavailable', 'AI review is not available.')
		// GitHub adds examples when it can; without a token or when it fails, the app's own comments still count.
		const picked = this.store.read().stylePrs ?? []
		const github = this.github ? await this.github.myReviewComments(picked, AbortSignal.timeout(30_000)).catch(() => null) : null
		const examples = styleExamples(Object.values(this.store.read().repos), github ?? [])
		const count = exampleCount(examples)
		if (count < MIN_EXAMPLES)
			throw new AppFail(
				'invalid-input',
				`Only ${count} of your comments ${count === 1 ? 'was' : 'were'} found, and at least ${MIN_EXAMPLES} are needed. ${github === null ? 'Connect GitHub, or write' : 'Write'} a few more review comments, or edit some findings before posting them, then try again.`,
			)
		const text = await this.ai.buildReviewStyle(examples, selection)
		const built = { text, builtAt: new Date().toISOString(), basis: styleBasis(examples, github ? picked.length : 0), auto }
		let next: ReviewStyle | null = null
		await this.store.update((d) => {
			const cur = d.reviewStyle
			next = cur?.edited
				? { ...cur, proposed: built, autoFailed: null }
				: { ...built, on: cur?.on ?? true, edited: false, proposed: null, autoFailed: null }
			d.reviewStyle = next
		})
		return next!
	}

	/**
	 * Updates the note on its own once you have added STYLE_REFRESH_EVERY new examples since it (or the rebuild waiting
	 * for you) was built, or since the last update on its own failed. Called after a review run; does nothing while the
	 * note is off or not built, so it never costs anything unless you use it.
	 */
	async refreshReviewStyle(selection: ModelSelection | null): Promise<void> {
		const cur = this.store.read().reviewStyle
		if (!cur?.on || !selection || !this.ai) return
		const since = [cur.proposed?.builtAt ?? cur.builtAt, cur.autoFailed?.at ?? ''].reduce((a, b) => (a > b ? a : b))
		const added = newExamplesSince(Object.values(this.store.read().repos), since)
		if (added < STYLE_REFRESH_EVERY) return
		try {
			await this.buildReviewStyle(selection, added)
		} catch (e) {
			if (e instanceof AppFail && e.code === 'ai-busy') return // you are building it yourself
			const message = e instanceof Error ? e.message : String(e)
			await this.store.update((d) => {
				if (d.reviewStyle) d.reviewStyle = { ...d.reviewStyle, autoFailed: { at: new Date().toISOString(), message } }
			})
		}
	}

	/** The pull requests you picked for your review style; empty means the ones you reviewed most recently. */
	stylePrs(): Array<StylePr> {
		return this.store.read().stylePrs ?? []
	}

	async setStylePrs(next: Array<StylePr>): Promise<Array<StylePr>> {
		await this.store.update((d) => void (d.stylePrs = next))
		return next
	}

	async reviewedPrs(query: string): Promise<Array<ReviewedPr>> {
		if (!this.github) throw new AppFail('github-failed', 'GitHub is not available.')
		return this.github.reviewedPrs(query, AbortSignal.timeout(30_000))
	}

	/** Saves the note as you edited it, and whether it is used. */
	async setReviewStyle(next: { text: string; on: boolean }): Promise<ReviewStyle> {
		let out: ReviewStyle | null = null
		await this.store.update((d) => {
			const cur = d.reviewStyle
			if (!cur) throw new AppFail('not-found', 'Build your review style first.')
			const text = next.text.trim()
			if (!text) throw new AppFail('invalid-input', 'The note is empty. Turn it off instead, or build it again.')
			out = { ...cur, text, on: next.on, edited: cur.edited || text !== cur.text }
			d.reviewStyle = out
		})
		return out!
	}

	/** Takes the rebuilt note in place of the one you edited, or drops it. */
	async settleReviewStyle(accept: boolean): Promise<ReviewStyle> {
		let out: ReviewStyle | null = null
		await this.store.update((d) => {
			const cur = d.reviewStyle
			if (!cur) throw new AppFail('not-found', 'Build your review style first.')
			out = accept && cur.proposed ? { ...cur, ...cur.proposed, edited: false, proposed: null } : { ...cur, proposed: null }
			d.reviewStyle = out
		})
		return out!
	}

	async deleteCodeQuestion(reviewId: string, questionId: string): Promise<Array<CodeQuestion>> {
		const { ai, access } = this.aiAccess(reviewId)
		return ai.deleteCodeQuestion(access.comparison.repoId, reviewId, questionId)
	}

	private aiAccess(reviewId: string): { ai: AiController; access: ComparisonAccess } {
		if (!this.ai) throw new AppFail('ai-unavailable', 'AI review is not available.')
		const data = this.comparisons.get(reviewId)
		if (!data) throw new AppFail('not-found', 'That comparison is not loaded.')
		const repoId = data.comparison.repoId
		if (!this.store.read().repos[repoId]?.reviews[reviewId]) throw new AppFail('not-found', 'That review is not open.')
		return {
			ai: this.ai,
			access: {
				comparison: data.comparison,
				loadPatch: (key) => this.loadPatch(reviewId, key, false),
				loadFileLines: (key) => this.loadFileLines(reviewId, key),
				findRelated: (sources, signal) => findRelated(data.root, data.comparison.headSha, sources, signal),
				testExamples: (fileKey) => this.testExamples(data, fileKey),
				pastDecisions: () => this.pastDecisions(repoId, data.comparison),
				fileRecords: () => {
					const { repos } = this.store.read()
					const c = data.comparison
					const key = targetKey(targetOf(c))
					return fileRecords(Object.values(repos), notesKeyOf(repos[repoId]), (r) => r.id === c.id || targetKey(targetOf(r)) === key)
				},
				reviewerNotes: () => {
					const repo = this.store.read().repos[repoId]
					// Its own notes first, then its owner's and the ones for every repository (issue #448), each saying so.
					if (!repo) return []
					return notesKeysFor(notesKeyOf(repo)).flatMap((k) => {
						const scope = wideScope(k)
						return this.reviewerNotes(k).flatMap((n) => (n.on ? [scope ? { ...n, scope } : n] : []))
					})
				},
				earlierLimitations: () => this.earlierLimitations(repoId, data.comparison),
				circling: () => this.circling(repoId, data.comparison, data.root),
				findingBaseline: (pinned) => this.findingBaseline(reviewId, pinned),
				tools: (budget, external) =>
					createReviewTools(
						{
							root: data.root,
							baseSha: data.comparison.baseSha,
							headSha: data.comparison.headSha,
							tipSha: this.driftTips.get(reviewId) ?? null,
							originalSha: this.takeoverHeads.get(reviewId) ?? null,
						},
						budget,
						external,
					),
				loadDrift: data.comparison.pr ? (used, signal) => this.driftFact(repoId, reviewId, used, signal) : undefined,
				loadOverlap: data.comparison.pr ? (signal) => this.overlapFact(repoId, reviewId, signal) : undefined,
				loadMergeData: (signal) => this.mergeData(repoId, reviewId, signal),
				openExternal: this.mcp ? (signal) => this.mcp!.open(data.root, signal) : undefined,
				loadBackground: data.comparison.pr ? (signal) => this.prBackground(repoId, reviewId, signal) : undefined,
				commits: () => commitMessages(data.root, data.comparison.baseSha, data.comparison.headSha),
				headFiles: {
					read: async (path) => {
						const r = await readAt(data.root, data.comparison.headSha, path, FILE_LINES_LIMIT).catch(() => null)
						const l = r ? blobLines(r.buf, r.truncated) : null
						return l?.kind === 'text' ? l.lines : null
					},
					paths: async () => (await pathsAt(data.root, data.comparison.headSha).catch(() => null)) ?? [],
					changed: data.comparison.files.flatMap((f) => (f.newPath ? [f.newPath] : [])),
				},
				reviewContext: () => this.store.read().repos[repoId]?.reviews[reviewId]?.context ?? null,
				contextImages: async () => {
					const list = this.store.read().repos[repoId]?.reviews[reviewId]?.context?.images ?? []
					return Promise.all(
						list.map(async (i) => ({
							name: i.name,
							mediaType: i.mediaType,
							data: (await this.images.read(i.id, i.mediaType)).toString('base64'),
						})),
					)
				},
				loadFacts: (sources, signal) => {
					const c = data.comparison
					const gh = this.github
					// CI results for exactly the commit under review: the PR's repository, or the branch's mapped GitHub repository.
					const repo = c.pr?.repo ?? mapping(this.repo(repoId), this.store.read().repos[repoId]?.githubRepo ?? null).selected
					return loadFacts({
						root: data.root,
						baseSha: c.baseSha,
						headSha: c.headSha,
						sources,
						checks: gh && repo ? () => gh.checks(repo, c.headSha, signal) : null,
						annotations: gh && repo ? (id) => gh.annotations(repo, id, signal) : null,
						jobLog: gh && repo ? (id) => gh.jobLog(repo, id, signal) : null,
						baseChecks: gh && repo ? () => this.baseChecks(data.root, repo, c.baseSha, signal) : null,
						signal,
					})
				},
			},
		}
	}

	private requireGitHub(): GitHubService {
		if (!this.github) throw new AppFail('github-failed', 'GitHub is not available.')
		return this.github
	}

	private githubRepoFor(repoId: string): string {
		const m = mapping(this.repo(repoId), this.store.read().repos[repoId]?.githubRepo ?? null)
		if (!m.selected) throw new AppFail('github-not-found', 'None of this repository’s remotes point to github.com.')
		return m.selected
	}

	/** Settings › Reviewing: stepping through commits is off until turned on, and nothing here runs while it is off. */
	private requireStepCommits(): void {
		if (this.store.read().stepCommits !== true)
			throw new AppFail('invalid-input', 'Stepping through commits is off. Turn it on in Settings › Reviewing.')
	}

	/** An open pull request or branch review, to step through its commits. */
	private steppable(reviewId: string): ComparisonData {
		this.requireStepCommits()
		const data = this.comparisons.get(reviewId)
		if (!data) throw new AppFail('not-found', 'That comparison is not loaded.')
		if (data.comparison.target?.kind === 'commits') throw new AppFail('invalid-input', 'A commits review is already a view of its commits.')
		return data
	}

	/**
	 * The review's commits to step through, oldest first, without merges, the first MAX_STEP_COMMITS; fixup! commits are
	 * folded into the commit they name (see foldFixups) unless you asked to see them on their own. `total` counts them all.
	 */
	private async steps(reviewId: string, data: ComparisonData): Promise<{ commits: Array<CommitEntry>; total: number; folded: number }> {
		const c = data.comparison
		const separate = this.separateFixups.has(reviewId)
		const key = `${data.root}|${c.baseSha}..${c.headSha}|${separate}`
		let list = this.stepLists.get(key)
		if (!list) {
			list = listCommits(data.root, c.baseSha, c.headSha, Number.MAX_SAFE_INTEGER).then(({ commits }) =>
				separate ? { steps: commits, folded: 0 } : foldFixups(data.root, commits),
			)
			list.catch(() => this.stepLists.delete(key))
			this.stepLists.set(key, list)
			while (this.stepLists.size > 20) this.stepLists.delete(this.stepLists.keys().next().value!)
		}
		const { steps, folded } = await list
		return { commits: steps.slice(0, MAX_STEP_COMMITS), total: steps.length, folded }
	}

	/** The review's own commits, oldest first, without merges; fixups folded in (issue #276) unless shown on their own. */
	async commitList(reviewId: string): Promise<CommitList> {
		const data = this.steppable(reviewId)
		const { commits, total, folded } = await this.steps(reviewId, data)
		return { reviewId, commits, total, fixups: folded, separate: this.separateFixups.has(reviewId) }
	}

	/** Shows the review's fixup! commits on their own (`separate`) or folded into the commit they name again. */
	async separateFixupCommits(reviewId: string, separate: boolean): Promise<CommitList> {
		this.steppable(reviewId)
		if (separate) this.separateFixups.add(reviewId)
		else this.separateFixups.delete(reviewId)
		return this.commitList(reviewId)
	}

	/** One of the review's commits on its own: parent..sha, kept so its files can be read like any comparison's. */
	async openCommit(reviewId: string, sha: string): Promise<CommitView> {
		const data = this.steppable(reviewId)
		const c = data.comparison
		const { commits } = await this.steps(reviewId, data)
		const entry = commits.find((x) => x.sha === sha)
		if (!entry) throw new AppFail('not-found', 'That commit is not one of this review’s commits.')
		const id = `${entry.parent}..${entry.sha}`
		let view = this.commitViews.get(id)
		if (!view) {
			const { files, blobs } = await changesBetween(data.root, entry.parent, entry.sha, true)
			view = {
				root: data.root,
				blobs,
				comparison: {
					id,
					repoId: c.repoId,
					baseRef: entry.parent,
					baseTipSha: entry.parent,
					baseSha: entry.parent,
					headSha: entry.sha,
					headRef: null,
					target: { kind: 'commits', from: entry.parent, to: entry.sha, mergeBase: false },
					pr: null,
					files,
				},
			}
		}
		this.commitViews.delete(id)
		this.commitViews.set(id, view)
		while (this.commitViews.size > 40) this.commitViews.delete(this.commitViews.keys().next().value!)
		return { comparison: view.comparison, entry, body: await commitBody(data.root, entry.sha) }
	}

	/** One of the review's commits as the AI check reads it: its message, files and their diffs. */
	private async commitCheckInput(reviewId: string, sha: string): Promise<Omit<CommitCheckInput, 'maxChars'>> {
		const view = await this.openCommit(reviewId, sha)
		const patches = new Map<string, PatchResult | null>()
		for (const f of view.comparison.files)
			if (!f.binary && !f.submodule) patches.set(f.key, await this.loadPatch(view.comparison.id, f.key, false).catch(() => null))
		return { entry: view.entry, body: view.body, files: view.comparison.files, patches }
	}

	/**
	 * Starts an AI review of one of the review's commits, on that commit's own diff, with its message and the earlier
	 * commits' messages as context (beside your notes and files for the review). Its run is kept under
	 * commitRunKey(target, sha), apart from any snapshot's own runs, so later snapshots of the same pull request or branch
	 * reuse it; its findings are anchored in that commit's version.
	 */
	async startCommitReview(
		reviewId: string,
		sha: string,
		choice: ReviewerChoice,
		overBudget: boolean,
	): Promise<AiRun | { skipped: string }> {
		if (!this.ai) throw new AppFail('ai-unavailable', 'AI review is not available.')
		const head = this.steppable(reviewId)
		const repoId = head.comparison.repoId
		if (!this.store.read().repos[repoId]?.reviews[reviewId]) throw new AppFail('not-found', 'That review is not open.')
		const view = await this.openCommit(reviewId, sha)
		const data = this.commitViews.get(view.comparison.id)!
		// Nothing it added is left in the latest code: reviewing it on its own would only find problems that are gone.
		if (await this.superseded(reviewId, view))
			return { skipped: 'Everything this commit added was changed again by later commits, so the AI did not review it on its own.' }
		const { commits } = await this.steps(reviewId, head)
		const at = commits.findIndex((x) => x.sha === sha)
		const notes = commitRunNotes(view, at, commits, this.store.read().repos[repoId]?.reviews[reviewId]?.context?.notes ?? '')
		const id = view.comparison.id
		const access: ComparisonAccess = {
			comparison: data.comparison,
			loadPatch: (key) => this.loadPatch(id, key, false),
			loadFileLines: (key) => this.loadFileLines(id, key),
			findRelated: (sources, signal) => findRelated(data.root, data.comparison.headSha, sources, signal),
			testExamples: (fileKey) => this.testExamples(data, fileKey),
			tools: (budget, external) =>
				createReviewTools({ root: data.root, baseSha: data.comparison.baseSha, headSha: data.comparison.headSha }, budget, external),
			openExternal: this.mcp ? (signal) => this.mcp!.open(data.root, signal) : undefined,
			reviewContext: () => {
				const c = this.store.read().repos[repoId]?.reviews[reviewId]?.context
				return { notes, files: c?.files ?? [], images: c?.images ?? [] }
			},
		}
		const target = targetKey(targetOf(this.store.read().repos[repoId].reviews[reviewId]))
		const key = commitRunKey(target, sha)
		const run = await this.ai.start(access, key, { kind: 'all' }, choice, { overBudget, commitOf: { reviewId, target, sha } })
		return run
	}

	/**
	 * Whether later commits changed everything a commit added: it adds lines, none of them is in the latest code, and it
	 * deletes no file. Binary files, and commits that only remove lines, are never counted as gone.
	 */
	private async superseded(reviewId: string, view: CommitView): Promise<boolean> {
		let added = 0
		for (const f of view.comparison.files) {
			if (f.status === 'deleted' || f.binary || f.submodule) return false
			const p = await this.loadPatch(view.comparison.id, f.key, false).catch(() => null)
			if (!p || p.kind !== 'text') return false
			const lines = p.hunks.flatMap((h) => h.lines.filter((l) => l.kind === 'add').map((l) => l.newNo!))
			if (!lines.length) continue
			added += lines.length
			const map = await this.commitFileMap(reviewId, view.comparison.id, f.key)
			if (map.headFileKey && lines.some((n) => shiftRange(map.shifts, n, n))) return false
		}
		return added > 0
	}

	/**
	 * Ends a commit-by-commit review: the notes each commit's review raised (the newest finished review of each of the
	 * review's commits, from any snapshot) are checked against the final code, like a reviewer reading the commits in
	 * order would at the end. A note on lines nobody changed later holds as it is. One on lines a later commit changed is
	 * asked about once (see AiController.checkAtHead) and kept only if it is still there. One whose file a later commit
	 * deleted, or that the pull request ends up not changing, is gone. What holds becomes an ordinary finished run of the
	 * review, its findings anchored in the final code, each saying the commit it came from.
	 */
	async finishCommitReview(reviewId: string): Promise<AiRun> {
		const ai = this.ai
		if (!ai) throw new AppFail('ai-unavailable', 'AI review is not available.')
		const head = this.steppable(reviewId)
		const c = head.comparison
		const repoId = c.repoId
		const { commits } = await this.steps(reviewId, head)
		const byCommit = new Map<string, AiRun>()
		for (const r of this.commitRunsOf(repoId, reviewId))
			if ((r.status === 'completed' || r.status === 'partial') && r.commitOf) byCommit.set(r.commitOf.sha, r) // newest last
		const reviewed = commits.flatMap((x) => (byCommit.has(x.sha) ? [{ entry: x, run: byCommit.get(x.sha)! }] : []))
		if (!reviewed.length) throw new AppFail('invalid-input', 'No commit of this review has an AI review yet.')

		const kept: Array<Finding> = []
		const dropped: Array<{ sha: string; title: string; why: string }> = []
		let notes = 0
		for (const { entry, run } of reviewed) {
			const mapper = new Mapper(head.root, entry.sha, c.headSha)
			const runKey = run.reviewId
			for (const f of run.findings) {
				if (f.mergedInto) continue
				notes++
				const a = f.anchor
				const drop = (why: string): void => void dropped.push({ sha: entry.folded?.original ?? entry.sha, title: f.title, why })
				const path = a.newPath ?? a.oldPath
				const m = path ? await mapper.move(path) : null
				if (!m?.path) {
					drop(`A later commit deletes ${path}.`)
					continue
				}
				const file = c.files.find((x) => x.newPath === m.path)
				if (!file) {
					drop(`${m.path} ends up unchanged in this ${c.pr ? 'pull request' : 'branch'}: later commits undid this commit’s change.`)
					continue
				}
				const keep = (at: Partial<Anchor>, atHead?: FindingVerification): void => {
					const { repeatOf: _r, previous: _p, carried: _c, atHead: _a, ...rest } = f
					kept.push({
						...rest,
						id: randomUUID(),
						anchor: {
							...a,
							baseSha: c.baseSha,
							headSha: c.headSha,
							fileKey: file.key,
							oldPath: file.oldPath,
							newPath: file.newPath,
							...at,
						},
						repeatOf: null,
						fromCommit: { sha: entry.folded?.original ?? entry.sha, subject: entry.subject },
						...(atHead ? { atHead } : {}),
					})
				}
				if (a.side !== 'new' || a.startLine === null || a.endLine === null) {
					keep({ side: null, startLine: null, endLine: null }) // on the file, or on lines this commit removed
					continue
				}
				const same = await mapper.range(m, a.startLine, a.endLine)
				if (same) {
					keep({ side: 'new', startLine: same.start, endLine: same.end })
					continue
				}
				// Its lines changed later: is the problem still in the final code?
				const near = await mapper.near(m, a.startLine, a.endLine)
				const at: Anchor = {
					...a,
					baseSha: c.baseSha,
					headSha: c.headSha,
					fileKey: file.key,
					oldPath: file.oldPath,
					newPath: file.newPath,
					startLine: near.start,
					endLine: near.end,
				}
				const text = await readAt(head.root, c.headSha, m.path, FILE_LINES_LIMIT).catch(() => null)
				const lines = text ? blobLines(text.buf, text.truncated) : null
				const around = codeAround({ ...f, anchor: at }, null, lines?.kind === 'text' ? lines.lines : null)
				const check = await ai.checkAtHead(repoId, runKey, run.id, f.id, at, around, entry.sha)
				if (check.verdict === 'wrong') drop(check.reason || 'A later commit fixed it.')
				else keep({ side: 'new', startLine: near.start, endLine: near.end }, check)
			}
		}
		const last = reviewed[reviewed.length - 1].run
		const now = new Date().toISOString()
		const id = randomUUID()
		const run: AiRun = {
			id,
			reviewId,
			repoId,
			baseSha: c.baseSha,
			headSha: c.headSha,
			provider: last.provider,
			providerLabel: last.providerLabel,
			model: last.model,
			fixture: last.fixture,
			connectionId: last.connectionId ?? null,
			connectionLabel: last.connectionLabel ?? null,
			protocol: last.protocol ?? null,
			endpoint: last.endpoint ?? null,
			limitsUsed: last.limitsUsed ?? null,
			notices: [
				`Reviewed commit by commit: ${reviewed.length} of ${commits.length} commits. ${notes} note${notes === 1 ? '' : 's'}, ${dropped.length} of them no longer true in the final code.`,
			],
			promptVersion: last.promptVersion,
			scope: { kind: 'all' },
			status: 'completed',
			startedAt: reviewed[0].run.startedAt,
			finishedAt: now,
			coverage: {
				files: c.files.map((f) => ({ fileKey: f.key, state: 'reviewed', reason: null })),
				skippedRanges: [],
				supplied: [],
				batchesTotal: reviewed.length,
				batchesDone: reviewed.length,
				batchesFailed: 0,
				inputChars: reviewed.reduce((n, x) => n + x.run.coverage.inputChars, 0),
			},
			findings: kept.map((f) => ({ ...f, runId: id })),
			rejected: [],
			limitations: [],
			errors: [],
			usage: null,
			team: last.team ?? null,
			persona: last.persona ?? null,
			levels: last.levels,
			byCommit: { commits: reviewed.length, notes, dropped },
		}
		return ai.addRun(repoId, run)
	}

	/**
	 * How far along the review's commits each of `tips` (heads you reviewed earlier) reaches: the index of the last of
	 * these commits it contains, or -1 when it contains none of them (rebased away, unknown here, or nothing reviewed).
	 */
	async reviewedUpTo(reviewId: string, tips: Array<string>): Promise<Array<number>> {
		const data = this.steppable(reviewId)
		const c = data.comparison
		const { commits } = await this.steps(reviewId, data)
		// A folded commit is reached when it and all its fixups are.
		const real = (x: CommitEntry) => (x.folded ? [x.folded.original, ...x.folded.fixups.map((f) => f.sha)] : [x.sha])
		return Promise.all(
			tips.map(async (tip) => {
				const reached = await commitsUpTo(data.root, c.baseSha, tip)
				if (!reached) return -1
				return commits.findLastIndex((x) => real(x).every((sha) => reached.has(sha)))
			}),
		)
	}

	/** The AI runs on the review's commits, by commit SHA, oldest first. */
	commitRuns(reviewId: string): Record<string, Array<AiRun>> {
		const data = this.steppable(reviewId)
		const out: Record<string, Array<AiRun>> = {}
		for (const r of this.commitRunsOf(data.comparison.repoId, reviewId)) (out[r.commitOf!.sha] ??= []).push(structuredClone(r))
		return out
	}

	/** The AI runs on the commits of the review's pull request or branch, from any of its snapshots. */
	private commitRunsOf(repoId: string, reviewId: string): Array<AiRun> {
		const repo = this.store.read().repos[repoId]
		const review = repo?.reviews[reviewId]
		if (!review) return []
		const target = targetKey(targetOf(review))
		return Object.entries(repo.aiRuns ?? {}).flatMap(([key, runs]) =>
			key.startsWith('commit:') ? runs.filter((r) => r.commitOf?.target === target) : [],
		)
	}

	/** Whether one commit's diff does what its message says; see AiController.checkCommit. */
	async checkCommit(reviewId: string, sha: string, selection: ModelSelection, overBudget: boolean): Promise<CommitCheck> {
		if (!this.ai) throw new AppFail('ai-unavailable', 'AI review is not available.')
		const input = await this.commitCheckInput(reviewId, sha)
		const repoId = this.loaded(reviewId).comparison.repoId
		return this.ai.checkCommit(repoId, reviewId, input, selection, overBudget)
	}

	/** What checking these commits would cost; see AiController.estimateCommitChecks. */
	async estimateCommitChecks(reviewId: string, shas: Array<string>, selection: ModelSelection): Promise<CommitCheckEstimate> {
		if (!this.ai) throw new AppFail('ai-unavailable', 'AI review is not available.')
		const inputs = []
		for (const sha of shas) inputs.push(await this.commitCheckInput(reviewId, sha))
		return this.ai.estimateCommitChecks(inputs, selection)
	}

	/** How a file of an opened commit lines up with the review's head: the file there, and what changed in between. */
	async commitFileMap(reviewId: string, commitId: string, fileKey: string): Promise<CommitFileMap> {
		const data = this.steppable(reviewId)
		const view = this.commitViews.get(commitId)
		if (!view) throw new AppFail('not-found', 'Open that commit again.')
		const file = view.comparison.files.find((x) => x.key === fileKey)
		if (!file) throw new AppFail('not-found', 'That file is not part of this commit.')
		const none = (reason: string): CommitFileMap => ({ headFileKey: null, reason, shifts: [] })
		if (!file.newPath) return none('This commit deletes the file, so there are no lines of it left to comment on.')
		const key = `${commitId}>${data.comparison.headSha}`
		let mapper = this.commitMappers.get(key)
		if (!mapper) {
			mapper = new Mapper(data.root, view.comparison.headSha, data.comparison.headSha)
			this.commitMappers.set(key, mapper)
			while (this.commitMappers.size > 40) this.commitMappers.delete(this.commitMappers.keys().next().value!)
		}
		const m = await mapper.move(file.newPath)
		if (!m.path) return none(`A later commit deletes ${file.newPath}, so comments on it have nowhere to go.`)
		const at = data.comparison.files.find((x) => x.newPath === m.path)
		if (!at) return none(`${m.path} ends up unchanged in this review, so GitHub has no lines of it to comment on.`)
		const shifts = await mapper.shifts(m)
		if (!shifts) return none('This file is binary, so its lines can’t be followed to the latest commit.')
		return { headFileKey: at.key, reason: null, shifts }
	}

	private repo(repoId: string): RepoInfo {
		const r = this.repos.get(repoId)
		if (!r) throw new AppFail('not-found', 'That repository is not open.')
		return r
	}

	private loaded(comparisonId: string): ComparisonData {
		const data = this.comparisons.get(comparisonId) ?? this.commitViews.get(comparisonId)
		if (!data) throw new AppFail('not-found', 'That comparison is not loaded.')
		return data
	}

	private file(comparisonId: string, fileKey: string) {
		const data = this.loaded(comparisonId)
		const file = data.comparison.files.find((f) => f.key === fileKey)
		if (!file) throw new AppFail('not-found', 'That file is not part of this comparison.')
		return { data, file }
	}

	private session(repo: RepoInfo): RepoSession {
		const s = (this.store.read() as StoreData).repos[repo.id]
		return {
			repo,
			tabs: this.tabs(),
			activeReviewId: s?.activeReviewId ?? null,
			browser: s?.browser
				? { ...defaultBrowserState(), ...s.browser }
				: { ...defaultBrowserState(), section: repo.remotes.some((r) => r.github) ? 'prs' : 'local' },
			github: mapping(repo, s?.githubRepo ?? null),
			reviews: Object.values(s?.reviews ?? {})
				.map((r) => ({
					id: r.id,
					baseRef: r.baseRef,
					baseSha: r.baseSha,
					headSha: r.headSha,
					headRef: r.headRef,
					target: r.target ?? null,
					pr: r.pr ?? null,
					updatedAt: r.updatedAt,
					comments: r.comments.length,
					drafts: r.drafts.filter((d) => d.body.trim()).length,
					ai: snapshotAi(s?.aiRuns?.[r.id] ?? []),
				}))
				.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
		}
	}
}

/**
 * The "owner:branch" a branch is published as on GitHub: its upstream's remote owner and branch name, a remote
 * branch's own remote, or (for a local branch without an upstream) the same name on origin.
 */
export function pushHead(repo: RepoInfo, headRef: string): string | null {
	const b = headRef === 'HEAD' ? repo.branches.find((x) => x.current) : repo.branches.find((x) => x.ref === headRef)
	if (!b) return null
	let remote = b.remote
	let name = b.short
	if (b.kind === 'local') {
		const names = repo.remotes.map((r) => r.name).sort((x, y) => y.length - x.length)
		const rest = b.upstream?.startsWith('refs/remotes/') ? b.upstream.slice('refs/remotes/'.length) : null
		const r = rest ? names.find((n) => rest.startsWith(`${n}/`)) : undefined
		if (r && rest) {
			remote = r
			name = rest.slice(r.length + 1)
		} else remote = repo.remotes.some((x) => x.name === 'origin') ? 'origin' : (repo.remotes.find((x) => x.github)?.name ?? null)
	}
	const owner = repo.remotes.find((x) => x.name === remote)?.github?.split('/')[0]
	return owner && name ? `${owner}:${name}` : null
}

/** Reviews saved before milestone 3 compared HEAD with their base branch. */
function targetOf(r: Pick<Review, 'target' | 'baseRef'>): ReviewTarget {
	return r.target ?? { kind: 'branch', headRef: 'HEAD', baseRef: r.baseRef }
}

function snapshotOf(r: Review): Omit<Comparison, 'id' | 'files'> {
	return {
		repoId: r.repoId,
		baseRef: r.baseRef,
		baseTipSha: r.baseTipSha,
		baseSha: r.baseSha,
		headSha: r.headSha,
		headRef: r.headRef,
		target: r.target ?? null,
		pr: r.pr ?? null,
		...(r.stackedOn ? { stackedOn: r.stackedOn } : {}),
	}
}

/**
 * GitHub repositories reachable through this clone's remotes. Without an explicit choice, `upstream` wins over
 * `origin`: in a fork, pull requests live in the parent repository.
 */
export function mapping(repo: RepoInfo, chosen: string | null): GitHubMapping {
	const byRepo = new Map<string, { repo: string; remotes: Array<string> }>()
	for (const r of repo.remotes) {
		if (!r.github) continue
		const key = r.github.toLowerCase()
		const entry = byRepo.get(key) ?? { repo: r.github, remotes: [] }
		entry.remotes.push(r.name)
		byRepo.set(key, entry)
	}
	const candidates = [...byRepo.values()]
	const pick = (name: string) => candidates.find((c) => c.remotes.includes(name))?.repo
	const valid = chosen && candidates.find((c) => c.repo === chosen)?.repo
	return {
		candidates,
		selected: valid || pick('upstream') || pick('origin') || candidates[0]?.repo || null,
		chosen: !!valid,
	}
}

/** What later commits settled for good; untouched and unknown lines are followed again. */
function settledLines(lines: Record<string, AfterMergeResult> = {}): Record<string, AfterMergeResult> {
	return Object.fromEntries(Object.entries(lines).filter(([, r]) => r.state === 'changed' || r.state === 'reverted'))
}

/** Fetches from a configured remote for this GitHub repository (so the user's own Git credentials apply), else from its HTTPS URL. */
function fetchRemote(repo: RepoInfo, names: Array<string>): string {
	const want = names.filter(Boolean).map((n) => n.toLowerCase())
	return (
		repo.remotes.find((r) => r.github && want.includes(r.github.toLowerCase()))?.name ?? `https://github.com/${names.find(Boolean)}.git`
	)
}

function prHeadLabel(d: PrDetail): string {
	const branch = d.headRef ?? 'unknown'
	return d.crossRepo ? `${d.headOwner ?? 'deleted fork'}:${branch}` : branch
}

function historicalError(d: PrDetail, detail: string): AppFail {
	const kind = d.state === 'merged' ? 'merged' : d.state === 'closed' ? 'closed' : 'open'
	return new AppFail(
		'pr-unavailable',
		`The commits GitHub records for #${d.number} (base ${d.baseSha.slice(0, 7)}, head ${d.headSha.slice(0, 7)}) can no longer be fetched${kind === 'open' ? '' : ` now that it is ${kind}`}, so its original comparison cannot be reconstructed. ${detail} Open it on GitHub instead.`,
	)
}

/** What to say when a home for reviewer notes is full. */
function notesFull(key: string): string {
	const wide = wideScope(key)
	return wide
		? `There can be at most ${maxNotes(key)} reviewer notes for ${wide}`
		: `A repository can have at most ${maxNotes(key)} reviewer notes`
}

function mb(n: number): string {
	return `${Math.round(n / 1024 / 1024)} MB`
}

const MY_REVIEWS_TTL_MS = 120_000

/** Your status per PR number in one repository, from the requested and reviewed searches. */
export function myReviewsIn(prs: ReadonlyArray<WatchedPr>, repo: string): Record<number, MyReview> {
	const out: Record<number, MyReview> = {}
	for (const p of prs) {
		if (p.repo.toLowerCase() !== repo.toLowerCase()) continue
		if (p.requested !== false || p.stale) out[p.number] = 'needs-you'
		else if (p.reviewed) out[p.number] = p.verdict === 'approved' || p.verdict === 'changes-requested' ? p.verdict : 'commented'
	}
	return out
}

function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	)
}

/** Bytes in a folder and everything under it; links are counted, not followed. */
async function folderSize(dir: string): Promise<number> {
	let total = 0
	for (const e of await readdir(dir, { withFileTypes: true })) {
		const p = join(dir, e.name)
		total += e.isDirectory() ? await folderSize(p) : (await lstat(p)).size
	}
	return total
}
