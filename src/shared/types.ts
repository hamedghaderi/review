import type { HeadChecks } from './ci.ts'
import type { HomeInbox, WatchedPr } from './inbox.ts'
import type { PersonaId } from './personas.ts'
import type { SoundId, SoundPrefs } from './sounds.ts'
import type { ThemeSettings } from './theme.ts'
import type { KeymapOverrides } from './keymap.ts'
import type { CommitFileMap } from './commitStep.ts'
import type { NotesRange } from './releases.ts'
import type { MachineFile } from './machineFiles.ts'
import type { SinceReview } from './rangeDiff.ts'
import type { Backports } from './backports.ts'
export type Side = 'old' | 'new'

export type ErrorCode =
	| 'git-missing'
	| 'not-a-repo'
	| 'bare-repo'
	| 'dubious-ownership'
	| 'no-commits'
	| 'no-base-branches'
	| 'unrelated-histories'
	| 'missing-commits'
	| 'invalid-input'
	| 'not-found'
	| 'store-failed'
	| 'git-failed'
	| 'ai-unavailable'
	| 'ai-busy'
	| 'shallow-history'
	| 'fetch-failed'
	| 'pr-changed'
	| 'pr-unavailable'
	| 'github-auth'
	| 'github-forbidden'
	| 'github-not-found'
	| 'github-rate-limited'
	| 'github-failed'
	| 'offline'
	| 'cancelled'
	| 'gif-failed'
	| 'over-budget'

export interface AppError {
	code: ErrorCode
	message: string
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError }

export interface BranchRef {
	ref: string // full refname, e.g. refs/heads/main or refs/remotes/origin/main
	name: string // unambiguous display name: "main", "origin/main"
	kind: 'local' | 'remote'
	remote: string | null // remote name for remote-tracking branches
	short: string // name without the remote prefix, e.g. "feat/login"
	sha: string
	date: string // committer date of the tip, ISO 8601
	subject: string
	upstream: string | null // full ref of the configured upstream (local branches only)
	ahead: number | null // relative to `upstream`
	behind: number | null
	upstreamGone: boolean
	current: boolean // checked out in this working tree
}

export interface RemoteInfo {
	name: string
	github: string | null // "owner/name" when the remote URL points at github.com
}

export interface RepoInfo {
	id: string // canonical top-level path
	root: string
	name: string
	branch: string | null // null = detached HEAD
	headSha: string | null // null = no commits yet
	branches: Array<BranchRef>
	remotes: Array<RemoteInfo>
	defaultBase: string | null
	baseCandidates: Array<string> // likely base refs, best first
	shallow: boolean
	uncommitted: number
}

/** What a review compares. Both kinds feed the same comparison pipeline. */
// commits: `from..to`, or the merge base of the two to `to` (`from...to`). Stored as SHAs; when opening, anything git
// resolves to a commit.
export type ReviewTarget =
	| { kind: 'branch'; headRef: string; baseRef: string }
	| { kind: 'pr'; repo: string; number: number }
	| { kind: 'commits'; from: string; to: string; mergeBase: boolean }

/** "a1b2c3d..e4f5a6b" (or "..." for the merge base), as a commits review is labelled. */
export function commitsLabel(t: Extract<ReviewTarget, { kind: 'commits' }>): string {
	return `${t.from.slice(0, 7)}${t.mergeBase ? '...' : '..'}${t.to.slice(0, 7)}`
}

/** One key per thing a review follows: snapshots of the same key carry comments and context to each other. */
export function targetKey(t: ReviewTarget): string {
	if (t.kind === 'pr') return `pr:${t.repo.toLowerCase()}#${t.number}`
	if (t.kind === 'commits') return `commits:${t.from}${t.mergeBase ? '...' : '..'}${t.to}`
	return `branch:${t.headRef}|${t.baseRef}`
}

export type PrState = 'open' | 'draft' | 'merged' | 'closed'

/** The pull request a comparison was resolved from. `baseSha` is GitHub's base commit, not the merge base. */
export interface PrSnapshot {
	repo: string // canonical "owner/name" reported by GitHub
	number: number
	title: string
	url: string
	state: PrState
	baseRef: string
	headLabel: string // "owner:branch"
	baseSha: string
	headSha: string
	body?: string // the author's description, given to the AI reviewer as background (not evidence)
	author?: string | null // GitHub login of who opened it; absent on snapshots stored before it was recorded
	authorAssociation?: string | null // their role on the repository (OWNER, MEMBER, COLLABORATOR, NONE…); absent: unknown
	private?: boolean | null // whether the repository is private; absent or null: unknown, treated as public when it matters
}

export type SearchSlot = 'list' | 'palette'

export type PrFilter = 'inbox' | 'open' | 'review-requested' | 'mine' | 'drafts' | 'merged' | 'closed' | 'all'

/**
 * Where an open pull request stands for you (the "Inbox" filter):
 * new = your review is requested and you have not looked at it in the app; waiting = requested, looked at, not reviewed;
 * re-requested = requested again after you reviewed; updated = you reviewed and it has newer commits since;
 * reviewed = you reviewed the current commits and nobody asked again.
 */
export type InboxStatus = 'new' | 'waiting' | 're-requested' | 'updated' | 'reviewed'

export interface PrQuery {
	filter: PrFilter
	text: string
	cursor: string | null // opaque next-page token from the previous page
}

export interface PrSummary {
	number: number
	title: string
	author: string | null
	state: PrState
	headRef: string | null // null when the provider did not include branches (anonymous search)
	headOwner: string | null
	baseRef: string | null
	crossRepo: boolean | null
	updatedAt: string
	url: string
	reviewRequested: 'you' | 'others' | 'none' | null // null = unknown
	reviewers: Array<string>
	review: PrReviewState | null // null: not read (search without a token); the preview reads it
	inbox?: InboxStatus | null // set by the Inbox filter
	head?: string | null // head commit; absent when the provider did not include it (anonymous search)
}

/** One open pull request's branches, enough to connect stacks (a PR whose base is another PR's head). */
export interface PrGraphNode {
	number: number
	title: string
	url: string
	draft: boolean
	author: string | null
	headRef: string
	baseRef: string
	crossRepo: boolean // head is in a fork, so no PR in this repository can be based on it
	updatedAt: string
	collects: boolean // PRs have been merged into its head branch: the PRs on it merge into it, then it merges
}

/** Another open pull request into the same base changing some of the same files (issue #304). */
export interface OverlapPr {
	number: number
	title: string
	url: string
	draft: boolean
	author: string | null
	files: Array<string> // the shared files, lockfiles and generated ones left out
}

export interface PrGraph {
	nodes: Array<PrGraphNode> // every open pull request, up to `truncated`
	truncated: boolean // more open pull requests than were read
	fetchedAt: string
}

export type ReviewVerdict = 'approved' | 'changes-requested' | 'commented' | 'dismissed'

/** Each person's standing review: their latest approval or change request, else their latest comment review. */
export interface PrReviewer {
	login: string
	verdict: ReviewVerdict
	at: string | null
	stale: boolean // given on an older commit than the PR's head
	behind: boolean // their latest review of any kind, a comment included, is on an older commit than the head
}

export interface PrReviewState {
	// GitHub's decision under the repository's review rules. null: no rules apply, or not reported (read without a token).
	decision: 'approved' | 'changes-requested' | 'review-required' | null
	reviewers: Array<PrReviewer> // changes requested first, then approvals, comments, dismissed
}

export interface PrPage {
	items: Array<PrSummary>
	total: number
	next: string | null
	incomplete: boolean // provider reported a timed-out, partial search
	capped: boolean // more matches exist than the provider will return
	exact: boolean // a direct lookup (#123 or URL), not a search
	notice: string | null
	fetchedAt: string
	stale: boolean // served from cache because the request failed
	error: AppError | null // set together with `stale`
}

export interface PrDetail extends PrSummary {
	repo: string
	body: string
	authorAssociation?: string | null // the author's role on the repository, as GitHub reports it (OWNER, MEMBER, NONE…)
	repoPrivate?: boolean | null // whether the base repository is private; null: GitHub didn't say
	commits: number | null
	changedFiles: number | null
	additions: number | null
	deletions: number | null
	baseSha: string
	headSha: string
	headRepo: string | null // null when the fork was deleted
	createdAt: string
	mergedAt: string | null
	mergeCommit: string | null // what landed on the base branch (the merge, squash or last rebased commit); null until merged
	closedAt: string | null
}

/** Pull requests whose source is a branch. `head` is the "owner:branch" that was looked up on GitHub. */
export interface BranchPr {
	repo: string
	head: string | null // null when the branch can't be mapped to a GitHub remote
	prs: Array<PrDetail> // open and draft first, then most recently updated
}

export interface GitHubStatus {
	state: 'anonymous' | 'checking' | 'connected' | 'failed' | 'offline'
	login: string | null
	message: string | null
	credential: CredentialState // the token saved in this app
	source: 'app' | 'gh' | null // which credential API calls use; a saved token wins over the GitHub CLI
	scopes: Array<string> | null // OAuth scopes when GitHub reports them (classic tokens, gh); null for fine-grained tokens
	cli: { available: boolean; login: string | null; enabled: boolean } | null
	storage: CredentialStorageInfo
	rate: { remaining: number; limit: number; resetAt: string } | null
	tokenUrl: string // read-only token (browsing)
	writeTokenUrl: string // read and write (publishing reviews)
	notifications: NotificationPrefs
	notificationProblem: string | null // the last notification could not be shown (e.g. blocked in System Settings)
	autoReview: boolean // review new requests with AI and submit the result on GitHub as you; off by default
	autoReviewCommits: boolean // with autoReview: also review new commits on pull requests it reviewed, incrementally; off by default
	autoReviewSubmit: boolean // with autoReview: submit as you; false (the default) prepares the review for you to submit
}

/** Desktop notifications for review requests in repositories opened in the app. Their sounds are in SoundPrefs. */
export interface NotificationPrefs {
	enabled: boolean
}

/**
 * How you word review comments: a short note the question model wrote from your own comments, your edits to findings
 * and your review comments on GitHub (issue #135). It is about wording only, never what counts as a finding.
 */
export interface ReviewStyle {
	text: string // the note in use
	on: boolean
	builtAt: string
	edited: boolean // you changed the note by hand since it was built, so a rebuild asks before replacing it
	basis: StyleBasis // what it was built from
	auto: number | null // built on its own, after this many new examples; null when you built it
	proposed: { text: string; builtAt: string; basis: StyleBasis; auto: number | null } | null // a rebuild waiting for you, when you had edited the note
	autoFailed: { at: string; message: string } | null // the last update on its own that failed; the next waits for more examples
}

/** The longest a review style note can be. */
export const MAX_STYLE_CHARS = 2000
/** New examples that update the review style note on its own, after a review run. */
export const STYLE_REFRESH_EVERY = 10

/** How many examples of each kind a style note was built from. */
export interface StyleBasis {
	edits: number // findings you edited before posting
	comments: number // comments you wrote in the app
	github: number // your review comments on GitHub
	prs: number // the pull requests you picked that they came from; 0 when it read the ones you reviewed most recently
}

/** The most pull requests you can pick for your review style. */
export const MAX_STYLE_PRS = 10

/** A pull request you picked to learn your review style from. */
export interface StylePr {
	repo: string // "owner/name"
	number: number
	title: string
}

/** A pull request you reviewed, as listed to pick from. */
export interface ReviewedPr extends StylePr {
	url: string
	updatedAt: string | null
	comments: number // your review comments and review summaries on it
}

export interface AppUpdate {
	version: string
	current: string // the version running now
	url: string // the release page to download from
	canInstall: boolean // the release has this system's installer, so the app can download and open it
}

/** One published release of Review: its notes, as GitHub rendered them; sanitised again where they are shown. */
export interface ReleaseNote {
	version: string
	html: string
	url: string // its page on GitHub
	date: string | null
}

/** A pull request's description as GitHub has it now: the Markdown, and GitHub's own rendering of it. */
export interface PrDescription {
	body: string // Markdown, line endings normalised to \n
	html: string // rendered and sanitised by GitHub; the window sanitises it again before showing it
	canEdit: boolean // the viewer may change it (author or write access) and the app has a token
	editIssue: string | null // why it can't be edited, when it can't
	updatedAt: string | null
	url: string
	fetchedAt: string
}

/** Sent to the window when a review-request notification is clicked. */
export interface InboxOpen {
	repoId: string | null // null: no clone of the repository has been opened yet
	repo: string // "owner/name"
	number: number
}

/** A folder the app cloned itself; it can be deleted from the app. */
export interface AppClone {
	repoId: string
	repo: string // "owner/name"
	root: string
	at: string // when it was cloned
	bytes: number | null // size on disk; null while unknown
	missing: boolean // the folder is gone (deleted outside the app); deleting only forgets it
}

/** A `review-code://` link to a pull request, with the clone that maps to its repository (null when none does). */
export interface LinkOpen {
	repoId: string | null
	repo: string // "owner/name"
	number: number
}

/** What an automatic review of one pull request head did. */
/**
 * What an automatic review in Prepare mode left for you (issue #163): its findings are comments in the app, and this is
 * the verdict and summary it would have submitted. Nothing is on GitHub until you open the publish dialog and submit.
 */
export interface PreparedReview {
	event: ReviewEvent
	body: string
	head: string // the commit it reviewed: a newer head makes this out of date, and never an approval of it
	at: string
	runId: string
	reviewer: string // the model or team, as named in the summary
	comments: number // findings it added as comments, waiting to be published
}

export interface AutoReviewRecord {
	head: string // the head commit it was started for
	at: string
	reviewId: string | null // the snapshot it reviewed, when one was opened
	// prepared: for you to submit; quiet: a follow-up that found nothing new and would not change the verdict, posted nothing
	outcome: 'approved' | 'changes-requested' | 'commented' | 'prepared' | 'quiet' | 'skipped' | 'failed' | 'paused'
	message: string // what happened, in words, as the notification said
	url: string | null // the submitted review on GitHub
	// paused: a budget was reached before it started; it is started again once the budget allows. Not reviewed yet.
	waiting?: { repoId: string; pr: WatchedPr } | null
	commits?: boolean // it was for new commits after an automatic review, so later ones are followed up too
	rounds?: number // follow-up rounds reviewed since the request it started from (issue #166); a new request starts over
	followLimit?: number // the rounds allowed: 3, or 5 while a blocking finding stays open on a high-risk file
	stopped?: boolean // the limit was reached: new commits are no longer reviewed automatically
	history?: Array<AutoRound> // the request's review and its follow-ups, oldest first, at most 10
}

/** One automatic review of a pull request's head: what it did, how many comments it posted and what it cost. */
export interface AutoRound {
	head: string
	at: string
	outcome: AutoReviewRecord['outcome']
	posted: number
	usd: number | null
}

export interface GitHubMapping {
	candidates: Array<{ repo: string; remotes: Array<string> }>
	selected: string | null
	chosen: boolean // the user picked `selected` explicitly
}

export type BrowseSection = 'prs' | 'pinned' | 'local' | `remote:${string}`
export type BrowseSelection = { kind: 'pr'; number: number } | { kind: 'branch'; ref: string }

export interface BrowserState {
	view: 'browse' | 'review'
	section: BrowseSection
	prFilter: PrFilter
	prQuery: string
	branchQuery: string
	selected: BrowseSelection | null
	baseRef: string | null // last base chosen in the branch preview
	expanded: Array<string>
	pinned: Array<string>
	scroll: Record<string, number>
	prStacks: boolean // group pull request results into stacks
}

export interface BranchPreview {
	headSha: string
	baseTipSha: string
	mergeBase: string | null
	ahead: number | null // commits on head not on base
	behind: number | null
	error: AppError | null
}

export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied' | 'type-changed'

export interface ChangedFile {
	key: string // newPath ?? oldPath; unique within a comparison
	status: FileStatus
	oldPath: string | null
	newPath: string | null
	additions: number | null // null for binary
	deletions: number | null
	binary: boolean
	similarity: number | null
	submodule?: boolean // a submodule's commit moved: it points into another repository, so there is no content here
}

export interface Comparison {
	id: string // `${baseSha}..${headSha}`
	repoId: string
	baseRef: string
	baseTipSha: string
	baseSha: string // merge base of base tip and HEAD
	headSha: string
	headRef: string | null // display name of the head, e.g. "feat/login" or "octocat:fix"
	target: ReviewTarget | null // null for reviews recorded before milestone 3 (HEAD against baseRef)
	pr: PrSnapshot | null
	stackedOn?: StackedBase | null // compared with a merged lower PR's last commit instead of the merge base
	files: Array<ChangedFile>
}

/** A commit of a pull request or branch review, to step through one at a time. Merge commits are left out. */
export interface CommitEntry {
	sha: string
	parent: string // its first parent: the commit's own change is parent..sha
	subject: string
	author: string
	at: string // author date, ISO
	// A stand-in (issue #276): the commit `original` with its fixup! commits folded in, as `rebase --autosquash` would.
	folded?: { original: string; fixups: Array<{ sha: string; subject: string }> }
	// A fixup! commit left on its own: why it couldn't be folded into `target`.
	unfolded?: { target: string; why: string }
}

/** The commits of a review, oldest first; at most MAX_STEP_COMMITS of `total`. */
export interface CommitList {
	reviewId: string
	commits: Array<CommitEntry>
	total: number
	fixups: number // fixup! commits folded into the commit they name
	separate: boolean // fixups are shown on their own, as you asked, not folded
}

export const MAX_STEP_COMMITS = 300

/** One commit opened on its own: its changes as a comparison of parent..sha, and its full message. */
export interface CommitView {
	comparison: Comparison
	entry: CommitEntry
	body: string
}

/**
 * One thing the AI found when it read a commit's diff against its message. `missing`: the message says it but the
 * diff doesn't do it; `unmentioned`: the diff does it but the message doesn't say. `path` and `line` point into the
 * commit's own version of a file (null when it is about the commit as a whole).
 */
export interface CommitCheckNote {
	kind: 'missing' | 'unmentioned' | 'other'
	text: string
	path: string | null
	line: number | null
}

/** The AI's reading of one commit's diff against its message; kept on the review, by commit. */
export interface CommitCheck {
	sha: string
	verdict: 'matches' | 'partly' | 'differs'
	summary: string
	notes: Array<CommitCheckNote>
	omitted: Array<string> // files whose diff did not fit the request
	model: string
	at: string
}

/** What checking these commits would send and cost: a range, not a promise. */
export interface CommitCheckEstimate {
	requests: number
	inputTokens: { low: number; high: number }
	cost: { low: number; high: number; estimated: boolean } | null // null: the model has no price
	subscription: boolean // a CLI's plan: counted against its usage limits, no price
	over: Array<string> // budgets already reached, in words; empty when none is set
}

/** Where the AI runs on one commit of a review are kept: apart from the review's own runs. */
/**
 * Where the AI runs on one commit are kept: by the pull request or branch (`target`, a targetKey) and the commit, apart
 * from any snapshot's own runs. A commit's diff never changes, so its review holds for every later snapshot.
 */
export function commitRunKey(target: string, sha: string): string {
	return `commit:${sha}@${target}`
}

/** Settings › Editor: the editors found on this computer; `chosen` is null until you pick one that is installed. */
export interface EditorChoice {
	installed: Array<{ id: string; label: string }>
	chosen: string | null
}

/** Settings › Reviewing. Each is off until you turn it on, except autoConclusion. */
export interface ReviewingPrefs {
	stepCommits: boolean // a commit picker on pull request and branch reviews, to read one commit at a time
	offerWalk: boolean // with stepCommits: on opening a review with several commits, offer to walk through them
	autoConclusion: boolean // when an AI review run finishes on the review on screen, write the conclusion and show it; on by default
}

/**
 * A pull request that was stacked on another, which was then squash- or rebase-merged, so its base branch no longer
 * contains that PR's commits. It is compared with the merged PR's last commit (`baseSha` of the comparison), so you
 * see only its own changes; GitHub's diff still starts at `githubBaseSha`.
 */
export interface StackedBase {
	number: number // the merged pull request it was stacked on
	branch: string // that pull request's branch, this one's base before GitHub retargeted it
	headSha: string // the merged pull request's last head commit
	mergeCommit: string // what landed on the base branch
	githubBaseSha: string // the merge base GitHub's diff starts at, for placing comments
}

export interface DiffLine {
	kind: 'add' | 'del' | 'ctx'
	oldNo: number | null
	newNo: number | null
	text: string
	noNewline?: boolean
}

export interface Hunk {
	oldStart: number
	oldCount: number
	newStart: number
	newCount: number
	section: string
	lines: Array<DiffLine>
}

export type PatchResult =
	{ kind: 'text'; hunks: Array<Hunk>; bytes: number } | { kind: 'binary' } | { kind: 'too-large'; reason: string; canForce: boolean }

export type FileLinesResult = { kind: 'text'; lines: Array<string> } | { kind: 'binary' } | { kind: 'too-large'; reason: string }

/** A name in code, as go to definition and find uses read it: letters, digits, `_` and `$`, not starting with a digit. */
export const IDENT = /[A-Za-z_$][\w$]*/g

export type SymbolKind = 'definition' | 'uses'

export interface SymbolHit {
	path: string // at the looked-up commit
	line: number
	text: string // the matching line, trimmed
	fileKey: string | null // the changed file at this path, or null for a file the change doesn't touch
	inDiff: boolean // a line the change added (head) or removed (base)
}

/** Text matches for a name at the head commit, or the base commit for `side: 'old'`. */
export interface SymbolLookup {
	name: string // for `by: 'module'`, the dotted module name, with its leading dots when relative
	side: Side
	kind: SymbolKind
	by: 'name' | 'module' // matched by name, or the files of a module an import names (their hits are at line 1)
	hits: Array<SymbolHit>
	others?: Array<SymbolHit> // Python uses no import or class name links to the definition (issue #415), listed apart
	truncated: boolean // more matches than are listed
}

/**
 * What a changed file reaches outside itself, by text search at the head commit (issue #466). Counts are of files and
 * cover everything found; the lists stop at a limit.
 */
export interface FileReach {
	files: number // code files that use what it redefines, import it, or write what it writes
	tests: number // test files that do
	broken: number // of all those, files that use a name or import a path the change removes
	maybeBroken: boolean // a removed name is still used, but no import links those uses to this file
	groups: Record<ReachGroup, Array<SymbolHit>>
	writes: Array<string> // what the other writers write, e.g. "the orders table"
	truncated: boolean // the search stopped early, so there may be more
	cut: boolean // more places than are listed
	skipped: Array<string> // names used in too many places to list
}

export type ReachGroup = 'broken' | 'uses' | 'importers' | 'tests' | 'writers' | 'sameName'

/** A module a Python import names, up to the clicked part: `from ..a.b import c` is level 2, parts a, b (and c). */
export interface PyImportRef {
	level: number // leading dots: 0 is absolute, 1 the clicked file's package, 2 its parent…
	parts: Array<string>
	name: boolean // the last part was imported from the rest (`from a.b import c`): a module, or a name defined in a.b
}

export interface Anchor {
	repoId: string
	baseSha: string
	headSha: string
	fileKey: string
	oldPath: string | null
	newPath: string | null
	side: Side | null // null = file-level comment
	startLine: number | null // inclusive source line numbers on `side`
	endLine: number | null
	excerpt: string
}

export interface ReviewComment {
	id: string
	anchor: Anchor
	body: string
	createdAt: string
	updatedAt: string
	findingId: string | null // set when the comment was added from an AI finding
	carried?: CarriedFrom | null // copied from an earlier snapshot of the review; written by the main process only
	replyTo?: string | null // DiscussionThread.id: posted as a reply in that GitHub thread, not as a thread of its own (issue #373)
}

/** Where a comment came from when it was carried forward to a newer snapshot. */
export interface CarriedFrom {
	reviewId: string // the snapshot it was copied from (left unchanged)
	commentId: string
	originId: string // the comment it was first written as, before any carrying
	anchor: Anchor // where it was in that snapshot
	outdated: { reason: string; code: Array<string> } | null // its lines changed; `code` is the old text of those lines
	published: { url: string } | null // already on GitHub from an earlier snapshot, so it is not posted again
}

export interface CommentDraft {
	id: string
	anchor: Anchor
	body: string
	commentId: string | null // set when editing an existing comment
	findingId: string | null
	replyTo?: string | null // see ReviewComment.replyTo
	updatedAt: string
}

export interface Review {
	id: string // comparison id
	repoId: string
	baseRef: string
	baseTipSha: string
	baseSha: string
	headSha: string
	headRef: string | null
	target?: ReviewTarget | null
	pr?: PrSnapshot | null
	stackedOn?: StackedBase | null // see Comparison.stackedOn
	createdAt: string
	updatedAt: string
	comments: Array<ReviewComment>
	drafts: Array<CommentDraft>
	viewed: Array<string> // file keys
	findingDecisions: Record<string, FindingDecision> // keyed by finding id
	// The PR author's replies in other reviewers' threads, as judged for an automatic approval, by thread id (issue #195).
	authorReplies?: Record<string, AuthorReplyCheck> // written by the main process only
	// Threads of findings posted from this snapshot whose PR author asked a question in their first reply (issue #428), by
	// thread id: whether it asked what the comment means. Written by the main process only.
	authorAsks?: Record<string, AuthorAskCheck>
	// Thread replies you skipped (issue #356): thread id → its newest comment then. Offered again once someone adds one.
	skippedReplies?: Record<string, string> // written by the main process only
	mergeSeen?: MergeSeen // the merge score last shown (issue #328); main process only
	publication?: Publication // GitHub reviews this snapshot's comments were published to; written by the main process only
	carriedOrigins?: Array<string> // CarriedFrom.originId of every comment carried in, even if deleted since; main process only
	context?: ReviewContext // what you tell the AI reviewer; absent until you add some
	questions?: Array<CodeQuestion> // questions you asked the AI about selected code; written by the main process only
	explanation?: ChangeExplanation // what the AI says this change is for; written by the main process only
	conclusion?: ChangeConclusion // the AI's conclusion on the whole change, and your conversation about it; main process only
	prepared?: PreparedReview | null // an automatic review left for you to submit (Prepare mode); cleared when you submit
	commitChecks?: Record<string, CommitCheck> // by commit SHA: the AI's reading of its diff against its message; main process only
}

/**
 * Context you give the AI reviewer for one review: notes and text files. Sent with every request of later runs, and
 * carried into newer snapshots of the same pull request or branch.
 */
export interface ReviewContext {
	notes: string
	files: Array<ContextFile>
	images?: Array<ContextImage> // absent on context saved before images were supported
}

/**
 * What the change is for and where to start reading, from the AI, for when the description doesn't tell you. Read from
 * the description, issues, commits and the diff; `source` says whether the purpose was stated or worked out from code.
 */
export interface ChangeExplanation {
	purpose: string // what problem it solves and how, in a few sentences
	source: 'stated' | 'inferred' | 'unclear' // stated by the author, worked out from the code, or not clear from either
	changes: Array<{ what: string; files: Array<string> }> // what behaves differently, with the files that do it
	readingOrder: Array<{ path: string; why: string }> // where to start reading, in order
	questions: Array<string> // what only the author can answer
	omitted: Array<string> // files whose diff was too big to send
	model: string
	at: string
	textId?: string // its AiTextRecord, which Outcomes counts (issue #289); absent on explanations from before
	flagged?: AiTextFlag // you said it is wrong
	citations?: CitationCheckResult // its file:line references, checked after it was shown
}

/**
 * The AI's conclusion on the whole change once a review run has finished: what it does, whether the approach was a good
 * one, what the findings add up to and what to follow up. You can keep asking about it. Private to you; never posted.
 */
export interface ChangeConclusion {
	runId: string // the finished run whose findings it read
	messages: Array<CodeMessage> // the conclusion first (Markdown), then your questions and the answers
	omitted: Array<string> // files whose diff was too big to send with the conclusion; the AI could look them up
	findingIds?: Array<string> // the run's findings when it was written, so later ones (from a member not waited for) show as unread
	merge?: MergeVerdict | null // the AI's merge score, written with the conclusion (issue #328); absent on older ones
}

/** One deduction from the data merge score (see src/shared/mergeScore.ts). */
export interface MergeScorePart {
	key: string // the kind of deduction (see MERGE_KEYS); tuning weighs each kind
	base: number // what it costs under the starting guesses, 0 or more
	points: number // what it costs now, 0 or less
	label: string
	detail: Array<string> // e.g. the findings' titles or the failed checks' names
}

/** The AI's final merge score for one head, from the data score it was given and the code. */
export interface MergeVerdict {
	head: string
	data: number // the data score it was given
	ai: number // its final score
	why: string // its reasons, in Markdown
}

/** Whether the merge score's deductions are tuned yet (see tuneWeights in src/shared/mergeScore.ts). */
export type Tuning =
	| { state: 'waiting'; settled: number; needed: number } // too few to tune: the starting guesses stand
	| { state: 'no-signal'; settled: number; needed: number } // the deductions don't tell which needed a fix: the guesses stand
	| { state: 'tuned'; settled: number; needed: number; factors: Record<string, number> }

/** How the merge score did on settled merged pull requests (issue #328), for Outcomes. Shares are 0–1. */
export interface MergeScoreOutcomes {
	settled: number
	needed: number // needed a blocking or should-fix fix
	data: number | null // how often the data score ranked the one that needed a fix lower (see ranksRight)
	both: number // settled pull requests that had an AI score too
	dataOnBoth: number | null // the same, on those
	aiOnBoth: number | null
	tuning: Tuning // across every repository: per repository there are too few
}

/** The merge score as shown: the data now, and the AI's final score carried onto it when it judged this head. */
export interface MergeScoreView {
	data: number
	parts: Array<MergeScorePart>
	final: number | null // null: no conclusion has judged this head yet
	verdict: MergeVerdict | null
	tuned: boolean // the deductions were tuned against merged pull requests' outcomes
	factors: Record<string, number> // how much each kind counts against its starting guess once tuned; empty before
	record: TrackRecord | null // how merged pull requests that scored like this did; null: the score isn't known
}

/** The score shown for a head before it merged: the last one worked out (issue #328). */
export interface MergeSeen {
	head: string
	data: number
	final: number | null
	at: string
	parts?: Array<{ key: string; base: number }> // its deductions under the starting guesses, to tune them by; absent before tuning
}

/**
 * How serious the problem was that a later commit fixed in a merged pull request's lines, on the finding scale: "minor"
 * covers what the reviewer calls nit, suggestion and the like. "not-a-fix": a refactor, a new feature, or a fix for
 * something the pull request didn't bring in.
 */
export type FixLevel = 'blocking' | 'should_fix' | 'minor' | 'not-a-fix'

/** A commit that changed a merged pull request's lines within the window. */
export interface MergeFix {
	sha: string
	subject: string
	at: string
	reverted: boolean // it reverts the pull request: blocking, no model asked
	level: FixLevel | null // null: not judged yet (no model for questions, a budget, a failure); asked again next time
	why: string | null
}

/** What became of a merged pull request's own lines in the 30 days after it merged, against the score it had. */
export interface MergeOutcome {
	score: MergeSeen
	until: string // followed up to here
	done: boolean // the window has passed
	lines: Record<string, AfterMergeResult> // its added lines, by "path:start-end" on its head
	fixes: Array<MergeFix>
}

/** Merged pull requests that scored in the same band, and what they needed (issue #328). */
export interface TrackRecord {
	band: [number, number] // scores from–to
	scope: 'repo' | 'all' // this repository's, or every repository's while this one has too few
	followed: number // settled: the window passed and every change in it was judged
	blocking: number // the worst fix they needed
	shouldFix: number
	minorOnly: number
	range: [number, number] | null // likely share needing a blocking or should-fix fix, 0–1; null below MIN_TRACK_RECORD
}

/** An image you gave the reviewer. The bytes live in the app's image folder under `id` (their SHA-256), not in the store. */
export interface ContextImage {
	id: string
	name: string
	mediaType: ContextImageType
	bytes: number
	addedAt: string
}

export const CONTEXT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
export type ContextImageType = (typeof CONTEXT_IMAGE_TYPES)[number]

export interface ContextFile {
	id: string
	name: string
	text: string
	addedAt: string
}

/** How much context a review can hold. What a run sends is capped separately (see the AI background budget). */
export const CONTEXT_LIMITS = {
	notes: 10_000,
	files: 5,
	fileChars: 100_000,
	fileBytes: 400_000,
	sent: 20_000,
	images: 5,
	imageBytes: 5_000_000, // the smallest per-image limit among the providers (Anthropic)
	imageEdge: 1568, // longest side the app scales images down to; larger costs tokens without helping the model
} as const

/** One GitHub review (pending or submitted) that received comments from this snapshot. */
export interface PublishedReview {
	id: string // GraphQL node id
	url: string
	commit: string // commit the review is attached to
	state: 'pending' | 'submitted'
	event: ReviewEvent | null
	submittedAt: string | null
}

export interface PublishedComment {
	githubId: string // GraphQL node id of the review comment
	reviewId: string // PublishedReview.id
	url: string
	body: string // local comment body when last sent, to detect edits
	at: string
}

export interface Publication {
	repo: string
	number: number
	reviews: Array<PublishedReview>
	comments: Record<string, PublishedComment> // keyed by local comment id
}

export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'

/** Where a comment can go on GitHub. `outside-diff`: its lines are not in GitHub's diff, so only a file-level comment is possible. */
export type PublishPlacement =
	| { kind: 'line'; path: string; side: 'LEFT' | 'RIGHT'; line: number; startLine: number | null }
	| { kind: 'file'; path: string }
	| { kind: 'outside-diff'; path: string; reason: string }
	| { kind: 'reply'; path: string; threadId: string }

export interface PublishItem {
	commentId: string
	fileKey: string
	label: string // "src/a.ts:12–14"
	body: string
	status: 'new' | 'changed' | 'published'
	external?: Array<string> // MCP servers the finding it came from read (see Finding.external)
	placement: PublishPlacement
	url: string | null // on GitHub, when published
}

/** What merges a pull request without a person: GitHub's auto-merge, or a place in the merge queue. */
export type PrAutoMerge = 'auto-merge' | 'merge-queue'

export interface PublishPlan {
	// `autoMerge` null: neither is on, or GitHub could not be read (then `headSha` is null too).
	pr: {
		repo: string
		number: number
		url: string
		headSha: string | null
		state: PrState
		autoMerge: PrAutoMerge | null
		private: boolean | null // the repository's visibility as the snapshot recorded it; null: unknown
	}
	snapshotHead: string
	headMoved: boolean // the PR has newer commits than this snapshot
	// `other`: started outside this app. `comments`: how many it holds, all still visible only to you.
	pending: { kind: 'none' } | { kind: 'ours' | 'other'; url: string; commit: string; usable: boolean; comments: number }
	blocked: AppError | null // publishing new comments is impossible right now (no token, pending review on another commit…)
	items: Array<PublishItem>
	drafts: number // unsubmitted local drafts, never published
	removed: number // deleted here after publishing; left untouched on GitHub
	submitted: Array<PublishedReview>
}

/**
 * The pull request's existing review activity, read from GitHub and never written back. Comment bodies are
 * third-party text: shown as plain text, never used to change a finding.
 */
/**
 * What landed on a pull request's base branch since it branched off (issue #165): every commit since the branch point
 * is counted, and the ones that touch a file the pull request changes are listed. Git conflicts only on the same lines,
 * so these are the places where the PR can merge cleanly and still no longer fit.
 */
export interface BaseDrift {
	baseRef: string
	tip: string | null // the base branch's head now; null when it couldn't be read
	mergeBase: string // where the pull request branched off (the comparison's base)
	behind: number | null // commits on the base branch since then (first parent: a merged PR counts once)
	touching: number // how many of them touch a file this pull request changes
	commits: Array<{ sha: string; subject: string; author: string; at: string; files: Array<string> }> // the newest of those
	url: string | null // the repository on GitHub, for commit links
	error: string | null // why it couldn't be worked out (no token, history missing from the clone…)
}

export interface Discussion {
	status: 'complete' | 'partial' | 'unavailable' // `unavailable`: the read failed, so earlier comments may exist that are not shown
	reason: string | null
	fetchedAt: string
	prHead: string | null // the PR head when this was read
	threads: Array<DiscussionThread>
	reviews: Array<DiscussionReview>
	conversation: Array<DiscussionComment> // PR comments outside the diff
	omitted: { threads: number; comments: number; reviews: number; conversation: number }
	/** Your last submitted review on the PR, which "since your review" counts from; null without one or without a token. */
	mine?: MyLastReview | null // absent on discussions read before it was
	viewer?: string | null // your GitHub login, to tell which questions are for you; null without a token
}

export interface MyLastReview {
	viewer: string // your GitHub login
	state: string // passed through as GitHub reports it
	at: string // submittedAt
	commit: string | null // the PR head it was submitted on
	url: string | null
}

export interface DiscussionThread {
	id: string
	path: string // GitHub's path (the new path, also for the old side)
	subject: 'line' | 'file'
	side: Side | null
	resolved: boolean | null // null: unknown (read without a token, which GitHub requires for this)
	resolvedBy: string | null
	outdated: boolean // GitHub's flag: the code it pointed at changed since
	// Where it sits in this snapshot. `null`: not shown inline (reason in `unplaced`), listed with the file instead.
	placed: { fileKey: string; startLine: number | null; endLine: number | null } | null
	unplaced: string | null
	fileKey: string | null // the file in this snapshot, when there is one
	originalLine: number | null // where it pointed when written; display only, never used to place it
	diffHunk: string | null // the diff GitHub showed when it was written
	// Its lines differ between the commit of your last review and the PR head; null: unknown, or no review to compare with.
	changedSinceMine?: boolean | null
	comments: Array<DiscussionComment>
	commentsOmitted: number
	url: string | null
}

export interface DiscussionComment {
	id: string
	author: string | null // null: deleted account
	association: string | null // OWNER, MEMBER, CONTRIBUTOR, NONE…
	bot?: boolean // written by an app or bot account (an AI review bot, Dependabot…); absent: a person, or read before this was
	body: string // as written: what the AI reads, and what's shown when there's no `html`
	bodyTruncated: boolean
	html?: string // GitHub's rendering of the whole body, sanitised again when shown; '': renders as nothing; absent: none or too large
	createdAt: string | null
	url: string | null // only github.com links
	pending: boolean // in the viewer's own unsubmitted review
}

/**
 * The pull request this one takes over (#168): named with takeover words in the description ("replaces #12"), or
 * mentioned there and with some of its commits in this one. Read for the reviewers as background, like linked issues.
 */
export interface TakeoverOriginal {
	repo: string // "owner/name": always the pull request's own repository
	number: number
	url: string
	title: string
	state: string // open, draft, closed or merged
	body: string
	author: string | null
	association: string | null
	how: 'words' | 'commits' // what showed it is a takeover
	shared: number | null // this pull request's commits that are the original's (same commit or same patch); null: not compared
	baseSha: string
	headSha: string // what read_file version "original" reads, and what a dropped behaviour links to
	threads: Array<TakeoverThread> // review threads still open there: not resolved, not outdated
	threadsLeft: number // open threads not read (GitHub returned only part of the discussion)
	partial: string | null // why its discussion is missing or incomplete; the description was still read
}

export interface TakeoverThread {
	id: string // the GitHub thread id
	path: string
	line: number | null // on the original's own diff
	url: string | null
	resolved: boolean | null // null: unknown (read without a token)
	comments: Array<DiscussionComment>
}

/** The pull request a takeover replaces, for the PR info (issue #168). Never posted. */
export interface TakeoverInfo {
	number: number
	url: string
	title: string | null // null when it couldn't be read
	how: 'words' | 'commits'
	unreadable: string | null // why it couldn't be read
	uncredited: Array<string> | null // GitHub logins of the original's commit authors not credited here; null: not checked
}

export type Takeover =
	{ status: 'read'; original: TakeoverOriginal } | { status: 'unreadable'; repo: string; number: number; how: 'words'; reason: string }

export interface DiscussionReview {
	id: string
	author: string | null
	bot?: boolean // see DiscussionComment
	association?: string | null // OWNER, MEMBER, CONTRIBUTOR, NONE…; absent on discussions read before it was
	state: string // passed through as GitHub reports it
	body: string
	bodyTruncated: boolean
	html?: string // see DiscussionComment
	submittedAt: string | null
	url: string | null
}

export interface PublishOutcome {
	commentId: string
	status: 'published' | 'updated' | 'skipped' | 'failed'
	message: string | null
	url: string | null
}

/** Comments sent to GitHub in one request (issue #242). Small enough that a batch finishes well within a request's timeout. */
export const PUBLISH_BATCH = 10

// blocking / should_fix / pre_existing since prompt reviewer-2026-10-01, the other levels since reviewer-2026-10-02;
// high / medium / low on older runs.
export type Severity = FindingLevel | 'high' | 'medium' | 'low'

/**
 * Who a blocking finding's problem reaches. Blocking needs the change's own case or a path callers commonly use; a
 * rare path or another case is should fix at most, unless it is a security problem or loses, corrupts or leaks data.
 */
export const REACHES = ['pr-case', 'common-path', 'rare-path'] as const
export type Reach = (typeof REACHES)[number]
export interface FindingReach {
	path: Reach
	note: string // the case or caller it breaks, or the condition a rare path needs; the assumed purpose when none was stated
	losesData: boolean
}
/** What the double-check made of a blocking finding's reach; anything but "confirmed" lowers it to should fix. */
export const REACH_VERDICTS = ['confirmed', 'rare', 'unsure'] as const
export type ReachVerdict = (typeof REACH_VERDICTS)[number]

/** The levels a reviewer can give a finding, most severe first. Which ones a run uses is a setting. */
export const FINDING_LEVELS = ['blocking', 'should_fix', 'question', 'suggestion', 'nit', 'fyi', 'pre_existing'] as const
export type FindingLevel = (typeof FINDING_LEVELS)[number]

export interface FindingLevelSettings {
	enabled: Array<FindingLevel> // levels the reviewer may use; at least one
	autoAdd: Array<FindingLevel> // levels whose findings become draft comments when a run finishes
}

/** One message in a conversation about a finding. */
export interface FindingMessage {
	id: string
	role: 'you' | 'ai'
	text: string
	at: string
	// AI answers only: whether the finding still holds after the question, and the level it would now give.
	verdict?: 'holds' | 'wrong' | 'unsure' | null
	level?: FindingLevel | null
	model?: string | null
	error?: boolean // the question could not be answered; `text` says why
}

/** One message in a conversation about lines of code you selected. */
export interface CodeMessage {
	id: string
	role: 'you' | 'ai'
	text: string
	at: string
	model?: string | null // AI answers only
	error?: boolean // the question could not be answered; `text` says why
	textId?: string // answers about the conclusion: its AiTextRecord, which Outcomes counts (issue #289)
	flagged?: AiTextFlag // you said it is wrong
	citations?: CitationCheckResult // its file:line references, checked after it was shown
}

/** Questions you asked the AI about lines of code. Private to you; never posted. */
export interface CodeQuestion {
	id: string
	anchor: Anchor // the selected lines, or the whole file
	messages: Array<CodeMessage>
}

/** The only reasons the reviewer may comment (pr-narrative reviewer policy): four defects, two structural, one residue. */
export type FindingCategory =
	| 'bug'
	| 'invariant' // since reviewer-2026-11-30.1: a new path that leaves data in a state the code rules out (issue #334)
	| 'security'
	| 'error-handling'
	| 'performance'
	| 'resilience' // since reviewer-2026-11-23.1: callers a slow or failing dependency takes down with it (issue #277)
	| 'breaking-change'
	| 'file-split'
	| 'over-engineered'
	| 'explained-not-fixed' // since reviewer-2026-12-11.1: words added to cover a behaviour a change could fix (issue #424)
	| 'convention'
	| 'misleading-name'
	| 'test-value'
	| 'residue'
	| 'drift' // since reviewer-2026-11-12.1: the change no longer fits what landed on the base branch (issue #165)

/** How a changed test fails to protect what it claims to (rule "test-value"). */
export const TEST_PATTERNS = [
	'no-assertion',
	'self-computed-expectation',
	'mock-does-the-work',
	'test-only-seam',
	'duplicate',
	'misses-the-change',
	'wrong-reason-negative',
	'misleading-name',
	'implementation-coupled',
] as const
export type TestPattern = (typeof TEST_PATTERNS)[number]

/** Every rule the reviewer must report on, found or not. Residue has seven signatures. */
export const REVIEW_RULES = [
	'bug',
	'invariant',
	'security',
	'error-handling',
	'performance',
	'resilience',
	'breaking-change',
	'file-split',
	'over-engineered',
	'explained-not-fixed',
	'convention',
	'misleading-name',
	'test-value',
	'residue-1',
	'residue-2',
	'residue-3',
	'residue-4',
	'residue-5',
	'residue-6',
	'drift',
] as const
export type ReviewRule = (typeof REVIEW_RULES)[number]
/** Rules as stored in runs: runs before reviewer-2026-10-02.2 also checked residue signature 7 (now part of test-value). */
export type StoredRule = ReviewRule | 'residue-7'

/** One reviewer on a team: a model that checks only the rules it owns. */
export interface TeamMember {
	id: string
	role: string // e.g. "Security"
	connectionId: string
	modelId: string
	rules: Array<ReviewRule>
	persona?: PersonaId | null // a lens on its rules (personas.ts); absent on members saved before personas
	noWait?: boolean // "Don't wait for this reviewer": a run finishes without it, and its findings join when it is done
}

export interface ReviewTeam {
	id: string
	name: string
	members: Array<TeamMember>
	// Every member also checks "bug" on top of its own rules, and repeats are merged. Absent on teams saved before it: off.
	everyoneChecksBugs?: boolean
}

/**
 * The members as a run uses them: with everyoneChecksBugs, each member that does not own "bug" checks it too, so
 * correctness gets several models' reading instead of one. Every other rule keeps its single owner.
 */
export function runMembers(team: ReviewTeam): Array<TeamMember> {
	if (!team.everyoneChecksBugs) return team.members
	return team.members.map((m) => (m.rules.includes('bug') ? m : { ...m, rules: ['bug', ...m.rules] }))
}

/** A team as shown in settings, with why a member can't run right now. */
export interface ReviewTeamView extends ReviewTeam {
	issues: Array<{ memberId: string | null; message: string }>
}

/**
 * What a run uses: one model for all rules, or a team. `passes` runs one model as the four default roles, each a
 * separate pass over only the files its rules apply to. `persona` reviews with that lens (every pass, with passes).
 * `bugsOnly` checks only BUGS_ONLY_RULES (with passes, only the passes that own them).
 */
export type ReviewerChoice =
	| { kind: 'model'; selection: ModelSelection; passes?: boolean; bugsOnly?: boolean; persona?: PersonaId | null }
	| { kind: 'team'; teamId: string }

export const BUGS_ONLY_RULES: ReadonlyArray<ReviewRule> = ['bug', 'security']

/** The roles a new team starts with, and the passes of a focused-pass run. Each rule belongs to exactly one role. */
export const DEFAULT_TEAM_ROLES: ReadonlyArray<{ id: string; role: string; rules: ReadonlyArray<ReviewRule> }> = [
	{ id: 'defects', role: 'Defects', rules: ['bug', 'invariant', 'error-handling', 'performance', 'resilience'] },
	{ id: 'security', role: 'Security', rules: ['security'] },
	{
		id: 'callers',
		role: 'Callers & structure',
		rules: ['breaking-change', 'file-split', 'over-engineered', 'explained-not-fixed', 'convention', 'misleading-name', 'drift'],
	},
	{
		id: 'tests',
		role: 'Tests & leftover code',
		rules: ['test-value', 'residue-1', 'residue-2', 'residue-3', 'residue-4', 'residue-5', 'residue-6'],
	},
]

/** Provenance of one team member in a run. Never contains secrets. */
export interface RunMember {
	id: string
	role: string
	connectionId: string
	connectionLabel: string
	provider: string
	model: string
	rules: Array<ReviewRule>
	persona?: PersonaId | null // absent on runs before personas
	late?: boolean // the run did not wait for it: it may still be reviewing after the run finished
	status: 'running' | 'completed' | 'failed' | 'cancelled'
	requestsDone: number
	requestsFailed: number
	requestsTotal: number
	maxBatchChars?: number // characters per request, sized for this member's model; absent on older runs (all used the run's)
	usage: AiUsage | null
	cost?: AiCost | null // absent on runs before prices
	error: string | null
}

export interface NearMiss {
	fileKey: string | null
	line: number | null
	note: string
	excerptId?: string | null // the excerpt the line is in; absent on older runs
	check?: NearMissCheck // a second request that tried to prove the "not a problem" decision wrong
}

/**
 * The double-check of a near miss on a risky file: another reviewer (another model when the team has one) tries to
 * show the reviewer was wrong to let it go. "problem" comes with the finding it raised (or an existing one it matches).
 */
export interface NearMissCheck {
	verdict: 'safe' | 'problem' | 'unsure'
	reason: string
	checked: Array<string>
	model: string
	memberId: string | null
	findingId: string | null
	error?: boolean // the check itself failed; verdict is "unsure"
}

/** What the reviewer reported for one rule across the run, including cases it looked at and did not flag. */
export interface RuleEvaluation {
	rule: StoredRule
	requests: number // requests whose answer covered this rule
	checkedBy?: string | null // team member id, for team runs
	answered?: Array<number> // indexes of the requests whose answer covered this rule; absent on older runs
	nearMisses: Array<NearMiss>
	why: Array<string>
}

export type AiScope = { kind: 'file'; fileKey: string } | { kind: 'files'; fileKeys: Array<string> } | { kind: 'all' }

/** What the run dialog asks for: a scope, or only the files whose diff changed since the last finished run (see IncrementalOffer). */
export type AiStartScope = AiScope | { kind: 'changed' }

/** The run that reviewed a carried file or raised a carried finding, in an earlier snapshot of the same pull request or branch. */
export interface CarriedRun {
	runId: string
	reviewId: string
	headSha: string
}

/** A file whose diff didn't change, reviewed again because its added lines use names whose definitions changed in `changedIn`. */
export interface RecheckedFile {
	fileKey: string
	names: Array<string> // names its added lines use whose definition changed; empty when only `cited` brought it back
	changedIn: Array<string> // file keys
	cited?: Array<string> // file keys whose diff changed that a finding on it cites
}

/**
 * A run that reviews only the files whose diff changed since the newest finished run of the same pull request or
 * branch, carrying that run's results for the rest. `refused`: why every file has to be reviewed again instead.
 */
export type IncrementalOffer =
	| { from: CarriedRun; review: Array<string>; carry: Array<string>; recheck: Array<RecheckedFile>; refused: null }
	| { from: CarriedRun; refused: string }

/**
 * What a run would send, worked out when the run dialog opens from its requests packed as the run packs them. The
 * related code, CI results and conversation a run adds are not gathered, and lookups and double-checks can't be
 * predicted, so it is a range; `notes` says what it leaves out.
 */
export interface RunEstimate {
	requests: number
	files: number // files sent to at least one reviewer
	inputTokens: { low: number; high: number }
	outputTokens: { low: number; high: number }
	cost: { low: number; high: number; estimated: boolean; unpriced: boolean } | null // null: no model has a price
	notes: Array<string>
	over: Array<string> // caps already reached: starting asks first
	unbudgeted: Array<string> // with a budget set: the models of this run without a price, which budgets don't limit
}

export type AiRunStatus = 'running' | 'completed' | 'partial' | 'failed' | 'cancelled'

export interface LineRange {
	start: number
	end: number
}

export interface Finding {
	id: string
	runId: string
	excerptId: string
	anchor: Anchor
	severity: Severity
	title: string
	evidence: string
	repeatOf: string | null // an equivalent finding from an earlier run of the same review
	// Since prompt reviewer-2026-10-01:
	category?: FindingCategory
	signature?: number | null // residue signature 1–6 (7 on runs before reviewer-2026-10-02.2)
	testPattern?: TestPattern | null // rule "test-value": how the test fails to protect what it claims
	body?: string // result first, then explanation, evidence and one action
	reasoning?: string // one sentence: why it was flagged
	disproof?: string | null // blocking only: the smallest check that would prove it false
	reach?: FindingReach | null // blocking as raised (since reviewer-2026-11-12.2): who the problem reaches
	background?: string | null // context needed to follow it, when the hunk alone is not enough
	adjusted?: string | null // what the app changed, e.g. blocking lowered for lack of a disproof
	support?: Array<FindingSupport> // evidence the app found after the review (CI messages on these lines, tests); absent on older runs
	verification?: FindingVerification // a second request that tried to prove it wrong (see FindingVerification)
	debate?: FindingDebate // it raises a thread again where another reviewer agreed with the answer: how they settled it (issue #403)
	// It sat in a file an earlier thread is on without saying it repeats it; its reviewer was asked (issue #403). "linked": the
	// same problem with something new, now in raisedBefore; "nothing-new": the same problem, nothing new: yours to decide, said on its comment.
	repeat?: { threadId: string; outcome: 'linked' | 'nothing-new'; why: string }
	questionChecked?: boolean // a "question" the helper looked up before it could be posted (issue #408); one it answered is held back
	// Raised by the double-check of a near miss: the reviewer (memberId) that let it go under `rule`, and its note.
	fromNearMiss?: { rule: ReviewRule; note: string; memberId: string | null }
	bySkeptic?: boolean // raised by the model picked for second looks (the run's `checker`), not by a reviewer
	// A commit run's note whose lines a later commit changed: whether it is still a problem in the final code ('wrong':
	// fixed or gone there). Set when the commit-by-commit review finishes; absent for notes on lines that survive.
	atHead?: FindingVerification
	// A finding of a commit-by-commit review: the commit whose review noted it (its anchor is moved to the final code).
	fromCommit?: { sha: string; subject: string }
	reproducer?: FindingReproducer // a failing test you asked for; only the newest is kept
	mergedInto?: string | null // the same problem as this finding of the run, which stays open; this one is folded under it
	mergedReason?: string | null // the shared cause, in one sentence
	alsoAt?: Array<{ findingId: string; path: string; line: number | null; title: string }> // findings folded under this one
	heldBack?: string | null // why it is not listed as open (older runs: over a review limit); kept so decisions and comment links stay valid
	memberId?: string | null // the team member that raised it (team runs)
	late?: boolean // raised by a member the run did not wait for, after the run had finished
	external?: Array<string> // MCP servers the request that raised it called: it may quote what they returned
	thread?: Array<FindingMessage> // questions you asked about it, and the answers
	alsoBy?: Array<string> // other team members that reported the same problem
	raisedBefore?: RaisedBefore | null // since reviewer-2026-10-16.1: a GitHub thread on the PR already raised it
	replyTo?: string | null // raisedBefore's thread, when it is still on the finding's lines: the finding goes in it as a reply (issue #373)
	underNote?: UnderNote | null // since reviewer-2026-11-23.2: raised although a reviewer note of yours covers it
	suspicion?: string // the suspicion it settles, as the run's journey names it (issue #299)
	carried?: CarriedFinding | null // copied from an earlier snapshot's run because its file's diff did not change
	previous?: PreviousFinding | null // the same finding in the earlier snapshot the run compared with (see FindingHistory)
	unread?: Array<string> // file references in its text to lines the request that raised it never had, as written
	// Before prompt reviewer-2026-10-01:
	problem?: string
	consequence?: string
	suggestion?: string
}

export const RAISED_OUTCOMES = ['agreed', 'rejected', 'unanswered', 'unclear'] as const
export type RaisedOutcome = (typeof RAISED_OUTCOMES)[number]

/** The model's account of a GitHub thread that raised the same problem: what was decided there and why it raises it again. */
export interface RaisedBefore {
	threadId: string // DiscussionThread.id
	url: string | null // the thread on GitHub, as read during the run
	path: string
	outcome: RaisedOutcome
	whyAgain: string
	settled?: boolean // before issue #403: someone with write access other than the PR author answered or resolved it
	original?: number // the thread is on this pull request, which the reviewed one takes over (issue #168)
}

/**
 * A note you keep for the AI reviewer about one repository (issue #278), every repository of one GitHub owner or every
 * repository (issue #448), sent with the changed files it covers. The reviewer is told to follow it, never that it
 * settles a defect the code shows; nothing is hidden by the app.
 */
export interface ReviewerNote {
	id: string
	text: string
	rule: FindingCategory | null // the rule it is about; null: any rule
	paths: Array<string> // globs from the repository root (see shared/notePaths.ts); empty: the whole repository
	on: boolean
	addedAt: string
	editedAt: string | null
	from?: Array<DismissalRef> // the dismissals it was suggested from; absent on notes you wrote yourself
	after?: Array<DismissalRef> // dismissals of the same kind made after it was added (issue #278, for checking it)
	scope?: string // on a note a run was sent from a wider home: "every repository of acme" (issue #448); never stored
}

/** A finding you dismissed, as reviewer notes keep it: where, what, and your reason and note. */
export interface DismissalRef {
	key: string // the same finding across runs and snapshots of one pull request or branch: target, path and title
	repoId: string
	reviewId: string
	findingId: string
	target: string // "#12", or the branch, for showing
	prKey: string // the pull request or branch, for counting how many it spans (see targetKey)
	rule: FindingCategory
	reason: DismissReason
	path: string
	line: number | null
	title: string
	note: string | null
	decidedAt: string
}

/**
 * A reviewer note the app suggests from findings you dismissed the same way across pull requests (issue #278).
 * Pending: waiting for you. Later: you said Not now; it comes back once more dismissals join it (see notePatterns.ts).
 * Never: nothing more is suggested for this kind of finding, until you undo it.
 */
export interface NoteSuggestion {
	id: string
	rule: FindingCategory
	reason: DismissReason
	problem: string // what the findings were about, in a few words
	text: string // the drafted note
	paths: Array<string>
	from: Array<DismissalRef>
	state: 'pending' | 'later' | 'never'
	at: string // when it was first suggested
	laterAt: number | null // later: how many dismissals it had when you said Not now
	model: string // the model that grouped and drafted it
}

/** Your answer to a suggested note; accept takes your edits to the draft. */
export type NoteSuggestionAction =
	{ kind: 'accept'; text: string; paths: Array<string> } | { kind: 'later' } | { kind: 'never' } | { kind: 'undo' } // a Never: suggest this kind of finding again

/** Your edit to a reviewer note: a new one without `id`. */
export interface ReviewerNoteEdit {
	id: string | null
	text: string
	rule: FindingCategory | null
	paths: Array<string>
	on: boolean
}

export const MAX_REVIEWER_NOTE_CHARS = 600
export const MAX_REVIEWER_NOTES = 40 // per repository
export const MAX_WIDE_NOTES = 20 // for every repository, and per owner: these go to every run (issue #448)
export const MAX_NOTE_PATHS = 20
export const MAX_NOTE_PATH_CHARS = 300

/** The repository a check on a wider note (issue #448) found something in: its name, and its GitHub name for links. */
export interface NoteRefRepo {
	label: string
	github: string | null
}

/** A finding a check on a reviewer note points at (issue #278), with what happened after its pull request merged. */
export interface NoteFindingRef {
	repoId: string
	reviewId: string
	findingId: string
	target: string // "#12", or the branch
	title: string
	path: string
	line: number | null
	commit: { sha: string; subject: string; at: string } | null // reverted or changed after merge: the first commit that did
	repo?: NoteRefRepo // on a note for more than one repository
}

/** What runs raised of the kind a note covers (its rule and files) in one period, and what you decided. */
export interface NotePeriod {
	runs: number // runs that reviewed at least one file the note covers
	raised: number // problems of its rule in its files, each counted once
	accepted: number
	dismissed: number
}

/**
 * How a reviewer note is doing (issue #278): what was raised of its kind before and since it was added, and the
 * warnings that it may hide real problems. Review never changes a note because of them.
 */
export interface NoteCheck {
	key: string // the NotesRepo key
	repo: string // for showing
	note: ReviewerNote
	before: NotePeriod
	after: NotePeriod
	marked: number // raised since, that the reviewer said this note covers
	acceptedUnder: Array<NoteFindingRef> // accepted although the reviewer said this note covers them; warns at NOTE_ACCEPTED_WARN
	reverted: Array<NoteFindingRef> // dismissed findings of its kind whose lines were reverted after merge: warns
	changed: Array<NoteFindingRef> // dismissed findings of its kind whose lines changed after merge: not judged, shown only
	madeFalse: Array<NoteFalseRef> // runs that said their change makes the note, as it reads now, false (issue #359): warns
}

/** A run that said its change makes a reviewer note false, newest per pull request or branch. */
export interface NoteFalseRef {
	repoId: string
	reviewId: string
	target: string // "#12", or the branch
	why: string
	at: string // when the run started
	repo?: NoteRefRepo // on a note for more than one repository
}

export const NOTE_ACCEPTED_WARN = 2

/**
 * A home reviewer notes can be kept in: one per GitHub repository, else per local clone; and the wider ones
 * (issue #448), every repository and every repository of one owner.
 */
export interface NotesRepo {
	key: string // "owner/name" in lower case, "local:<repo id>" without a GitHub remote, "owner/*" or "*"
	label: string
	notes: number
}

/** The model's account of a finding it raised although a reviewer note covers it, as the note read then. */
export interface UnderNote {
	noteId: string
	text: string
	why: string // why the note does not settle it here
}

/** A message a CI tool attached to lines of the head commit (lint, type check, test failure), as GitHub reports it. */
export interface CiAnnotation {
	check: string // the check run that reported it
	path: string
	startLine: number
	endLine: number
	level: 'failure' | 'warning' | 'notice'
	title: string | null
	message: string
	atBase?: string | null // the same message on the same unchanged lines at this base commit: it was there before the change
}

/** A test that should fail on the head commit while the finding holds. Shown to copy; never written to disk or run. */
export interface FindingReproducer {
	path: string | null // null with `code`: the model said no test can show it, and `asserts` says why
	code: string | null
	asserts: string // what the test does and why it fails now, or why there is no test
	model: string
	at: string
	error?: boolean // the request failed; `asserts` holds the reason
}

/** The double-check of a finding (blocking ones after the run, any one on demand): a separate request asked to prove it wrong. */
/**
 * How a double-check's verdict changes when only the order of its answers or the framing of its question changes
 * (issue #196). "as-is" is the double-check as sent today; "repeat" sends it again, to tell plain noise from the rest.
 */
export type ConsistencyVariant = 'as-is' | 'repeat' | 'reversed' | 'reframed'
export type ConsistencyVerdict = 'holds' | 'wrong' | 'unsure' | 'failed'

export interface ConsistencyRow {
	findingId: string
	title: string
	place: string
	kind: 'blocking' | 'fixed' // a blocking finding's double-check, or a gone finding's "is it fixed?" check
	verdicts: Record<ConsistencyVariant, ConsistencyVerdict>
}

export interface ConsistencyReport {
	model: string
	at: string
	rows: Array<ConsistencyRow>
	// Each variant against "as-is": findings where both answered, how many differ, how many swapped wrong and holds.
	variants: Array<{ variant: Exclude<ConsistencyVariant, 'as-is'>; compared: number; changed: number; wrongHolds: number; failed: number }>
}

/**
 * What the pull request author's replies do about another reviewer's thread (issue #195). Only "addressed" settles it
 * for an automatic approval; `kind` null means it couldn't be told (no model for questions, a budget, a failed request).
 */
export type AuthorReplyKind = 'addressed' | 'deferred' | 'disagreed' | 'asked' | 'unrelated'

export interface AuthorReplyCheck {
	threadId: string
	newest: string // the thread's newest comment when it was judged; a newer comment asks again
	kind: AuthorReplyKind | null
	reason: string
	model: string | null
	at: string
}

/**
 * The PR author's first reply in the thread of a posted finding, a question, as judged by the model for questions
 * (issue #428): `asked` true when it asks what the comment means or which case breaks, not about scope or process.
 */
export interface AuthorAskCheck {
	threadId: string
	findingId: string
	reply: string // DiscussionComment.id of the author's first reply
	asked: boolean
	reason: string
	model: string
	at: string
}

/**
 * An open review thread an AI review bot started, checked against the code like a finding (the bot's comment is the
 * claim). Shown on the thread with the double-check's words ("not disproved", "likely wrong", "not settled"); never a
 * finding of the run.
 */
export interface BotThreadCheck {
	threadId: string
	bot: string | null // the bot's login
	verdict: 'holds' | 'wrong' | 'unsure'
	reason: string
	checked: Array<string>
	model: string
	memberId: string | null
	error?: boolean // the check failed; `reason` says why
	unread?: Array<string> // file references in its reason to lines it never read
}

export interface FindingVerification {
	verdict: 'holds' | 'wrong' | 'unsure'
	reason: string
	level: FindingLevel | null // the level the check would give it now
	reach?: { verdict: ReachVerdict; note: string } | null // blocking findings: whether the check could confirm the reach
	checked: Array<string> // what it read, e.g. "src/cart.ts:12-30"
	model: string
	memberId?: string | null // team runs: the member that checked it, another one than raised it when the team has one
	error?: boolean // the check itself failed; the verdict is 'unsure'
	onDemand?: boolean // you asked for it with Verify, rather than the run checking a blocking finding
	unread?: Array<string> // file references in its reason or checks to lines this request never had: a "holds" is not settled
	earlier?: Array<Omit<FindingVerification, 'earlier'>> // the checks it replaced, newest first
}

/**
 * Two reviewers of one run on opposite sides of a thread (issue #403): this finding says the point still stands, another
 * reviewer agreed with the answer there. They trade arguments, at most two rounds, until one concedes. "withdrawn": the
 * finding's reviewer conceded, so the agreement is the thread's answer; "kept": the other did, so the finding is;
 * "split": neither did (or a request failed), so neither is posted and you decide.
 */
export interface FindingDebate {
	threadId: string
	agreement: string // what the other reviewer would have said in the thread
	outcome: 'withdrawn' | 'kept' | 'split'
	turns: Array<DebateTurn>
}

export interface DebateTurn {
	side: 'finding' | 'agreement'
	memberId: string | null
	model: string
	stance: 'holds' | 'concedes'
	reason: string
	error?: boolean // the request failed; counts as holding
}

/** Evidence the app attached to a finding; never written by the model. 'flags': a tool flagged the same lines. */
export interface FindingSupport {
	source: 'ci' | 'tests'
	strength: 'flags' | 'context'
	text: string
}

export interface RejectedFinding {
	title: string
	excerptId: string
	reason: string
}

/**
 * Where a carried finding came from, and what was decided on it there. The decision and comment are read when this
 * review has none of its own for the finding, so nothing is written into the review when a run carries it.
 */
export interface CarriedFinding {
	from: CarriedRun
	decision: Omit<FindingDecision, 'history'> | null
	comment: string | null // CarriedFrom.originId of the comment made from it, which was carried in as a plain comment
}

/** The same finding in an earlier snapshot of the pull request or branch, and what was decided on it there. */
export interface PreviousFinding {
	from: CarriedRun // the run that raised it there
	findingId: string
	decision: Omit<FindingDecision, 'history'> | null
	comment: string | null // CarriedFrom.originId of the comment made from it, which was carried in as a plain comment
	seen: Array<CarriedRun> // every earlier snapshot it was raised in, oldest first
}

/**
 * How a run's findings compare with the newest finished run on an earlier snapshot of the same pull request or branch.
 * A finding of the run is new without `previous` and still present with it; `gone` holds the earlier run's findings
 * this run did not raise again. Dismissed ones are left out: the decision on them stands.
 */
export interface FindingHistory {
	from: CarriedRun
	baseMoved: boolean // the base commit is not the same (a rebase, or the base branch moved)
	rewritten: boolean // the earlier head is not an ancestor of this one (a force-push)
	gone: Array<GoneFinding>
}

/**
 * fixed: its lines changed or went away and the run, which checked its rule on the file, did not raise it again. It is
 * shown as "probably fixed": the model may have missed it. not-seen: not raised again, but nothing shows it was fixed.
 */
export interface GoneFinding {
	finding: Finding // as it was in the earlier snapshot
	state: 'fixed' | 'not-seen'
	why: string
	decision: Omit<FindingDecision, 'history'> | null
	comment: string | null // as on PreviousFinding
	at: Anchor | null // about where it would be in this snapshot; null when its file is gone from the change
	check?: FindingVerification | null // you asked whether it is still there: "wrong" means it was fixed
}

/**
 * A GitHub thread you started from a finding that a newer run found gone (issue #193), offered for resolving. Only
 * "confirmed" ones (the double-check says the problem is no longer there) are offered; the rest are listed as such.
 */
/**
 * What the AI would say next in an open GitHub thread (issue #356), or that it would say nothing. Written by the review
 * itself, beside its findings (issue #403): disagreeing is a finding, so a reply agrees or answers. Kept on the run.
 */
export interface SuggestedReply {
	threadId: string
	newest: string // the thread's newest comment when it was asked; a newer one makes this out of date
	stance: 'none' | 'settled' | 'open' // none: nothing worth saying; settled: the point is dealt with; open: it still stands
	reply: string // '' with stance none, or when it couldn't be asked
	closes?: Array<string> // DiscussionThread ids an agreement in the conversation settles: yours are resolved with it (issue #403)
	held?: boolean // it agreed on a point a finding of the run still raises: offered for you to edit, never posted for you (issue #403)
	model: string | null
	connectionId: string | null
	textId?: string // its record for Outcomes (issue #289), made once it is stored; only for a reply with something to say
	error?: string // before issue #403: the separate reply request failed
}

/** A suggested reply as the review offers it: the thread it goes in and what was said last. */
export interface ThreadReply extends SuggestedReply {
	url: string | null
	place: string // "src/a.ts:12"
	startedBy: string | null
	yours: boolean // you started the thread, so the reply may resolve it
	last: { author: string | null; bot: boolean; body: string } // the comment it answers
}

export interface FixedThread {
	runId: string
	findingId: string
	title: string
	place: string // "src/a.ts:12", where the finding was
	threadId: string
	url: string | null
	state: 'confirmed' | 'not-confirmed' | 'unchecked'
	reason: string | null // what the double-check said
	commit: string // the commit to name in the reply: the one that touched the file, else the new head
	newest: string // the thread's newest comment, for skipping it until someone adds one
	since: string // the head the finding was raised on, where What changed starts (issue #215)
}

/**
 * What changed at a gone finding since the run that raised it (issue #215): the hunks at its lines, and at the lines
 * the double-check read, between the earlier head and this run's. Read from Git so a "fixed" verdict can be checked by eye.
 */
export interface FixedPatch {
	from: string // the head the finding was raised on
	to: string // this run's head
	parts: Array<{ path: string; why: 'finding' | 'checked'; hunks: Array<Hunk>; cut: boolean }>
	more: number // hunks left out to keep it short
	note: string | null // why it is empty, may include other changes (a force-push), or could not be read
}

// The accepted comment is linked through `findingId` on the draft/comment itself. 'open' overrides a decision
// inherited from an equivalent finding of an earlier run (see Finding.repeatOf).
export interface FindingDecision {
	status: 'accepted' | 'dismissed' | 'open'
	decidedAt: string
	reason?: DismissReason | null // dismissed: why; told to later runs of the same pull request or branch
	note?: string | null // dismissed: the reviewer's own words, e.g. where it is handled
	comment?: TakenBackComment // dismissed after it was added: the comment it had, put back on Restore
	history?: Array<Omit<FindingDecision, 'history'>> // earlier decisions on this finding, oldest first
}

/** An added finding's comment as it was when the finding was dismissed: its latest text, and whether it was saved. */
export interface TakenBackComment {
	body: string
	saved: boolean // a saved comment, else a draft not saved yet
}

export const DISMISS_REASONS = ['wrong', 'not-worth-it', 'handled-elsewhere', 'intended'] as const
export type DismissReason = (typeof DISMISS_REASONS)[number]

/** A finding the reviewer dismissed, as later runs are told about it. */
/** The limitations of the newest finished run of the same pull request or branch, told to the next run. */
export interface EarlierLimitations {
	runId: string
	headSha: string
	items: Array<string>
}

/**
 * A changed file where earlier runs of the same pull request or branch kept finding new problems in code the base does
 * not have (issue #367): a sign the review is patching a mechanism the change added, round after round.
 */
export interface CirclingFile {
	path: string
	rounds: Array<{ headSha: string; titles: Array<string> }> // one per earlier snapshot, oldest first
}

export interface PastDecision {
	path: string
	line: number | null
	title: string
	category: FindingCategory | null
	reason: DismissReason | null
	note: string | null
	decidedAt: string
}

// carried: not sent; its diff is the same as when an earlier run reviewed it, and that run's findings are copied.
export type FileCoverageState = 'pending' | 'reviewed' | 'carried' | 'partial' | 'skipped' | 'failed' | 'cancelled' | 'not-reviewable'

export interface FileCoverage {
	fileKey: string
	state: FileCoverageState
	reason: string | null
	risk?: FileRisk | null // the app's estimate before the review; absent on older runs
	from?: CarriedRun | null // carried: the run that reviewed it
}

export type RiskLevel = 'high' | 'medium' | 'low'

export const RISK_ORDER: Record<RiskLevel, number> = { high: 0, medium: 1, low: 2 }

/** A change is as risky as its riskiest file; null when no file was rated. */
export function changeRisk(files: Array<{ risk?: FileRisk | null }>): RiskLevel | null {
	let level: RiskLevel | null = null
	for (const f of files) if (f.risk && (!level || RISK_ORDER[f.risk.level] < RISK_ORDER[level])) level = f.risk.level
	return level
}

/** How risky a changed file is, estimated from its path, the kind of change and earlier findings there before any model runs. */
export interface FileRisk {
	fileKey: string
	level: RiskLevel
	reasons: Array<string>
}

export interface SkippedRange {
	fileKey: string
	old: LineRange | null
	new: LineRange | null
	reason: string
}

export interface SuppliedExcerpt {
	excerptId: string
	batch: number // index among the requests of its reviewer (team runs: of the member in memberId)
	memberId?: string | null // team runs: the member whose request carried it; absent on older runs, which shared requests
	fileKey: string
	oldPath: string | null
	newPath: string | null
	old: LineRange | null
	new: LineRange | null
}

export interface AiRunCoverage {
	files: Array<FileCoverage>
	skippedRanges: Array<SkippedRange>
	supplied: Array<SuppliedExcerpt>
	batchesTotal: number
	batchesDone: number
	batchesFailed: number
	inputChars: number
	// Code outside the change sent as read-only reference (definitions and uses); absent on older runs.
	related?: { symbols: number; sent: number; chars: number; omitted: number; notes: Array<string> } | null
	facts?: Array<{
		kind:
			| 'background'
			| 'project'
			| 'dependencies'
			| 'coverage'
			| 'suppression'
			| 'loosened'
			| 'hidden'
			| 'machine'
			| 'ci'
			| 'structure'
			| 'decisions'
			| 'earlier'
			| 'circling'
			| 'drift'
			| 'takeover'
			| 'notes'
		text: string
	}> // what the app computed or read for the reviewer; absent on older runs
	lookups?: AiLookups | null // files the reviewer opened and searches it made; absent on older runs and when lookups are off
}

/** Something the pull request a takeover replaces did, at a place in that pull request's head, that the takeover no longer does. */
export interface DroppedBehaviour {
	path: string // in the original's head
	line: number
	what: string
	url: string // the line on GitHub, at the original's head
}

/** A place where a changed line starts reading or writing something outside its own arguments (issue #336). Never a finding. */
export interface OutsideReach {
	fileKey: string
	line: number // in the new version, an added line
	direction: 'reads' | 'writes'
	what: string // "the system clock", "the orders table"
}

export interface OutdatedDoc {
	path: string
	line: number | null
	why: string
}

/** One of your reviewer notes the change makes false (issue #359), with the note's text as it was sent. Never changes the note. */
export interface OutdatedNote {
	noteId: string
	text: string
	why: string
}

/** What the reviewer looked up in the repository during a run, summed over its requests. */
export interface AiLookups {
	requests: number // requests that were offered lookups
	calls: number
	chars: number // characters of lookup results sent back to the model
	refused: number // calls over a request's limit or with invalid arguments
	paths: Array<string> // files read and folders listed (first 40)
	searches: Array<string> // texts searched for (first 40)
	unavailable: string | null // why lookups were not offered, e.g. the endpoint does not support tools
	external?: Array<string> // MCP tools called, as "server: tool" (first 40)
	externalUnavailable?: Array<string> // MCP servers that could not be reached for this run, with the reason
}

export interface AiUsage {
	inputTokens: number // includes cached and cache-write tokens
	cachedInputTokens: number
	cacheWriteTokens?: number // input written to the provider's prompt cache, billed above the input price; absent on older runs
	outputTokens: number // includes reasoning tokens
	reasoningTokens: number
	totalTokens: number
}

/** US dollars per million tokens. A null cached or cache-write price is billed as plain input. */
export interface ModelPrice {
	input: number
	cachedInput: number | null
	cacheWrite: number | null
	output: number
}

// catalog: shipped with the app, may be out of date; provider: reported by the provider's model list (OpenRouter);
// override: entered by you; local: a local server, free; subscription: counts against a CLI's plan limits, not billed per token.
export type PriceSource = 'catalog' | 'provider' | 'override' | 'local' | 'subscription'

export interface PricedModel extends ModelPrice {
	source: PriceSource
	listedAs?: string // a gateway's model priced as this catalog model, which it routes to
}

/**
 * What requests cost, worked out from the price captured when they were sent. `estimated`: some price came from the
 * catalog. `unpriced`: some requests used a model without a price or reported no usage, so the real cost is higher.
 */
export interface AiCost {
	usd: number
	estimated: boolean
	unpriced: boolean
}

/**
 * What "Rewrite with AI" found about one file:line reference in your summary (issue #191). "unopened": the app could
 * not read it at the head commit (no such file, a name several files share, a line past the end), so nothing was checked.
 */
export interface CitationCheck {
	ref: string // as written in your text
	verdict: 'holds' | 'wrong' | 'unsure' | 'unopened'
	note: string
}

/** How to add Review's read-only MCP server to a coding agent (issue #200): Settings › Coding agents shows it. */
export interface AgentSetup {
	name: string // the server's name in the agent's config
	command: string // Review's own binary, run in Node mode
	args: Array<string> // the server script
	env: Record<string, string>
	ready: boolean // the script exists (in development: the app was built since this was added)
	// Running from an AppImage, which Linux mounts at a new temporary folder on every launch: the server runs from a copy
	// extracted once into `folder` (by `command`), and `command`/`args` above point there.
	extract: { appImage: string; folder: string; command: string } | null
}

export interface SummaryRewrite {
	text: string
	checks: Array<CitationCheck>
	dropped: Array<string> // references in your text that the rewrite left out
}

// review: a run or a retry; question: Ask AI about a finding; explain: a question about code you selected;
// verify and test: Verify and Write test on a finding; overview: Explain this change; conclusion: the conclusion on a
// change and questions about it; reply: a drafted reply in a GitHub thread; style: building your review style note;
// summary: a drafted review summary.
export type UsageKind =
	'review' | 'question' | 'explain' | 'verify' | 'test' | 'overview' | 'conclusion' | 'reply' | 'style' | 'summary' | 'commit' | 'notes' // grouping your dismissals and drafting reviewer notes (issue #278)

/**
 * What one model used for one run, retry or on-demand request, kept in the usage history apart from the review, so
 * deleting a review keeps it. Never contains review content.
 */
export interface UsageRecord {
	id: string
	at: string // the first request
	kind: UsageKind
	repoId: string | null
	repo: string | null // "owner/name", or the folder name
	connectionId: string
	connection: string
	provider: ProviderKind
	model: string
	requests: number
	unreported: number // requests the model answered without reporting usage, or that failed after it answered
	usage: AiUsage | null
	cost: AiCost
}

export interface UsageTotals {
	requests: number
	inputTokens: number
	outputTokens: number
	cost: AiCost
	unreported: number
}

export type UsagePeriod = 'day' | 'month'

/** Settings → AI review → Usage: the last 30 days by day, or the last 12 months by month, in local time. */
export interface UsageSummary {
	by: UsagePeriod
	periods: Array<{ key: string; totals: UsageTotals }> // every period in the window, newest first, empty ones included
	total: UsageTotals
	connections: Array<UsageGroup>
	models: Array<UsageGroup>
	repos: Array<UsageGroup>
	kinds: Array<UsageGroup>
	oldest: string | null // the oldest record kept
}

/**
 * Spending limits in US dollars, checked against the usage history (local days and months). `perRun` stops a run once
 * its own cost reaches it; the caps stop new runs: automatic reviews wait, and a run you start asks first. Null: none.
 */
export interface BudgetSettings {
	perRun: number | null
	daily: number | null
	monthly: number | null
	connections: Record<string, { daily: number | null; monthly: number | null }>
}

export interface SpendTotals {
	usd: number // what priced requests cost
	unpriced: boolean // some requests had no price or usage, so this is a lower bound
	inputTokens: number
	outputTokens: number
}

/** Settings → AI review → Usage → Budgets. */
export interface BudgetView {
	budgets: BudgetSettings
	today: SpendTotals & { connections: Record<string, SpendTotals> }
	month: SpendTotals & { connections: Record<string, SpendTotals> }
	over: Array<string> // caps reached now, in words
	paused: Array<{ label: string; at: string }> // automatic reviews waiting for a budget
}

export interface UsageGroup {
	key: string
	label: string
	detail: string | null // the connection, for models
	totals: UsageTotals
}

export type OutcomePeriod = '30d' | '12m' | 'all'
// defect: bug, security, error handling, breaking change, performance; design: the rest; uncategorised: runs before
// prompt reviewer-2026-10-01, whose findings have no rule.
export type OutcomeGroup = 'defect' | 'design' | 'uncategorised'

/** Which runs count. Null: all. `model` is an OutcomeRow key from `models`. */
export interface OutcomeFilter {
	period: OutcomePeriod
	repoId: string | null
	promptVersion: string | null
	group: OutcomeGroup | null
	model: string | null
}

/**
 * What became of the problems raised, each counted once however many runs, snapshots or team members raised it.
 * accepted + dismissed + undecided + auto = raised; fixed, checked, likelyWrong, reproduced, askedFirst, posted and authorAsked overlap with those.
 */
export interface OutcomeCounts {
	raised: number
	accepted: number // a comment or draft was made from it
	dismissed: Record<DismissReason | 'unspecified', number> // unspecified: dismissed before reasons were asked
	undecided: number
	auto: number // added as a comment by an automatic review, and never decided by you
	fixed: number // probably fixed: gone in a later snapshot after its lines changed
	checked: number // double-checked (after the run, or with Verify)
	likelyWrong: number // the newest double-check said likely wrong
	askedFirst: number // accepted or dismissed after you asked the AI about it (issue #425): it didn't explain itself
	posted: number // its comment reached GitHub, from your review or an automatic one
	authorAsked: number // posted, and the PR author's first reply asked what it means (issue #428)
	reproduced: number // a failing test was written for it
	followed: number // its pull request merged and its lines were followed past the merge (not "unknown")
	reverted: number // the pull request was reverted on those lines
	changedAfterMerge: number // a later commit changed its lines: a candidate fix, not proof of one
}

/** What happened to a finding's lines after its pull request merged (see src/main/afterMerge.ts). */
export interface AfterMergeResult {
	state: 'reverted' | 'changed' | 'untouched' | 'unknown'
	commit: { sha: string; subject: string; at: string } | null // the first commit that changed them; reverted and changed only
	reason: string | null // unknown: why the lines couldn't be followed
}

/**
 * A reviewed pull request as it merged, and what happened to its findings' lines since; kept per repository. Findings
 * that came back reverted, changed or unknown are settled; untouched ones are followed again until the window ends.
 */
export interface MergedPr {
	repo: string // "owner/name"
	title: string
	mergeCommit: string
	mergedAt: string
	baseRef: string
	until: string // the end of the window followed so far: the check's time, or the end of the window once it has passed
	done: boolean // the window has passed: nothing left to follow
	findings: Record<string, AfterMergeResult> // by finding id, on the snapshot that was followed
	// Its own lines against the merge score (issue #328); null: no score was seen for the head that merged; absent: not looked yet.
	outcome?: MergeOutcome | null
	// Its clean run against what others found (issue #446); null: it had no clean run; absent: not looked yet.
	clean?: CleanRunOutcome | null
}

/** Who showed that a clean run missed something: you, another person, a bot, a later AI run, or a revert of the merge. */
export type CleanMissBy = 'you' | 'person' | 'bot' | 'run' | 'revert'

/**
 * A merged pull request's clean run (a finished run that raised nothing at blocking or should-fix) against what others
 * found (issue #446). One per pull request: the newest clean run that was contradicted, else its last clean run.
 * Contradicted: a review thread started after the run on code the run had read, whose lines then changed; a later
 * run's blocking or should-fix finding on that code that you accepted; or a revert of the merge, when the clean run
 * was the pull request's last run.
 */
export interface CleanRunOutcome {
	reviewId: string // the snapshot the run was on
	runId: string
	last: boolean // it was the pull request's last run: only then does a revert count against it
	looked: boolean // someone besides the author reviewed or commented: without that, holding up says nothing
	miss: { by: CleanMissBy; what: string; url: string | null } | null // null: it held up
}

/** Clean runs of one setup on merged pull requests, for Outcomes (issue #446). heldUp + the misses = looked. */
export interface CleanRow {
	key: string
	label: string
	detail: string | null // "Team" for teams, the connection for a model
	prs: number // merged pull requests with a clean run of this setup
	looked: number // of those, the ones someone else reviewed (a contradicted one always counts)
	heldUp: number
	missed: Record<CleanMissBy, number>
}

/** A pull request whose clean run missed something, for the list under the clean-run table. */
export interface CleanMiss {
	repo: string
	number: number
	title: string // the pull request's
	setup: string // the model or team that ran
	by: CleanMissBy
	what: string // where the comment was, the finding's title, or the revert's subject
	url: string | null // the thread or the revert on GitHub; null for a later run's finding
}

/** A finding whose lines changed after its pull request merged, for the list under the Outcomes tables. */
export interface AfterMergeItem {
	repo: string
	number: number
	title: string // the finding's
	category: FindingCategory | null
	state: 'reverted' | 'changed'
	commit: { sha: string; subject: string; at: string }
	days: number // after the merge
}

/** What the AI writes besides findings (issue #289): Explain this change, the conclusion and its answers, drafted replies. */
export type AiTextFeature = 'explain' | 'conclusion' | 'conclusion-answer' | 'reply' | 'suggested-reply'
/** Replies: drafted when you ask, or suggested after a run (issue #356). Counted by how they were sent, never flagged. */
export const isReplyText = (f: AiTextFeature): boolean => f === 'reply' || f === 'suggested-reply'

/** A drafted reply as it was sent: unchanged, lightly edited (a fifth of its words or less changed) or rewritten. */
export type ReplyFate = 'as-drafted' | 'light' | 'rewrite'

/** One text the AI made, kept per repository for Outcomes. The text itself isn't kept. */
export interface AiTextRecord {
	id: string
	feature: AiTextFeature
	at: string
	connectionId: string
	connectionLabel: string
	model: string
	sent?: { fate: ReplyFate; share: number; at: string } // drafted and suggested replies only: how it went out; absent while not sent
	flagged?: AiTextFlag // explanations, conclusions and answers: you said it is wrong
	citations?: { checked: number; broken: number } // explanations, conclusions and answers: their file:line references
}

/**
 * The file:line references in an AI text, opened at the head commit (issue #289). Broken: no such file, or the file is
 * shorter than the lines cited. A reference several files could mean, or a file that can't be read, isn't counted.
 * Whether the code says what the text claims there is not checked.
 */
export interface CitationCheckResult {
	at: string
	checked: number
	broken: Array<{ ref: string; reason: string }>
}

/** "This is wrong" on an AI text, with what was wrong if you said. No thumbs-up: not flagging it proves nothing. */
export interface AiTextFlag {
	at: string
	note: string | null
}

/** Drafted replies not sent are made − asDrafted − light − rewrite: never sent, or emptied from the box. */
export interface AiTextCounts {
	made: number
	asDrafted: number
	light: number
	rewrite: number
	flagged: number // explanations, conclusions and answers you said are wrong
	cited: number // their file:line references that could be checked
	brokenRefs: number // of those, the ones that point at no file, or past its end
}

/** A review's explanation and conclusion after a flag or a citation check changed, to show in place. */
export interface ReviewAiTexts {
	explanation: ChangeExplanation | null
	conclusion: ChangeConclusion | null
}

export interface AiTextRow {
	feature: AiTextFeature
	key: string // the model, as OutcomeRow keys of `models`
	label: string
	detail: string | null
	counts: AiTextCounts
	notes: Array<string> // what you said was wrong, newest first, up to 5
}

export interface OutcomeRow {
	key: string
	label: string
	detail: string | null // the connection, for models; "Team" for teams
	counts: OutcomeCounts
	cost: AiCost | null // what its runs cost; null with a group filter, which can't split cost
}

/** Who checked, next to the model whose work it checked. Models from one maker tend to agree with each other. */
export type CheckedBy = 'same-model' | 'same-maker' | 'other-maker'

/**
 * The near-miss check (issue #435): how often challenging a reviewer's "this is fine" found a problem, by who checked.
 * `accepted` and `wrong` are your decisions on the findings the "problem" verdicts raised; failed checks are counted
 * apart from the three verdicts.
 */
export interface NearMissRow {
	by: CheckedBy
	safe: number
	unsure: number
	problem: number
	accepted: number
	wrong: number // you dismissed the finding as wrong
	failed: number
}

/**
 * The double-check's newest verdict against what you decided (issue #332), by the model that checked. Real: you accepted
 * it. Wrong: you dismissed it as wrong. Other dismissals, undecided findings and automatic reviews' comments say neither.
 */
export interface JudgeRow {
	model: string // the model that checked
	by: CheckedBy // next to the model that raised the finding
	cells: Record<FindingVerification['verdict'], { real: number; wrong: number }>
}

/** The Outcomes page: from every repository's reviews and runs on this computer. */
export interface OutcomeSummary {
	filter: OutcomeFilter
	total: OutcomeCounts
	cost: AiCost | null
	models: Array<OutcomeRow> // a problem counts once for every model that raised it
	setups: Array<OutcomeRow> // single-model runs by model, team runs by team
	rules: Array<OutcomeRow & { group: OutcomeGroup }>
	groups: Array<OutcomeRow & { group: OutcomeGroup }>
	levels: Array<OutcomeRow & { level: Severity }> // the level the problem was shown at, most severe first
	repos: Array<{ id: string; label: string }> // every repository with runs, for the filter
	promptVersions: Array<string> // newest first
	allModels: Array<{ key: string; label: string; detail: string | null }> // for the filter, whatever else is filtered
	minDecided: number // below this many accepted or dismissed, rows show counts only
	afterMerge: Array<AfterMergeItem> // newest first
	followedAt: string | null // when merged pull requests were last followed; null: never
	aiText: Array<AiTextRow> // by feature, then model; period, repository and model filters only
	notes: Array<NoteCheck> // your reviewer notes and how each is doing, whatever the period (issue #278)
	merge: MergeScoreOutcomes // how the merge score did on merged pull requests; repository filter only (issue #328)
	judge: Array<JudgeRow> // the double-check against your decisions, most counted first (issue #332)
	nearMiss: Array<NearMissRow> // the near-miss check, same model first; only the kinds that ran (issue #435)
	// Clean runs on merged pull requests and whether they held up (issue #446); period, repository, model and prompt filters.
	clean: { rows: Array<CleanRow>; misses: Array<CleanMiss> }
}

/** The milestones of a review run, in the order a run passes them (issue #299). */
export type RunStage =
	| 'sources' // the changed files were read
	| 'background' // linked issues and the conversation were read
	| 'packed' // the requests were packed, one set per reviewer
	| 'near-misses' // the riskiest near misses are being challenged
	| 'grouping' // findings are being grouped as duplicates
	| 'double-check' // blocking findings are being double-checked
	| 'bot-threads' // open bot threads are being checked against the code
	| 'replies' // before issue #403: deciding what to say in open threads, after the review
	| 'repeats' // findings in a file an earlier thread is on are asked whether they repeat it (issue #403)
	| 'questions' // the helper looks up "question" findings before they can be posted (issue #408)
	| 'debate' // reviewers who answered a thread differently are talking it out (issue #403)
	| 'finished' // the run finished (the members it waits for are done)
	| 'late-finished' // the members it did not wait for are done too

/**
 * Colour of a beat, by the state of the code it found: cleared = fine (green), confirmed = a problem (red), concern =
 * not disproved or not blocking (amber), unsettled = never decided (grey), pending = a blocking finding as raised,
 * neutral until its double-check says which (its verdict is its own beat).
 */
export type BeatTone = 'cleared' | 'confirmed' | 'concern' | 'unsettled' | 'pending'

export type RunBeatBody =
	| { kind: 'stage'; stage: RunStage; text: string }
	| { kind: 'read'; path: string; version: string; start: number | null; end: number | null }
	| { kind: 'search'; text: string }
	| { kind: 'list'; path: string }
	| { kind: 'tool'; name: string } // an MCP tool, as "server: tool"
	| { kind: 'request'; index: number; total: number; findings: number; error: string | null } // one review request answered or failed
	| {
			kind: 'finding'
			findingId: string
			title: string
			severity: Severity
			path: string
			line: number | null
			tone: BeatTone
			suspicionId?: string | null // the suspicion it settles, when the reviewer noted one
	  }
	| { kind: 'suspicion'; id: string; text: string; path: string | null; line: number | null } // what a reviewer said it suspects, before it looked
	| {
			kind: 'settled' // how the reviewer closed a suspicion that did not become a finding
			id: string
			outcome: 'cleared' | 'near-miss' | 'finding' | 'unsettled'
			tone: BeatTone
			reason: string
			path: string | null
			line: number | null
			findingId: string | null
	  }
	| {
			kind: 'verdict'
			of: 'finding' | 'near-miss' | 'bot-thread'
			title: string // what was checked
			tone: BeatTone
			reason: string
			findingId: string | null
			path: string | null
			line: number | null
	  }

/**
 * One step of a run's journey, shown in the Run tab as it happens and replayed later. Only what the app saw happen:
 * stages, the lookups it served, answers and verdicts. Never the model's own narration.
 */
export type RunBeat = RunBeatBody & {
	seq: number // 0, 1, 2… in the order the run recorded them
	at: number // ms since the epoch
	memberId: string | null // the team member it belongs to; null for the run itself or a single-model run
}

export interface AiRun {
	id: string
	reviewId: string
	repoId: string
	baseSha: string
	headSha: string
	provider: string // provider kind at the time of the run, e.g. 'openai'
	providerLabel: string
	model: string
	fixture: boolean
	// Provenance of the connection used; absent on runs recorded before milestone 2.1. Never contains secrets.
	connectionId?: string | null
	connectionLabel?: string | null
	protocol?: ProviderProtocol | null
	endpoint?: string | null
	limitsUsed?: {
		contextLines: number
		maxBatchChars: number
		maxRunChars: number
		relatedCode?: boolean
		lookups?: boolean
		verify?: boolean
		narrate?: boolean // reviewers noted what they suspected and closed each one (issue #299)
		groupDuplicates?: boolean
		contextWindow: number
		outputTokens: number
	} | null
	notices?: Array<string> // informational, e.g. limits reduced to fit the model, JSON-mode fallback
	// A review of one commit of a pull request or branch review (its anchors are in that commit's version). Its
	// `reviewId` is commitRunKey(target, sha), so it never mixes with a snapshot's own runs. `reviewId` here is the
	// snapshot it was started from; `target` is that snapshot's targetKey, which later snapshots share.
	commitOf?: { reviewId: string; target: string; sha: string }
	// A commit-by-commit review, once finished: how many commits had notes, and the notes later commits made wrong.
	byCommit?: { commits: number; notes: number; dropped: Array<{ sha: string; title: string; why: string }> } | null
	promptVersion: string
	scope: AiScope
	status: AiRunStatus
	startedAt: string
	finishedAt: string | null
	coverage: AiRunCoverage
	findings: Array<Finding>
	rejected: Array<RejectedFinding>
	limitations: Array<string>
	errors: Array<string>
	usage: AiUsage | null
	cost?: AiCost | null // absent on runs before prices
	evaluation?: Array<RuleEvaluation> // since reviewer-2026-10-01
	team?: { id: string; name: string; members: Array<RunMember> } | null // set when the run used a review team
	persona?: PersonaId | null // single-model runs: the lens the model reviewed with
	levels?: Array<FindingLevel> // levels the reviewer was allowed to use; absent on older runs (the first three)
	unexplained?: Array<{ fileKey: string; why: string }> // changed files the reviewer could not connect to the change's purpose
	outdatedDocs?: Array<OutdatedDoc> // project docs (.review/*.md) the change makes wrong without updating them
	outdatedNotes?: Array<OutdatedNote> // your reviewer notes the change makes false (issue #359)
	reaches?: Array<OutsideReach> // what changed lines newly read or write outside their arguments; since reviewer-2026-11-30.3
	takeover?: { repo: string; number: number; url: string; headSha: string } | null // the pull request this one takes over, when it was read
	dropped?: Array<DroppedBehaviour> // what that pull request did that this one no longer does (issue #168); never a finding
	ciUncovered?: Array<CiAnnotation> // CI failures and warnings on added lines that no finding is near
	earlier?: EarlierLimitations | null // what an earlier run could not settle, given to this run to settle first
	circling?: Array<CirclingFile> // files earlier runs kept finding new problems in (issue #367), told to this run
	verification?: { total: number; done: number; failed: number } | null // double-checks of blocking findings
	botChecks?: Array<BotThreadCheck> // open threads AI review bots started, checked against the code (with double-check on)
	replies?: Array<SuggestedReply> // what the AI would say in open threads after this run (issue #356); added by the app
	// The model picked for every second look (the Skeptic), when one was; absent: a member checked, or the reviewer itself.
	checker?: { model: string; connectionId: string; connectionLabel: string }
	// The helper model's part (issue #408): questions the reviewers asked it, answered or not, and the simple steps it took.
	// `log`: each question with its answer and how long it took, to judge the helper afterwards; absent on older runs.
	helper?: {
		model: string
		asked: number
		answered: number
		failed: number
		log?: Array<{ question: string; found: boolean; answer: string; ms: number; failed?: boolean }>
	}
	merged?: { groups: number; findings: number } | null // findings folded under another as the same problem
	retrying?: Array<ReviewRule> | null // the rules a running retry asks about; the run's other rules are not being checked
	queued?: boolean // waiting for a slot: other reviews hold all MAX_PARALLEL_RUNS
	auto?: boolean // started by automatic review: its findings are added and published by the main process, not the window
	carriedFrom?: CarriedRun | null // an incremental run: the earlier run whose results it carries for unchanged files
	rechecked?: Array<RecheckedFile> // an incremental run: unchanged files it reviewed again, and why
	history?: FindingHistory | null // compared with the newest finished run on an earlier snapshot, when there is one
	journey?: Array<RunBeat> // what happened while it ran, for the Run tab (issue #299); absent on older runs
}

export type ProviderKind = 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'custom' | 'claude-code' | 'codex' | 'fixture'
export type ProviderProtocol =
	'openai-responses' | 'openai-chat' | 'anthropic-messages' | 'gemini-generate' | 'claude-cli' | 'codex-cli' | 'fixture'
export type AuthMethod = 'api-key' | 'none'

export interface EndpointPreset {
	id: string
	label: string
	baseUrl: string
	protocol: ProviderProtocol
	auth: AuthMethod
	contextWindow: number | null // null = use the context window the endpoint reports per model
	note: string | null // shown when adding or viewing a connection made from this preset
	free: boolean // runs on your own computer: models cost nothing unless you set a price
}

/** Static, renderer-safe description of a provider. The settings UI is generated from these. */
export interface ProviderDescriptor {
	kind: ProviderKind
	label: string
	description: string
	authMethods: Array<AuthMethod> // only methods that are implemented
	multiple: boolean // several connections of this kind are allowed
	endpointEditable: boolean
	defaultBaseUrl: string | null
	// Runs the user's own signed-in CLI: the endpoint is the program to run, requests count against the CLI's subscription
	// instead of being billed per token. Each request starts a process.
	cli: boolean
	// The effort levels a CLI takes as a suffix on a model's name ("gpt-6-sol-high"); empty for the others.
	efforts: Array<string>
	protocols: Array<{ protocol: ProviderProtocol; label: string }> // more than one = user chooses
	presets: Array<EndpointPreset>
	keyPlaceholder: string
	keyHelpUrl: string | null
	testExplains: string // what "Test connection" verifies
	contextWindowEditable: boolean
	development: boolean
}

/**
 * Requests at once on one CLI login: its plan's limits are shared by every reviewer, pass and run that uses it. Six, so
 * a run's near-miss checks (often all for one member) run together and a helper question rarely waits behind the
 * reviewer that asked it; at two, those checks were half of a real run's wait.
 */
export const CLI_CONCURRENCY = 6
/** AI reviews running at once, each on its own review; more wait their turn, in the order they were started. */
export const MAX_PARALLEL_RUNS = 3

/**
 * Team members on the same CLI login, by connection, when more than one shares it: they share its plan's usage limits
 * and its requests at once.
 */
export function sharedLogins(
	settings: Pick<AiSettingsView, 'providers' | 'connections'>,
	members: ReadonlyArray<{ role: string; connectionId: string }>,
): Array<{ label: string; roles: Array<string> }> {
	const cli = new Set(settings.providers.filter((p) => p.cli).map((p) => p.kind))
	return settings.connections
		.filter((c) => cli.has(c.kind))
		.map((c) => ({ label: c.label, roles: members.filter((m) => m.connectionId === c.id).map((m) => m.role) }))
		.filter((g) => g.roles.length > 1)
}

export type ConnectionStatus = 'not-connected' | 'connected' | 'testing' | 'failed'
export type CredentialState = 'saved' | 'session' | 'none' | 'not-required' | 'unreadable'
export type ModelSource = 'discovered' | 'catalog' | 'manual'

export interface ModelProbe {
	ok: boolean
	at: string
	message: string
}

export interface ModelView {
	id: string
	label: string
	source: ModelSource
	contextWindow: number | null
	maxOutputTokens: number | null
	structuredOutput: 'yes' | 'no' | 'unknown'
	probe: ModelProbe | null
	price: PricedModel | null // null: unknown, so its cost is not shown
	// A CLI model at another effort ("gpt-6-sol-high"): the model it runs and the effort. Pickers list the base model and
	// offer its efforts beside it; absent for every other model.
	variantOf?: string | null
	effort?: string | null
}

export interface ConnectionView {
	id: string
	kind: ProviderKind
	label: string
	providerLabel: string
	protocol: ProviderProtocol
	baseUrl: string
	auth: AuthMethod
	preset: string | null
	contextWindow: number | null // user override (custom endpoints)
	defaultModel: string | null
	status: ConnectionStatus
	statusDetail: string | null
	credential: CredentialState
	lastTest: { ok: boolean; at: string; message: string } | null
	models: Array<ModelView>
	modelsFetchedAt: string | null
}

export interface CredentialStorageInfo {
	secure: boolean
	backend: string
	message: string | null
}

/** A GIF found on GIPHY: a preview to show (data URL, checked to be a GIF) and the link to insert. */
export interface GifResult {
	id: string
	title: string
	preview: string // data:image/gif;base64,…
	url: string // https://media.giphy.com/media/<id>/giphy-downsized.gif
}

/** Someone who can be @mentioned in a comment. */
export interface MentionUser {
	login: string
	name: string | null
}

export interface GifPage {
	results: Array<GifResult>
	next: number | null // offset of the next page, null at the end (or the per-search page limit)
}

export interface GifStatus {
	key: 'none' | 'saved' | 'session'
	storage: CredentialStorageInfo
	keyUrl: string
}

export interface ReviewLimits {
	contextLines: number
	maxBatchChars: number
	maxRunChars: number
	relatedCode: boolean // also send definitions and uses of the changed names, found with git grep
	lookups: boolean // let the reviewer read files and search the repository at the reviewed commits while it reviews
	verify: boolean // double-check each blocking finding with a request that tries to prove it wrong
	groupDuplicates: boolean // after the review, ask the model which findings are the same problem and fold them (default off)
	narrate: boolean // reviewers say what they suspect before they look into it, and close each one, for the Run drawer (issue #299)
}

export interface ModelSelection {
	connectionId: string
	modelId: string
}

export interface AiSettingsView {
	providers: Array<ProviderDescriptor>
	connections: Array<ConnectionView>
	selection: ModelSelection | null
	selectionIssue: string | null // why a remembered selection is no longer usable
	teams: Array<ReviewTeamView>
	reviewer: ReviewerChoice | null // what the next run uses (a model or a team)
	questionModel: ModelSelection | null // who answers questions about selected code: the chosen model, or one team member
	// A cheaper model that reads the repository for the reviewers and does the simple steps (issue #408); null: none, the
	// reviewers do it all themselves as before.
	helperModel: ModelSelection | null
	// The model that takes every second look (the Skeptic); null: automatic, another team member or the reviewer itself.
	checkerModel: ModelSelection | null
	storage: CredentialStorageInfo
	limits: ReviewLimits
	levels: FindingLevelSettings
	promptVersion: string
	catalogUpdated: string
}

export interface NewConnectionInput {
	kind: ProviderKind
	label?: string
	preset?: string | null
	baseUrl?: string
	protocol?: ProviderProtocol
	auth?: AuthMethod
	contextWindow?: number | null
}

export interface ConnectionPatch {
	label?: string
	baseUrl?: string
	protocol?: ProviderProtocol
	auth?: AuthMethod
	contextWindow?: number | null
	defaultModel?: string | null
}

export interface ReviewSummary {
	id: string
	baseRef: string
	baseSha: string
	headSha: string
	headRef: string | null
	target: ReviewTarget | null
	pr: PrSnapshot | null
	updatedAt: string
	comments: number
	drafts: number
	ai: SnapshotAi | null
}

/** A snapshot's newest AI review that is running or finished; failed and cancelled ones don't count. */
export interface SnapshotAi {
	status: 'running' | 'completed' | 'partial'
	at: string // when it started
	findings: number
	progress: string | null // while it runs: "Queued" or how far it is, "2/5"
}

/** A pull request's newest AI review, on whichever snapshot, for the lists of pull requests. */
export interface PrAiReview {
	pr: string // watchKey: "owner/name#number", lower case
	headSha: string // the commit it read
	ai: SnapshotAi
}

/** A repository tab: one per repository open in the app, in the order they were opened. */
export interface RepoTab {
	id: string
	name: string
	root: string
	requests: number | null // open review requests from the background check; null when it isn't running or the repository isn't on GitHub
}

export interface RepoSession {
	repo: RepoInfo
	tabs: Array<RepoTab>
	activeReviewId: string | null
	reviews: Array<ReviewSummary>
	browser: BrowserState
	github: GitHubMapping
}

/** `from`: the snapshot whose comments carry over (defaults to the latest snapshot of the same target, for a new snapshot). */
export type CompareTarget = { kind: 'target'; target: ReviewTarget; from?: string | null } | { kind: 'snapshot'; reviewId: string }

export interface LoadedComparison {
	comparison: Comparison
	review: Review
	aiRuns: Array<AiRun>
	notice: string | null // e.g. the pull request changed while it was loading
}

/** Whether the target of an open review has moved since its snapshot. Never fetches or changes anything. */
export interface TargetProbe {
	repo: RepoInfo | null
	changed: boolean
	summary: string | null // what moved, e.g. "New head 1a2b3c4"
	error: AppError | null
}

export const IPC = {
	openRepository: 'repo:open',
	restoreLast: 'repo:restore-last',
	refreshRepo: 'repo:refresh',
	loadComparison: 'compare:load',
	probeTarget: 'compare:probe-target',
	branchPreview: 'branch:preview',
	saveBrowserState: 'browse:save',
	githubStatus: 'gh:status',
	githubStatusChanged: 'gh:status-changed',
	githubSetToken: 'gh:token-set',
	githubDisconnect: 'gh:disconnect',
	githubVerify: 'gh:verify',
	githubUseCli: 'gh:use-cli',
	githubSetNotifications: 'gh:notifications',
	githubTestNotification: 'gh:notification-test',
	githubSetAutoReview: 'gh:auto-review',
	githubSetAutoReviewCommits: 'gh:auto-review-commits',
	githubSetAutoReviewSubmit: 'gh:auto-review-submit',
	markPrSeen: 'gh:seen',
	openKnownRepo: 'repo:open-known',
	closeRepoTab: 'repo:close-tab',
	addContextImage: 'context:image-add',
	contextImage: 'context:image',
	repoTabs: 'repo:tabs',
	inboxOpen: 'inbox:open',
	playSound: 'sound:play',
	takeLink: 'link:take',
	linkOpen: 'link:open',
	inboxChanged: 'inbox:changed',
	homeInbox: 'inbox:home',
	refreshHome: 'inbox:home-refresh',
	prAiReviews: 'ai:pr-reviews',
	setRepoMuted: 'inbox:mute',
	markCommitsSeen: 'inbox:commits-seen',
	openGitHubClone: 'repo:open-github-clone',
	chooseCloneFolder: 'repo:choose-clone-folder',
	appClones: 'repo:app-clones',
	deleteAppClone: 'repo:delete-app-clone',
	revealAppClone: 'repo:reveal-app-clone',
	editors: 'editor:list',
	mergeScore: 'ai:merge-score',
	setEditor: 'editor:set',
	openInEditor: 'editor:open-pr',
	reviewChanged: 'review:changed',
	githubSetRepo: 'gh:repo-set',
	searchPrs: 'gh:search',
	prDetail: 'gh:detail',
	prGraph: 'gh:graph',
	myReviews: 'gh:my-reviews',
	cancelOpen: 'compare:cancel',
	branchPr: 'gh:branch-pr',
	publishPlan: 'publish:plan',
	publishComments: 'publish:comments',
	submitReview: 'publish:submit',
	prDiscussion: 'gh:discussion',
	baseDrift: 'gh:base-drift',
	takeoverInfo: 'gh:takeover-info',
	machineFiles: 'gh:machine-files',
	overlappingPrs: 'gh:overlapping-prs',
	sinceReview: 'gh:since-review',
	backports: 'gh:backports',
	autoReviewRecord: 'gh:auto-review-record',
	prDescription: 'gh:description',
	headChecks: 'gh:head-checks',
	prDescriptionPreview: 'gh:description-preview',
	prDescriptionUpdate: 'gh:description-update',
	replyToThread: 'gh:thread-reply',
	fixedThreads: 'gh:fixed-threads',
	threadReplies: 'gh:thread-replies',
	skipThreadReply: 'gh:skip-thread-reply',
	fixedPatch: 'ai:fixed-patch',
	mentionable: 'gh:mentionable',
	loadPatch: 'diff:patch',
	loadFileLines: 'diff:file-lines',
	loadFileAt: 'diff:file-at',
	filesAtHead: 'diff:files-at-head',
	lookupSymbol: 'diff:lookup-symbol',
	lookupImport: 'diff:lookup-import',
	loadReach: 'diff:reach',
	saveReview: 'review:save',
	aiSettings: 'ai:settings',
	aiSettingsChanged: 'ai:settings-changed',
	aiCreateConnection: 'ai:connection-create',
	aiUpdateConnection: 'ai:connection-update',
	aiRemoveConnection: 'ai:connection-remove',
	aiSetCredential: 'ai:credential-set',
	aiTestConnection: 'ai:connection-test',
	aiRefreshModels: 'ai:models-refresh',
	aiAddModel: 'ai:model-add',
	aiRemoveModel: 'ai:model-remove',
	aiProbeModel: 'ai:model-probe',
	aiSetModelPrice: 'ai:model-price',
	aiUsage: 'ai:usage',
	aiSelectModel: 'ai:model-select',
	aiSelectAskModel: 'ai:ask-model-select',
	aiSelectHelperModel: 'ai:helper-model-select',
	aiSelectCheckerModel: 'ai:checker-model-select',
	aiSetLimits: 'ai:limits-set',
	aiSetLevels: 'ai:levels-set',
	aiAsk: 'ai:ask',
	aiVerify: 'ai:verify',
	aiCheckFixed: 'ai:check-fixed',
	aiWriteTest: 'ai:write-test',
	aiAskCode: 'ai:ask-code',
	aiExplainChange: 'ai:explain-change',
	aiConclude: 'ai:conclude',
	aiDraftReply: 'ai:draft-reply',
	aiReplySent: 'ai:reply-sent',
	aiFlagText: 'ai:flag-text',
	aiCheckCitations: 'ai:check-citations',
	aiDraftSummary: 'ai:draft-summary',
	aiRewriteSummary: 'ai:rewrite-summary',
	agentSetup: 'agent:setup',
	aiConsistencyPlan: 'ai:consistency-plan',
	aiCheckConsistency: 'ai:check-consistency',
	reviewStyle: 'ai:review-style',
	stylePrs: 'ai:style-prs',
	setStylePrs: 'ai:set-style-prs',
	reviewedPrs: 'github:reviewed-prs',
	buildReviewStyle: 'ai:build-review-style',
	setReviewStyle: 'ai:set-review-style',
	settleReviewStyle: 'ai:settle-review-style',
	notesRepos: 'ai:notes-repos',
	reviewerNotes: 'ai:reviewer-notes',
	saveReviewerNote: 'ai:save-reviewer-note',
	deleteReviewerNote: 'ai:delete-reviewer-note',
	moveReviewerNote: 'ai:move-reviewer-note',
	noteSuggestions: 'ai:note-suggestions',
	settleNoteSuggestion: 'ai:settle-note-suggestion',
	noteSuggestionsChanged: 'ai:note-suggestions-changed',
	noteChecks: 'ai:note-checks',
	aiDeleteCodeQuestion: 'ai:delete-code-question',
	gifStatus: 'gif:status',
	gifSetKey: 'gif:key-set',
	gifRemoveKey: 'gif:key-remove',
	gifSearch: 'gif:search',
	aiSaveTeam: 'ai:team-save',
	aiRemoveTeam: 'ai:team-remove',
	aiSelectTeam: 'ai:team-select',
	aiStart: 'ai:start',
	aiBudget: 'ai:budget',
	aiOutcomes: 'ai:outcomes',
	aiFollowMerged: 'ai:follow-merged',
	aiSetBudgets: 'ai:budget-set',
	aiIncremental: 'ai:incremental',
	aiEstimate: 'ai:estimate',
	aiCancel: 'ai:cancel',
	aiRetryRules: 'ai:retry-rules',
	aiClearFindings: 'ai:clear-findings',
	aiRunUpdate: 'ai:run-update',
	aiRunBeat: 'ai:run-beat',
	mcpSettings: 'mcp:settings',
	mcpSettingsChanged: 'mcp:settings-changed',
	mcpSave: 'mcp:save',
	mcpRemove: 'mcp:remove',
	mcpTest: 'mcp:test',
	mcpSetTools: 'mcp:set-tools',
	mcpClaudeCandidates: 'mcp:claude-candidates',
	mcpImportClaude: 'mcp:import-claude',
	updateStatus: 'update:status',
	updateAvailable: 'update:available',
	skipUpdate: 'update:skip',
	systemInfo: 'app:system-info',
	feedbackOpen: 'feedback:open',
	whatsNewOpen: 'whats-new:open',
	mergeOpen: 'merge:open',
	cellsOpen: 'cells:open',
	whatsNewStatus: 'whats-new:status',
	whatsNewSeen: 'whats-new:seen',
	releaseNotes: 'whats-new:notes',
	sidebarToggle: 'sidebar:toggle',
	theme: 'app:theme',
	setTheme: 'app:set-theme',
	themeChanged: 'app:theme-changed',
	sounds: 'app:sounds',
	setSounds: 'app:set-sounds',
	keymap: 'app:keymap',
	setKeymap: 'app:set-keymap',
	keymapChanged: 'app:keymap-changed',
	keymapRecording: 'app:keymap-recording',
	focusFullScreen: 'app:focus-full-screen',
	focusFullScreenLeft: 'app:focus-full-screen-left',
	reviewing: 'app:reviewing',
	setReviewing: 'app:set-reviewing',
	reviewingChanged: 'app:reviewing-changed',
	commitList: 'diff:commit-list',
	separateFixups: 'diff:separate-fixups',
	openCommit: 'diff:open-commit',
	commitFileMap: 'diff:commit-file-map',
	checkCommit: 'ai:check-commit',
	startCommitReview: 'ai:start-commit-review',
	commitRuns: 'ai:commit-runs',
	finishCommitReview: 'ai:finish-commit-review',
	reviewedUpTo: 'diff:reviewed-up-to',
	estimateCommitChecks: 'ai:estimate-commit-checks',
	installUpdate: 'update:install',
	updateProgress: 'update:progress',
	flushRequest: 'app:flush',
	flushDone: 'app:flushed',
} as const

export interface ReviewApi {
	openRepository(): Promise<Result<RepoSession | null>>
	restoreLast(): Promise<Result<RepoSession | null>>
	refreshRepo(repoId: string): Promise<Result<RepoSession>>
	loadComparison(repoId: string, target: CompareTarget): Promise<Result<LoadedComparison>>
	/** Checks whether the review's target moved (new commits); `reviewId` identifies the open snapshot. */
	probeTarget(repoId: string, reviewId: string): Promise<Result<TargetProbe>>
	branchPreview(repoId: string, headRef: string, baseRef: string): Promise<Result<BranchPreview>>
	saveBrowserState(repoId: string, state: BrowserState): Promise<Result<boolean>>
	cancelOpen(): Promise<Result<boolean>>
	githubStatus(): Promise<Result<GitHubStatus>>
	onGitHubStatus(handler: (s: GitHubStatus) => void): () => void
	/** Sends a token to the main process; it is never readable back. */
	githubSetToken(token: string, persist: boolean): Promise<Result<GitHubStatus>>
	githubDisconnect(): Promise<Result<GitHubStatus>>
	githubVerify(): Promise<Result<GitHubStatus>>
	/** Uses (or stops using) the token the GitHub CLI is logged in with. The app never stores it. */
	githubUseCli(enabled: boolean): Promise<Result<GitHubStatus>>
	githubSetNotifications(prefs: NotificationPrefs): Promise<Result<GitHubStatus>>
	/** Shows a sample review-request notification; the status reports whether the system allowed it. */
	githubTestNotification(): Promise<Result<GitHubStatus>>
	/** Turns automatic review on or off: new review requests are reviewed by AI and submitted on GitHub as you, approvals included. */
	githubSetAutoReview(enabled: boolean): Promise<Result<GitHubStatus>>
	/** With automatic review on: also reviews new commits on pull requests it reviewed, only the files whose diff changed. */
	githubSetAutoReviewCommits(enabled: boolean): Promise<Result<GitHubStatus>>
	githubSetAutoReviewSubmit(submit: boolean): Promise<Result<GitHubStatus>>
	/** Every pull request waiting for your review, in every repository, as the background check last saw them. */
	homeInbox(): Promise<Result<HomeInbox>>
	/** Checks GitHub now, then returns the start page's pull requests. */
	refreshHome(): Promise<Result<HomeInbox>>
	/** The newest AI review of every pull request that has one, in every repository. */
	prAiReviews(): Promise<Result<Array<PrAiReview>>>
	/** Mutes a GitHub repository ("owner/name"): its pull requests stop notifying and counting, but stay listed. */
	setRepoMuted(repo: string, muted: boolean): Promise<Result<HomeInbox>>
	/** Marks the new commits on a pull request you reviewed as seen, up to `head`: it stops waiting for you until the next push. */
	markCommitsSeen(repo: string, number: number, head: string): Promise<Result<HomeInbox>>
	/** Records that you looked at a pull request, so the Inbox stops calling it new. */
	markPrSeen(repoId: string, number: number): Promise<Result<boolean>>
	/** Asks where to clone a GitHub repository ("owner/name"); null when cancelled. The clone goes in <folder>/<name>. */
	chooseCloneFolder(repo: string): Promise<Result<string | null>>
	/**
	 * Clones a GitHub repository ("owner/name") into the folder just chosen with `chooseCloneFolder` (a partial clone,
	 * with the GitHub token), then opens it like any other. A clone the app already knows is opened instead.
	 */
	openGitHubClone(repo: string, parent: string): Promise<Result<RepoSession>>
	/** The folders the app cloned itself, with their size on disk. */
	appClones(): Promise<Result<Array<AppClone>>>
	/**
	 * Deletes one of the app's own clones after asking: the folder moves to the Trash, and the app forgets the repository
	 * with its reviews. `deleted` is false when you cancel. Returns the tabs left.
	 */
	deleteAppClone(repoId: string): Promise<Result<{ deleted: boolean; tabs: Array<RepoTab> }>>
	/** Shows one of the app's own clones in the file manager. */
	revealAppClone(repoId: string): Promise<Result<boolean>>
	/** The editors installed and the one "Open in editor" uses (Settings › Editor). */
	editors(): Promise<Result<EditorChoice>>
	setEditor(id: string): Promise<Result<EditorChoice>>
	/**
	 * Checks out a pull request review's head in its own worktree, outside your folder, and opens that in your editor. The
	 * first time, with several installed, it asks which one; false when you cancel.
	 */
	openInEditor(repoId: string, reviewId: string): Promise<Result<boolean>>
	/** Opens a repository opened before (as listed in the store), without a folder dialog. */
	openKnownRepo(repoId: string): Promise<Result<RepoSession>>
	/** Closes a repository's tab. Its reviews stay stored and its review requests keep notifying. Returns the tabs left. */
	closeRepoTab(repoId: string): Promise<Result<Array<RepoTab>>>
	/** Stores an image for a review's context (already scaled down by the renderer); the review references it on save. */
	addContextImage(name: string, bytes: Uint8Array): Promise<Result<ContextImage>>
	/** A stored context image as a data URL, for its thumbnail. */
	contextImage(id: string, mediaType: string): Promise<Result<string>>
	/** The repository tabs, re-read when review requests change. */
	repoTabs(): Promise<Result<Array<RepoTab>>>
	onInboxOpen(handler: (target: InboxOpen) => void): () => void
	onPlaySound(handler: (sound: SoundId) => void): () => void
	/** The pull request link the app was last opened with, once: later calls return null until another link arrives. */
	takeLink(): Promise<Result<LinkOpen | null>>
	/** A link arrived while the window was open; call `takeLink` to read it. */
	onLinkOpen(handler: () => void): () => void
	/** Your review requests or reviewed pull requests changed on GitHub (seen by the background check). */
	onInboxChanged(handler: () => void): () => void
	/** An automatic review added comments to a stored review; a window showing it merges them in. */
	onReviewChanged(handler: (review: Review) => void): () => void
	githubSetRepo(repoId: string, repo: string): Promise<Result<GitHubMapping>>
	/** Newer searches cancel older ones; stale responses resolve with a `cancelled` error. */
	searchPrs(repoId: string, query: PrQuery, slot: SearchSlot): Promise<Result<PrPage>>
	prDetail(repoId: string, number: number): Promise<Result<PrDetail>>
	/** Every open pull request's head and base branch, to connect stacks. Cached briefly; null without a GitHub token. */
	prGraph(repoId: string): Promise<Result<PrGraph | null>>
	/** Your status on this repository's open PRs that involve you, by number; null without a token. */
	myReviews(repoId: string): Promise<Result<Record<number, 'needs-you' | 'approved' | 'changes-requested' | 'commented'> | null>>
	/** Looks up the pull request for a branch (via its upstream remote's owner). Cached briefly; read-only. */
	branchPr(repoId: string, headRef: string): Promise<Result<BranchPr>>
	/** What publishing the open PR review would do. Reconciles with GitHub; never writes to it. */
	publishPlan(repoId: string, reviewId: string): Promise<Result<PublishPlan>>
	/** Adds (or updates) one comment in the viewer's pending GitHub review, creating the pending review if needed. */
	publishComments(
		repoId: string,
		reviewId: string,
		commentIds: Array<string>,
		outsideDiff: 'file' | 'skip',
	): Promise<Result<Array<PublishOutcome>>>
	submitReview(repoId: string, reviewId: string, event: ReviewEvent, body: string): Promise<Result<PublishedReview>>
	/** The open PR review's existing threads, reviews and conversation on GitHub, placed on this snapshot. Read-only. */
	prDiscussion(repoId: string, reviewId: string): Promise<Result<Discussion>>
	baseDrift(repoId: string, reviewId: string): Promise<Result<BaseDrift>>
	/** The pull request this one takes over and whose work it doesn't credit (issue #168); null: it takes none over. */
	takeoverInfo(repoId: string, reviewId: string): Promise<Result<TakeoverInfo | null>>
	/** Files the open PR review adds or changes that run on the machine of whoever opens the folder (issue #443). */
	machineFiles(repoId: string, reviewId: string): Promise<Result<Array<MachineFile>>>
	overlappingPrs(repoId: string, reviewId: string): Promise<Result<Array<OverlapPr> | null>>
	/** What the author changed since your review on `from` when the branch was force-pushed, commit by commit (issue #274). */
	sinceReview(repoId: string, reviewId: string, from: string): Promise<Result<SinceReview>>
	/** A pull request into a branch other than the default one: its commits matched with their originals there (issue #275). */
	backports(repoId: string, reviewId: string): Promise<Result<Backports | null>>
	autoReviewRecord(repo: string, number: number): Promise<Result<AutoReviewRecord | null>>
	/** CI for the open PR review's head commit, as GitHub reports it now. */
	headChecks(repoId: string, reviewId: string): Promise<Result<HeadChecks>>
	/** The open PR review's description as GitHub has it now. */
	prDescription(repoId: string, reviewId: string): Promise<Result<PrDescription>>
	/** Markdown rendered by GitHub in the PR's repository, for previewing an edit. Nothing is saved. */
	prDescriptionPreview(repoId: string, reviewId: string, text: string): Promise<Result<string>>
	/** Saves a new description on GitHub; refused with `pr-changed` when it changed there since `expected` was read. */
	prDescriptionUpdate(repoId: string, reviewId: string, expected: string, body: string): Promise<Result<PrDescription>>
	/** Posts a reply to a GitHub review thread (if `body` isn't blank) and/or resolves it. Only on explicit user action. */
	replyToThread(repoId: string, reviewId: string, threadId: string, body: string, resolve: boolean): Promise<Result<void>>
	/** Your open threads from findings the newest finished run found gone, with their double-check (issue #193). */
	fixedThreads(repoId: string, reviewId: string): Promise<Result<Array<FixedThread>>>
	/** Replies the AI suggests in open threads after the newest run (issue #356); nothing is posted until you send one. */
	threadReplies(repoId: string, reviewId: string): Promise<Result<Array<ThreadReply>>>
	/** Not offered again in `threadId` until someone writes after comment `newest`. */
	skipThreadReply(repoId: string, reviewId: string, threadId: string, newest: string): Promise<Result<void>>
	/** What changed at a gone finding of run `runId` since the run that raised it (issue #215). */
	fixedPatch(repoId: string, reviewId: string, runId: string, findingId: string): Promise<Result<FixedPatch>>
	/** People GitHub lets you @mention in the PR's repository whose login or name matches `query`; empty without a token. */
	mentionable(repoId: string, reviewId: string, query: string): Promise<Result<Array<MentionUser>>>
	loadPatch(comparisonId: string, fileKey: string, force: boolean): Promise<Result<PatchResult>>
	loadFileLines(comparisonId: string, fileKey: string): Promise<Result<FileLinesResult>>
	/** Any file of the reviewed commits, read-only: at the head commit, or the base commit for `side: 'old'`. */
	loadFileAt(comparisonId: string, path: string, side: Side): Promise<Result<FileLinesResult>>
	/** Which of these paths are files at the head commit; for links in a finding's text. */
	filesAtHead(comparisonId: string, paths: Array<string>): Promise<Result<Array<string>>>
	/** Where a name is defined or used, by text, at the head commit (base for `side: 'old'`). */
	lookupSymbol(
		comparisonId: string,
		name: string,
		side: Side,
		kind: SymbolKind,
		from: string | null,
		line: number | null,
	): Promise<Result<SymbolLookup>>
	lookupImport(comparisonId: string, side: Side, from: string | null, ref: PyImportRef): Promise<Result<SymbolLookup>>
	/** What each changed file reaches, by file key; files that reach nothing are absent. Null: not searched yet (a partial clone before its first run). */
	loadReach(comparisonId: string): Promise<Result<Record<string, FileReach> | null>>
	saveReview(review: Review): Promise<Result<{ savedAt: string }>>
	getAiSettings(): Promise<Result<AiSettingsView>>
	onAiSettingsChanged(handler: (view: AiSettingsView) => void): () => void
	createConnection(input: NewConnectionInput): Promise<Result<AiSettingsView>>
	updateConnection(connectionId: string, patch: ConnectionPatch): Promise<Result<AiSettingsView>>
	removeConnection(connectionId: string): Promise<Result<AiSettingsView>>
	/** Sends a new credential to the main process; it is never readable back. */
	setCredential(connectionId: string, apiKey: string, persist: boolean): Promise<Result<AiSettingsView>>
	testConnection(connectionId: string): Promise<Result<AiSettingsView>>
	/** Re-lists models for connected providers whose list is more than a few seconds old; never runs inference. */
	refreshModels(): Promise<Result<AiSettingsView>>
	addModel(connectionId: string, modelId: string): Promise<Result<AiSettingsView>>
	removeModel(connectionId: string, modelId: string): Promise<Result<AiSettingsView>>
	probeModel(connectionId: string, modelId: string): Promise<Result<AiSettingsView>>
	/** Your price for a model, used instead of the catalog's or the provider's; null goes back to those. */
	setModelPrice(connectionId: string, modelId: string, price: ModelPrice | null): Promise<Result<AiSettingsView>>
	/** Tokens and cost of every AI request, from the usage history. */
	aiUsage(by: UsagePeriod): Promise<Result<UsageSummary>>
	aiBudget(): Promise<Result<BudgetView>>
	/** What became of AI findings, from every repository's reviews and runs (the Outcomes page). */
	aiOutcomes(filter: OutcomeFilter): Promise<Result<OutcomeSummary>>
	/** Follows reviewed pull requests' findings past their merge (git and GitHub reads only); resolves with what it couldn't follow. */
	aiFollowMerged(repoId: string | null): Promise<Result<{ followed: number; problems: Array<string> }>>
	setBudgets(budgets: BudgetSettings): Promise<Result<BudgetView>>
	selectModel(selection: ModelSelection): Promise<Result<AiSettingsView>>
	/** The model for questions (Ask AI about code and findings); review runs are unchanged. */
	selectAskModel(selection: ModelSelection): Promise<Result<AiSettingsView>>
	selectHelperModel(selection: ModelSelection | null): Promise<Result<AiSettingsView>>
	selectCheckerModel(selection: ModelSelection | null): Promise<Result<AiSettingsView>>
	setReviewLimits(limits: ReviewLimits): Promise<Result<AiSettingsView>>
	setFindingLevels(levels: FindingLevelSettings): Promise<Result<AiSettingsView>>
	/** Creates or replaces a review team. */
	saveTeam(team: ReviewTeam): Promise<Result<AiSettingsView>>
	removeTeam(teamId: string): Promise<Result<AiSettingsView>>
	/** Makes a team the reviewer for the next runs (choosing a single model switches back). */
	selectTeam(teamId: string): Promise<Result<AiSettingsView>>
	mcpSettings(): Promise<Result<McpSettingsView>>
	onMcpSettingsChanged(handler: (view: McpSettingsView) => void): () => void
	/** Adds (id null) or updates a server. Environment and header values go to secure storage and are never read back. */
	mcpSave(id: string | null, input: McpServerInput): Promise<Result<McpSettingsView>>
	mcpRemove(id: string): Promise<Result<McpSettingsView>>
	/** `repoId` sets the folder a command-line server starts in. */
	mcpTest(id: string, repoId: string | null): Promise<Result<McpSettingsView>>
	mcpSetTools(id: string, allowed: Array<string> | null): Promise<Result<McpSettingsView>>
	mcpClaudeCandidates(repoId: string | null): Promise<Result<Array<McpImportCandidate>>>
	mcpImportClaude(repoId: string | null, keys: Array<string>): Promise<Result<McpSettingsView>>
	/** `overBudget`: start even though a daily or monthly budget is reached (you were asked). */
	startAiReview(reviewId: string, scope: AiStartScope, reviewer: ReviewerChoice, overBudget?: boolean): Promise<Result<AiRun>>
	/** Whether a run with `reviewer` can review only the files changed since the last finished run; null when there is none. */
	incrementalOffer(reviewId: string, reviewer: ReviewerChoice): Promise<Result<IncrementalOffer | null>>
	/** What a run with these options would send and cost, before anything is sent. */
	estimateRun(reviewId: string, reviewer: ReviewerChoice, scope: AiStartScope): Promise<Result<RunEstimate>>
	cancelAiReview(runId: string): Promise<Result<boolean>>
	/** Asks each rule's reviewer again, for those rules only, on the requests of a finished run that did not cover them. */
	retryAiRules(reviewId: string, runId: string, rules: Array<ReviewRule>): Promise<Result<AiRun>>
	/** Clears the AI findings of the review's pull request or branch, on all its snapshots; returns the review as stored. */
	clearFindings(reviewId: string): Promise<Result<Review>>
	/** Every run's updates, whichever review it belongs to; `name` is its review's short name ("app#12"). */
	onAiRunUpdate(handler: (run: AiRun, name: string) => void): () => void
	/** Each step of a running review's journey as it happens (issue #299); the run's updates carry them all too. */
	onAiRunBeat(handler: (runId: string, beat: RunBeat) => void): () => void
	/** Asks the model that raised a finding a question about it. The answer is added to the finding's thread. */
	askFinding(reviewId: string, findingId: string, question: string): Promise<Result<AiRun>>
	/** Double-checks one finding now, with the model for questions (else the one that raised it); resolves with its run. */
	verifyFinding(reviewId: string, findingId: string): Promise<Result<AiRun>>
	checkFixed(reviewId: string, runId: string, findingId: string): Promise<Result<AiRun>>
	/** Writes a test that should fail while the finding holds, with the same model as Verify; resolves with its run. */
	writeFindingTest(reviewId: string, findingId: string): Promise<Result<AiRun>>
	/**
	 * Asks the selected model a question about lines of code. `questionId` continues an earlier conversation about the
	 * same lines. Returns the review's updated list of questions.
	 */
	askCode(reviewId: string, anchor: Anchor, question: string, questionId: string | null): Promise<Result<Array<CodeQuestion>>>
	/** Asks the model for questions what the change is for and where to start reading; saved on the review. */
	explainChange(reviewId: string): Promise<Result<ChangeExplanation>>
	// `question` null writes the conclusion (again, replacing the conversation); otherwise asks about it.
	conclude(reviewId: string, question: string | null): Promise<Result<ChangeConclusion>>
	/** How safe the pull request is to merge (issue #328): the data score now and the conclusion's AI score for this head. */
	mergeScore(repoId: string, reviewId: string): Promise<Result<MergeScoreView>>
	/** Drafts your reply in a GitHub thread with the model for questions. Nothing is posted: the text is for you to edit. */
	draftReply(repoId: string, reviewId: string, threadId: string): Promise<Result<{ id: string; text: string }>>
	aiReplySent(repoId: string, textId: string, draft: string, sent: string): Promise<Result<void>>
	flagAiText(reviewId: string, textId: string, flag: { note: string | null } | null): Promise<Result<ReviewAiTexts>>
	checkAiCitations(reviewId: string, textId: string): Promise<Result<ReviewAiTexts>>
	/** Drafts the summary of the review you are about to submit with `event`, from your comments in it. Nothing is sent. */
	draftSummary(reviewId: string, event: ReviewEvent): Promise<Result<string>>
	/**
	 * Rewrites `text` you wrote for that summary (`partial`: a selected part of it) and checks the file:line references
	 * it cites against the head commit (issue #191). Nothing is sent.
	 */
	rewriteSummary(reviewId: string, event: ReviewEvent, text: string, partial: boolean): Promise<Result<SummaryRewrite>>
	/** How to start Review's read-only MCP server from a coding agent (issue #200). */
	agentSetup(): Promise<Result<AgentSetup>>
	/** How many double-checked findings of the review the consistency check would use, and requests it would send (issue #196). */
	consistencyPlan(reviewId: string): Promise<Result<{ findings: number; requests: number }>>
	/** Sends those double-checks again in each variant with the model for questions, and reports how often verdicts change. */
	checkConsistency(reviewId: string): Promise<Result<ConsistencyReport>>
	/** Your review style note, or null until it is built. */
	reviewStyle(): Promise<Result<ReviewStyle | null>>
	/** Builds the note from your comments with the model for questions. When you had edited it, the new one waits in `proposed`. */
	buildReviewStyle(): Promise<Result<ReviewStyle>>
	setReviewStyle(next: { text: string; on: boolean }): Promise<Result<ReviewStyle>>
	/** Takes or drops the rebuilt note waiting in `proposed`. */
	settleReviewStyle(accept: boolean): Promise<Result<ReviewStyle>>
	/** Every repository reviewer notes can be kept for, and the key of `repoId`'s (null when it is not known). */
	notesRepos(repoId: string | null): Promise<Result<{ repos: Array<NotesRepo>; current: string | null }>>
	/** The reviewer notes of a repository (a NotesRepo key), oldest first. */
	reviewerNotes(key: string): Promise<Result<Array<ReviewerNote>>>
	/** Adds a note (`id` null) or changes one; resolves with the repository's notes. */
	saveReviewerNote(key: string, edit: ReviewerNoteEdit): Promise<Result<Array<ReviewerNote>>>
	deleteReviewerNote(key: string, id: string): Promise<Result<Array<ReviewerNote>>>
	/** Moves a note to another home (a wider or narrower one) as it is; resolves with the notes left in `from`. */
	moveReviewerNote(from: string, id: string, to: string): Promise<Result<Array<ReviewerNote>>>
	/** The notes suggested from your dismissals for a repository (a NotesRepo key), newest first. */
	noteSuggestions(key: string): Promise<Result<Array<NoteSuggestion>>>
	/** Accepts, puts off, refuses or un-refuses a suggestion; resolves with the repository's suggestions. */
	settleNoteSuggestion(key: string, id: string, action: NoteSuggestionAction): Promise<Result<Array<NoteSuggestion>>>
	/** A repository's suggestions changed (a new one, or one settled); the handler gets its key. */
	onNoteSuggestionsChanged(handler: (key: string) => void): () => void
	/** How each reviewer note of a repository (a NotesRepo key) is doing, in the notes' order. */
	noteChecks(key: string): Promise<Result<Array<NoteCheck>>>
	/** The pull requests you picked for your review style; empty means the ones you reviewed most recently. */
	stylePrs(): Promise<Result<Array<StylePr>>>
	setStylePrs(next: Array<StylePr>): Promise<Result<Array<StylePr>>>
	/** Pull requests you reviewed to pick from, narrowed by search words; a pull request link finds that one. */
	reviewedPrs(query: string): Promise<Result<Array<ReviewedPr>>>
	/** Forgets one conversation about selected code. */
	deleteCodeQuestion(reviewId: string, questionId: string): Promise<Result<Array<CodeQuestion>>>
	gifStatus(): Promise<Result<GifStatus>>
	/** Checks the GIPHY key with one request, then stores it; it is never readable back. */
	gifSetKey(key: string, persist: boolean): Promise<Result<GifStatus>>
	gifRemoveKey(): Promise<Result<GifStatus>>
	/** Rating-G GIFs for a search (trending when empty); a newer search cancels an older one. */
	gifSearch(query: string, offset?: number): Promise<Result<GifPage>>
	/** A newer release of the app you haven't skipped, or null. */
	updateStatus(): Promise<Result<AppUpdate | null>>
	onUpdateAvailable(handler: (update: AppUpdate) => void): () => void
	/** Stops announcing this release (a later one is announced again). */
	skipUpdate(version: string): Promise<Result<boolean>>
	/** The operating system and its version, for a feedback report. */
	systemInfo(): Promise<Result<string>>
	/** Help › Send Feedback… was chosen in the menu. */
	onFeedbackOpen(handler: () => void): () => void
	/** Help › What's New. */
	onWhatsNewOpen(handler: () => void): () => void
	/** Help › Play Merge. */
	onMergeOpen(handler: () => void): () => void
	/** Help › Play Cells. */
	onCellsOpen(handler: () => void): () => void
	/** The release notes to show now that the app has started, or null when there is nothing new since you last looked. */
	whatsNewStatus(): Promise<Result<NotesRange | null>>
	/** Marks this version's notes as seen, so they aren't shown on the next start. */
	whatsNewSeen(): Promise<Result<void>>
	/** Recent releases' notes, newest first, read from GitHub. */
	releaseNotes(): Promise<Result<Array<ReleaseNote>>>
	/** View › Toggle Sidebar was chosen in the menu, or its shortcut pressed. */
	onSidebarToggle(handler: () => void): () => void
	/** Light or dark and the colour theme, as last chosen (the defaults until then). */
	theme(): Promise<Result<ThemeSettings>>
	setTheme(next: ThemeSettings): Promise<Result<ThemeSettings>>
	/** The theme changed, from the View menu or another part of the app. */
	onThemeChanged(handler: (next: ThemeSettings) => void): () => void
	/** The shortcuts you changed (the others keep their defaults). */
	sounds(): Promise<Result<SoundPrefs>>
	setSounds(next: SoundPrefs): Promise<Result<SoundPrefs>>
	keymap(): Promise<Result<KeymapOverrides>>
	setKeymap(next: KeymapOverrides): Promise<Result<KeymapOverrides>>
	onKeymapChanged(handler: (next: KeymapOverrides) => void): () => void
	/** While a new shortcut is being recorded, the menu's shortcuts are off so the press reaches the page. */
	keymapRecording(on: boolean): Promise<Result<boolean>>
	/** Focus mode takes the window full screen, and gives it back on leaving unless it was full screen already. */
	focusFullScreen(on: boolean): Promise<Result<boolean>>
	/** The window left the full screen focus mode took it to (the green button, the menu), so focus mode ends too. */
	onFocusFullScreenLeft(handler: () => void): () => void
	/** Settings › Reviewing. */
	reviewing(): Promise<Result<ReviewingPrefs>>
	setReviewing(next: ReviewingPrefs): Promise<Result<ReviewingPrefs>>
	onReviewingChanged(handler: (next: ReviewingPrefs) => void): () => void
	/** The open review's commits, to step through; refused unless Settings › Reviewing has it on. */
	commitList(reviewId: string): Promise<Result<CommitList>>
	/** Shows the review's fixup! commits on their own, or folded into the commit they name again (issue #276). */
	separateFixups(reviewId: string, separate: boolean): Promise<Result<CommitList>>
	/** One of those commits on its own. Its comparison id works with loadPatch and the other diff reads. */
	openCommit(reviewId: string, sha: string): Promise<Result<CommitView>>
	/** How a file of an opened commit lines up with the review's head, to move comments between the two. */
	commitFileMap(reviewId: string, commitId: string, fileKey: string): Promise<Result<CommitFileMap>>
	/**
	 * The AI reads one commit's diff against its message, with the model for questions; saved on the review. Refused
	 * with `over-budget` when a daily or monthly budget is reached, unless `overBudget` (you chose to go on).
	 */
	checkCommit(reviewId: string, sha: string, overBudget: boolean): Promise<Result<CommitCheck>>
	/**
	 * Starts an AI review of one of the review's commits, on its own diff, with its message and the earlier commits'
	 * messages as context. Its run updates arrive through onAiRunUpdate, with `commitOf` set.
	 */
	// `skipped`: later commits changed everything this commit added, so it was not reviewed; says why.
	startCommitReview(
		reviewId: string,
		sha: string,
		reviewer: ReviewerChoice,
		overBudget: boolean,
	): Promise<Result<AiRun | { skipped: string }>>
	/** The AI runs on the review's commits, by commit SHA, oldest first. */
	commitRuns(reviewId: string): Promise<Result<Record<string, Array<AiRun>>>>
	/**
	 * Ends a commit-by-commit review: the commits' notes are checked against the final code, and those that still hold
	 * become a finished run of the review (its findings, each saying the commit it came from).
	 */
	finishCommitReview(reviewId: string): Promise<Result<AiRun>>
	/** For each head you reviewed earlier, the index of the last of the review's commits it contains; -1 for none. */
	reviewedUpTo(reviewId: string, tips: Array<string>): Promise<Result<Array<number>>>
	/** What checking these commits would send and cost. */
	estimateCommitChecks(reviewId: string, shas: Array<string>): Promise<Result<CommitCheckEstimate>>
	/** Downloads this system's installer and opens it; the app then quits so it can be replaced. */
	installUpdate(): Promise<Result<boolean>>
	/** Download progress of `installUpdate`, from 0 to 1. */
	onUpdateProgress(handler: (fraction: number) => void): () => void
	onFlushRequest(handler: () => Promise<void>): () => void
}

/** How the app reaches an MCP server: a local command it starts, or a URL (Streamable HTTP, or the older SSE). */
export type McpTransport = 'stdio' | 'http' | 'sse'

export interface McpToolView {
	name: string
	description: string
	readOnly: boolean | null // the server's readOnlyHint; null when it does not say
	allowed: boolean // offered to reviewers
}

/** An MCP server as settings show it. Environment and header values can hold secrets, so only their names are shown. */
export interface McpServerView {
	id: string
	name: string
	transport: McpTransport
	command: string
	args: Array<string>
	url: string
	envKeys: Array<string>
	headerKeys: Array<string>
	enabled: boolean
	tools: Array<McpToolView> | null // from the last successful test; null before one
	customTools: boolean // false: tools that look read-only are offered; true: the user picked them
	lastTest: { ok: boolean; at: string; message: string } | null
	secretsState: 'saved' | 'session' | 'none' | 'unreadable'
	origin: string | null // where it was imported from, e.g. "Claude Code (user)"
}

export interface McpSettingsView {
	servers: Array<McpServerView>
	secureStorage: boolean
}

export interface McpServerInput {
	name: string
	transport: McpTransport
	command: string
	args: Array<string>
	url: string
	env: Record<string, string> | null // null keeps the saved values
	headers: Record<string, string> | null
	enabled: boolean
}

/** A server found in Claude Code's configuration, offered for import. */
export interface McpImportCandidate {
	key: string
	name: string
	scope: 'user' | 'project' | 'local'
	transport: McpTransport
	command: string
	args: Array<string>
	url: string
	envKeys: Array<string>
	headerKeys: Array<string>
	imported: boolean // a server with this name already exists
}
