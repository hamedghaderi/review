import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { cyclePane, focusScroller, pane } from './panes.ts'
import { blockingSummary, findingRoots, lateUnread, preparedLine, reviewName, takeBackFinding } from '../../shared/findings.ts'
import { maskLeaks } from '../../shared/leaks.ts'
import { showsMedia, uiFiles } from '../../shared/uiChange.ts'
import { machineDetail, machineKinds, type MachineFile } from '../../shared/machineFiles.ts'
import type { SinceReview } from '../../shared/rangeDiff.ts'
import { SinceReviewLabel, SinceReviewList, SinceRewrittenBanner } from './SinceReview.tsx'
import { BackportLabel, BackportList, backportTag } from './Backports.tsx'
import { isBackport, type Backports } from '../../shared/backports.ts'
import { announce, runAnnouncement } from './announce.ts'
import { FinishedRuns, useAiReviews } from './AiMarks.tsx'
import { AiReviewElsewhere } from './AiReviewElsewhere.tsx'
import { aiReviewElsewhere, aiReviewLabel, finishedElsewhere, leftReview, withRun, type RunElsewhere } from './runsElsewhere.ts'
import { ago } from './branches.ts'
import type {
	FileReach,
	AiRun,
	AutoReviewRecord,
	AutoRound,
	BaseDrift,
	TakeoverInfo,
	FixedThread,
	ThreadReply,
	AiSettingsView,
	AiStartScope,
	IncrementalOffer,
	RunEstimate,
	Anchor,
	AppError,
	AppUpdate,
	BrowserState,
	CodeMessage,
	CodeQuestion,
	CompareTarget,
	Comparison,
	Discussion,
	DiscussionThread,
	GoneFinding,
	Finding,
	ChangeConclusion,
	ChangeExplanation,
	GitHubStatus,
	MentionUser,
	OverlapPr,
	PrReviewState,
	LinkOpen,
	LoadedComparison,
	ModelSelection,
	RepoSession,
	RepoTab,
	Result,
	Review,
	ReviewerChoice,
	ReviewRule,
	ReviewSummary,
	ReviewTarget,
	Side,
	SymbolHit,
	TargetProbe,
	ReviewEvent,
} from '../../shared/types.ts'
import { commitsLabel, targetKey, type CommitList, type CommitView as CommitData, type ReviewingPrefs } from '../../shared/types.ts'
import { CommitView, type DraftHandlers } from './CommitView.tsx'
import { useCommitChecks } from './CommitCheck.tsx'
import { CommitReviewAsk, useCommitRuns } from './CommitRuns.tsx'
import { lastReviewed } from '../../shared/commitStep.ts'

/** An AI review commit by commit: who reviews, and whether you chose to go over a reached budget. */
type WalkAi = { choice: ReviewerChoice; overBudget: boolean }

// After a commit in the picker, once the AI checked it against its message.
const VERDICT_SHORT = { matches: 'matches message', partly: 'partly matches', differs: 'differs from message' } as const
import { AiRunControl } from './AiRunControl.tsx'
import { Browser, type BrowserHandle } from './Browser.tsx'
import { BranchPrHint, isAuthProblem, lookupProblem, useBranchPr } from './BranchPrHint.tsx'
import { PublishDialog, type PendingReview } from './PublishDialog.tsx'
import { QuickOpen } from './QuickOpen.tsx'
import { ReviewBadge } from './PrReview.tsx'
import { PanelBoundary } from './PanelBoundary.tsx'
import { useMyReviews, usePrGraph } from './prGraph.ts'
import { stackGuide } from '../../shared/prStack.ts'
import type { PersonaId } from '../../shared/personas.ts'
import { StackControl } from './Stack.tsx'
import { CommentsPanel } from './CommentsPanel.tsx'
import { DescriptionPanel } from './DescriptionPanel.tsx'
import { ContextPanel } from './ContextPanel.tsx'
import type { PostedState } from './Comment.tsx'
import { discussedAt, hasReply, ownThread } from './discussed.ts'
import { NoteSuggestionBanner } from './NoteSuggestions.tsx'
import { threadSuggestions, type SuggestHandlers } from './suggestions.ts'
import { conversationThread } from '../../shared/conversation.ts'
import { ReplyWalk } from './ReplyWalk.tsx'
import { ActionQueue } from './ActionQueue.tsx'
import { DiscussionPanel } from './Discussion.tsx'
import { FindingsPanel } from './FindingsPanel.tsx'
import { AskModel, ModelPicker } from './ModelPicker.tsx'
import { Settings, type SettingsPage } from './Settings.tsx'
import { DiffView, type RevealRequest } from './DiffView.tsx'
import { FileTree } from './FileTree.tsx'
import { FileView, type OutsideFile } from './FileView.tsx'
import type { RefTarget } from './RefText.tsx'
import { ReachPopover, byProximity, SymbolPopover, type SymbolPop, type SymbolRequest } from './SymbolNav.tsx'
import * as ops from './reviewOps.ts'
import { Splitter, usePanelWidth } from './Splitter.tsx'
import { buildTree, displayPath, flatten, stepFile } from './tree.ts'
import { BlockMark } from './BlockMark.tsx'
import { drawerUsed, rememberDrawerUsed, RunDrawer, RunDrawerHandle, type DrawerTab } from './RunDrawer.tsx'
import { Console, type ConsoleActions } from './Console.tsx'
import { playSound } from './sounds.ts'
import { Home, useHomeInbox } from './Home.tsx'
import { useStored } from './useStored.ts'
import { FeedbackDialog } from './FeedbackDialog.tsx'
import { Outcomes } from './Outcomes.tsx'
import { Sidebar } from './Sidebar.tsx'
import { MentionProvider, type Mentions } from './Mention.tsx'
import { Conclusion } from './Conclusion.tsx'
import { MergeScore } from './MergeScore.tsx'
import { ExplainChange } from './ExplainChange.tsx'
import { EmptyFigure } from './EmptyFigure.tsx'
import { ReviewLoading } from './ReviewLoading.tsx'
import { WhatsNew } from './WhatsNew.tsx'
import { Merge } from './Merge.tsx'
import { Cells } from './Cells.tsx'
import { TabStrip } from './TabStrip.tsx'
import { MoreMenu } from './MoreMenu.tsx'
import { FilesPanel, ICONS, LayoutButtons, MinimiseButton, PANEL_STATES, PanelStrip, shown, type PanelState } from './Panels.tsx'
import { BranchRef } from './BranchRef.tsx'
import type { NotesRange } from '../../shared/releases.ts'
import { isKey, keyLabel, useKeymap } from './keymap.ts'
import { canMarkSeen, homeCount, type HomePr } from '../../shared/inbox.ts'

type SaveState = { kind: 'idle' | 'dirty' | 'saving' | 'saved' | 'error'; at?: string; message?: string }

function short(sha: string): string {
	return sha.slice(0, 7)
}
function refName(ref: string): string {
	return ref.replace(/^refs\/(heads|remotes)\//, '')
}

const ERROR_TITLES: Partial<Record<AppError['code'], string>> = {
	'git-missing': 'Git is not available',
	'not-a-repo': 'Not a Git repository',
	'bare-repo': 'Bare repository',
	'dubious-ownership': 'Repository not trusted by Git',
	'no-commits': 'No commits yet',
	'unrelated-histories': 'Unrelated histories',
	'missing-commits': 'Review snapshot unavailable',
	'shallow-history': 'History not downloaded',
	'pr-unavailable': 'Original comparison unavailable',
	'pr-changed': 'Pull request kept changing',
	'fetch-failed': 'Could not fetch the pull request',
	offline: 'Offline',
}

function targetOf(r: { target: ReviewTarget | null | undefined; baseRef: string }): ReviewTarget {
	return r.target ?? { kind: 'branch', headRef: 'HEAD', baseRef: r.baseRef }
}

/** The GitHub connection in words, for the header's GitHub button. */
function githubStatusText(g: GitHubStatus | null): string {
	if (!g || g.state === 'checking') return 'GitHub: checking the connection…'
	if (g.state === 'connected') return `GitHub: signed in as @${g.login}.`
	if (g.state === 'failed') return `GitHub: the connection failed. ${g.message ?? ''}`.trim()
	if (g.state === 'offline') return 'GitHub: offline.'
	return 'GitHub: not connected. Public repositories only, without review requests.'
}

const FOCUS_NOTICE_MS = 3000

const EXTENSION_URLS = {
	chrome: 'https://chromewebstore.google.com/detail/open-in-review/ohjjaigipbemjikpgehibpjddclfdjjb',
	firefox: 'https://addons.mozilla.org/firefox/addon/open-in-review/',
}

function isTyping(el: Element | null): boolean {
	if (!(el instanceof HTMLElement)) return false
	return (
		el.isContentEditable ||
		el.tagName === 'TEXTAREA' ||
		el.tagName === 'SELECT' ||
		(el.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes((el as HTMLInputElement).type))
	)
}

export function App() {
	const [session, setSession] = useState<RepoSession | null>(null)
	const [repoError, setRepoError] = useState<AppError | null>(null)
	const [tabs, setTabs] = useState<Array<RepoTab>>([])
	const [tabError, setTabError] = useState<string | null>(null)
	// A pull request link whose repository has no clone in the app yet, and why the last pick did not match it.
	// A pull request to open once you pick its clone; `prompt`: it came from a link, so the Run dialog opens with it.
	const [cloning, setCloning] = useState<string | null>(null) // "owner/name" the app is cloning into its own folder
	const [linkWaiting, setLinkWaiting] = useState<{ link: LinkOpen & { prompt: boolean }; note: string | null } | null>(null)
	// The review a link opened: its Run AI review dialog opens once, so starting a run is still your click.
	const [runPromptFor, setRunPromptFor] = useState<string | null>(null)
	const [busy, setBusy] = useState<string | null>('Restoring last review…')
	const [loaded, setLoaded] = useState<LoadedComparison | null>(null)
	const [compareError, setCompareError] = useState<AppError | null>(null)
	const [review, setReview] = useState<Review | null>(null)
	const [selected, setSelected] = useState<string | null>(null)
	const [activeDraftId, setActiveDraftId] = useState<string | null>(null)
	const [reveal, setReveal] = useState<RevealRequest | null>(null)
	const [save, setSave] = useState<SaveState>({ kind: 'idle' })
	const [probe, setProbe] = useState<TargetProbe | null>(null)
	const [browser, setBrowser] = useState<BrowserState | null>(null)
	const [opening, setOpening] = useState<ReviewTarget | null>(null)
	// A review is opening: the one on screen is hidden meanwhile (its state stays, and comes back if the open fails).
	const [switching, setSwitching] = useState(false)
	const openSeq = useRef(0)
	const [openError, setOpenError] = useState<{ error: AppError; url: string | null } | null>(null)
	const [notice, setNotice] = useState<string | null>(null)
	const [github, setGithub] = useState<GitHubStatus | null>(null)
	const [appUpdate, setAppUpdate] = useState<AppUpdate | null>(null)
	const [updateProgress, setUpdateProgress] = useState<number | null>(null) // while downloading
	const [updateError, setUpdateError] = useState<string | null>(null)
	// The start page: every pull request waiting for you, in every repository. Shown at launch when nothing is restored.
	// Home and Outcomes are pages across all repositories, shown instead of the repository on screen.
	const [page, setPage] = useState<'home' | 'outcomes' | null>(null)
	const home = page !== null
	const setHome = useCallback((on: boolean) => setPage(on ? 'home' : null), [])
	// Whether a review-code:// link ever reached the app: until one does, the tab row offers the browser extension.
	const [linked, setLinked] = useStored<'no' | 'yes'>('github.linked', 'no', ['no', 'yes'])
	// The left sidebar, collapsed to icons or not (⌘B / Ctrl+B).
	const [sidebar, setSidebar] = useStored<'expanded' | 'collapsed'>('sidebar', 'expanded', ['expanded', 'collapsed'])
	const sidebarRef = useRef(sidebar)
	sidebarRef.current = sidebar
	const setSidebarRef = useRef(setSidebar)
	setSidebarRef.current = setSidebar
	const [paletteOpen, setPaletteOpen] = useState(false)
	useKeymap() // shortcut labels follow Settings › Keymap
	const [feedbackOpen, setFeedbackOpen] = useState(false)
	const [publishOpen, setPublishOpen] = useState(false)
	const [publishEvent, setPublishEvent] = useState<ReviewEvent | null>(null) // the verdict the Console asked for, if any
	const [pendingReview, setPendingReview] = useState<PendingReview | null>(null)
	const browserRef = useRef<BrowserHandle>(null)
	const [aiSettings, setAiSettings] = useState<AiSettingsView | null>(null)
	// The settings window: false when closed, else the page to open at (null: the last one shown).
	const [settingsOpen, setSettingsOpen] = useState<false | { page: SettingsPage | null }>(false)
	const openSettings = useCallback((page: SettingsPage | null = null) => setSettingsOpen({ page }), [])
	const [aiRuns, setAiRuns] = useState<Array<AiRun>>([])
	const [aiError, setAiError] = useState<string | null>(null)
	const [rightTab, setRightTab] = useState<'comments' | 'findings' | 'description' | 'github' | 'context'>('comments')
	// The Run drawer under the review (issue #299), and the run it shows (null: the newest).
	const [drawerOpen, setDrawerOpen] = useState(false)
	const [drawerRun, setDrawerRun] = useState<string | null>(null)
	const [drawerTab, setDrawerTab] = useState<DrawerTab>('run')
	const toggleDrawer = (): void =>
		setDrawerOpen((open) => {
			if (!open) rememberDrawerUsed()
			return !open
		})
	const [discussion, setDiscussion] = useState<{ reviewId: string; value: Discussion | null; loading: boolean } | null>(null)
	const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null)
	const left = usePanelWidth('panel.left', 280, 180, 600)
	const right = usePanelWidth('panel.right', 320, 220, 1400)
	// The changed files list and the side panel: open, minimised to a strip, or hidden. Full width hides both; focus mode
	// (issue #384) hides the sidebar and the bars too and goes full screen. Showing a panel leaves either mode, so a
	// panel's button always does what its icon shows.
	const [filesPanel, setFilesPanel] = useStored<PanelState>('panel.files', 'open', PANEL_STATES)
	const [sidePanel, setSidePanel] = useStored<PanelState>('panel.side', 'open', PANEL_STATES)
	const [focusMode, setFocusMode] = useStored<'off' | 'on' | 'wide'>('focus', 'off', ['off', 'on', 'wide'])
	const focus = focusMode === 'on'
	const wide = focusMode !== 'off' // the panels are away: full width, or focus mode
	const togglePanel = (state: PanelState, set: (s: PanelState) => void): void => {
		setFocusMode('off')
		set(wide || state === 'hidden' ? 'open' : 'hidden')
	}
	const layout = {
		files: () => togglePanel(filesPanel, setFilesPanel),
		side: () => togglePanel(sidePanel, setSidePanel),
		focus: () => setFocusMode(focus ? 'off' : 'on'),
		wide: () => setFocusMode(focusMode === 'wide' ? 'off' : 'wide'),
	}
	const layoutRef = useRef(layout)
	layoutRef.current = layout

	const reviewRef = useRef<Review | null>(null)
	reviewRef.current = review
	const dirtyRef = useRef(false)
	const saveChain = useRef<Promise<unknown>>(Promise.resolve())

	// Null while another review opens, so nothing can act on the old one (start a run on it, comment on it) by mistake.
	const comparison = switching ? null : (loaded?.comparison ?? null)
	const files = useMemo(() => (comparison ? flatten(buildTree(comparison.files)) : []), [comparison])
	const [shownFiles, setShownFiles] = useState<ReadonlySet<string> | null>(null) // what the sidebar's search and tab leave

	const persist = useCallback((): Promise<void> => {
		const run = async (): Promise<void> => {
			const r = reviewRef.current
			if (!r || !dirtyRef.current) return
			dirtyRef.current = false
			setSave({ kind: 'saving' })
			const res = await window.review.saveReview(ops.forSave(r))
			if (res.ok) setSave(dirtyRef.current ? { kind: 'dirty' } : { kind: 'saved', at: res.value.savedAt })
			else {
				dirtyRef.current = true
				setSave({ kind: 'error', message: res.error.message })
			}
		}
		const p = saveChain.current.then(run, run)
		saveChain.current = p
		return p
	}, [])

	const change = useCallback((fn: (r: Review) => Review): void => {
		setReview((r) => (r ? fn(r) : r))
		dirtyRef.current = true
		setSave({ kind: 'dirty' })
	}, [])

	// Autosave shortly after edits; the header button saves immediately.
	useEffect(() => {
		if (save.kind !== 'dirty') return
		const t = window.setTimeout(() => void persist(), 800)
		return () => window.clearTimeout(t)
	}, [review, save.kind, persist])

	// Browser state (sidebar, search, selection, scroll) is saved per repository shortly after it changes.
	const browserSave = useRef<{ repoId: string; state: BrowserState } | null>(null)
	const flushBrowser = useCallback(async (): Promise<void> => {
		const pending = browserSave.current
		browserSave.current = null
		if (pending) await window.review.saveBrowserState(pending.repoId, pending.state)
	}, [])
	const updateBrowser = useCallback(
		(next: BrowserState): void => {
			setBrowser(next)
			if (session) browserSave.current = { repoId: session.repo.id, state: next }
		},
		[session],
	)
	useEffect(() => {
		if (!browserSave.current) return
		const t = window.setTimeout(() => void flushBrowser(), 400)
		return () => window.clearTimeout(t)
	}, [browser, flushBrowser])

	useEffect(() => window.review.onFlushRequest(async () => void (await Promise.all([persist(), flushBrowser()]))), [persist, flushBrowser])

	useEffect(() => {
		void window.review.githubStatus().then((r) => r.ok && setGithub(r.value))
		return window.review.onGitHubStatus(setGithub)
	}, [])

	useEffect(() => {
		void window.review.updateStatus().then((r) => r.ok && setAppUpdate(r.value))
		return window.review.onUpdateAvailable(setAppUpdate)
	}, [])
	useEffect(() => window.review.onUpdateProgress(setUpdateProgress), [])
	// The app quits once the installer opens; saving first means nothing typed since the last autosave is lost.
	const installUpdate = async (): Promise<void> => {
		setUpdateError(null)
		setUpdateProgress(0)
		await Promise.all([persist(), flushBrowser()])
		const r = await window.review.installUpdate()
		setUpdateProgress(null)
		if (!r.ok) setUpdateError(r.error.message)
	}

	useEffect(() => {
		void window.review.getAiSettings().then((r) => r.ok && setAiSettings(r.value))
		return window.review.onAiSettingsChanged(setAiSettings)
	}, [])

	// Run updates are accepted only for the comparison currently on screen; the main process persists them regardless.
	const comparisonIdRef = useRef<string | null>(null)
	const runsRef = useRef<Array<AiRun>>([])
	runsRef.current = aiRuns
	// Your runs that finished while another review was on screen: their conclusion is written when you open the review.
	const finishedAwayRef = useRef(new Set<string>())
	// Runs on other reviews, for the sidebar.
	const [elsewhere, setElsewhere] = useState<Array<RunElsewhere>>([])
	const elsewhereRef = useRef<Array<RunElsewhere>>([])
	const [endedDismissed, setEndedDismissed] = useState<ReadonlySet<string>>(new Set()) // run ids whose message you closed
	// Browse, Home and Outcomes keep the review loaded, but you are not looking at it.
	const awayRef = useRef(false)
	const updateElsewhere = useCallback((f: (list: Array<RunElsewhere>) => Array<RunElsewhere>) => {
		elsewhereRef.current = f(elsewhereRef.current)
		setElsewhere(elsewhereRef.current)
	}, [])
	useEffect(
		() =>
			window.review.onAiRunUpdate((run, name) => {
				const was = elsewhereRef.current.find((e) => e.run.id === run.id)?.run.status
				updateElsewhere((list) => withRun(list, run, name, awayRef.current ? null : comparisonIdRef.current))
				if (run.reviewId !== comparisonIdRef.current) {
					if (!run.auto && (run.status === 'completed' || run.status === 'partial')) finishedAwayRef.current.add(run.id)
					if (was === 'running' && !run.auto && run.status !== 'running' && run.status !== 'cancelled')
						announce(`AI review ${run.status === 'failed' ? 'failed' : 'finished'}: ${name}`, 'result')
					return
				}
				const runs = runsRef.current
				const i = runs.findIndex((r) => r.id === run.id)
				const next = i < 0 ? [...runs, run] : runs.map((r) => (r.id === run.id ? run : r))
				runsRef.current = next
				setAiRuns(next)
				const said = runAnnouncement(runs[i], run)
				if (said) announce(said.text, said.kind)
				// Its findings at the chosen levels go into the code as comments in the main process; they arrive through
				// onReviewChanged.
			}),
		[updateElsewhere],
	)

	// An automatic review added comments to the review on screen: merge in the ones this window doesn't have, keeping its own edits.
	useEffect(
		() =>
			window.review.onReviewChanged((stored) => {
				const current = reviewRef.current
				if (!current || current.id !== stored.id || current.repoId !== stored.repoId) return
				const have = new Set(current.comments.map((c) => c.id))
				const add = stored.comments.filter((c) => !have.has(c.id))
				// A review the automatic review prepared for you (Prepare mode) comes with it, for the banner.
				const prepared = stored.prepared ?? null
				const fresh = !!prepared && prepared.at !== current.prepared?.at
				if (!add.length && !fresh) return
				const findingDecisions = { ...current.findingDecisions }
				for (const c of add) if (c.findingId) delete findingDecisions[c.findingId]
				const next = { ...current, comments: [...current.comments, ...add], findingDecisions, prepared }
				reviewRef.current = next
				change(() => next)
				// Comments for findings of a run you started: they wait for you to publish.
				const yours = add.filter((c) => c.findingId && runsRef.current.some((r) => !r.auto && r.findings.some((f) => f.id === c.findingId)))
				if (fresh) setNotice(`The automatic review prepared this review: ${preparedLine(prepared!)}. Nothing is on GitHub yet.`)
				else if (yours.length)
					setNotice(
						`Added ${yours.length} finding${yours.length === 1 ? '' : 's'} to the code as comments. Nothing is posted until you publish.`,
					)
				else if (!prepared)
					setNotice(
						`The automatic review added ${add.length} comment${add.length === 1 ? '' : 's'} and is posting ${add.length === 1 ? 'it' : 'them'} to GitHub.`,
					)
			}),
		[change],
	)

	const applyComparison = useCallback((r: Result<LoadedComparison>): boolean => {
		if (!r.ok) {
			comparisonIdRef.current = null
			setCompareError(r.error)
			setLoaded(null)
			setReview(null)
			setAiRuns([])
			return false
		}
		setCompareError(null)
		setNotice(r.value.notice)
		comparisonIdRef.current = r.value.comparison.id
		setLoaded(r.value)
		setReview(r.value.review)
		setAiRuns(r.value.aiRuns)
		setAiError(null)
		setSelectedFinding(null)
		dirtyRef.current = false
		setSave({ kind: 'idle' })
		setActiveDraftId(null)
		const first = flatten(buildTree(r.value.comparison.files))
		setSelected(first.find((f) => !r.value.review.viewed.includes(f.key))?.key ?? first[0]?.key ?? null)
		setProbe(null)
		return true
	}, [])

	const refreshSession = useCallback(async (repoId: string) => {
		const s = await window.review.refreshRepo(repoId)
		// Also asked for in the background: an answer for a repository you have left since must not bring it back.
		if (s.ok && sessionRef.current?.repo.id === repoId) {
			setSession(s.value)
			setTabs(s.value.tabs)
		}
	}, [])
	// A run ended, here or on another snapshot: the lists of snapshots say what it found.
	useEffect(
		() =>
			window.review.onAiRunUpdate((run) => {
				if (run.status !== 'running' && run.repoId === sessionRef.current?.repo.id) void refreshSession(run.repoId)
			}),
		[refreshSession],
	)

	// Review-request counts on the tabs follow the background check, and GitHub connecting or notifications turning off.
	const reloadTabs = useCallback((): void => {
		void window.review.repoTabs().then((r) => r.ok && setTabs(r.value))
	}, [])
	useEffect(() => window.review.onInboxChanged(reloadTabs), [reloadTabs])
	useEffect(reloadTabs, [github?.state, github?.notifications.enabled, reloadTabs])

	const setView = useCallback(
		(view: BrowserState['view']) =>
			setBrowser((b) => {
				if (!b) return b
				const next = { ...b, view }
				const repoId = sessionRef.current?.repo.id
				if (repoId) browserSave.current = { repoId, state: next }
				return next
			}),
		[],
	)
	const sessionRef = useRef<RepoSession | null>(null)
	sessionRef.current = session

	/** Opens a review for a target or a stored snapshot. On failure the browser stays put and explains why. */
	const openReview = useCallback(
		async (repoId: string, target: CompareTarget, prUrl: string | null = null) => {
			const seq = ++openSeq.current
			setSwitching(true)
			setOpenError(null)
			setOpening(target.kind === 'target' ? target.target : null)
			setBusy(
				target.kind === 'target' && target.target.kind === 'pr' ? `Fetching pull request #${target.target.number}…` : 'Loading changes…',
			)
			await persist()
			const r = await window.review.loadComparison(repoId, target)
			// A newer open superseded this one (the main process cancelled it): the loading state is the newer one's to clear.
			if (seq !== openSeq.current) return false
			setBusy(null)
			setOpening(null)
			setSwitching(false)
			if (!r.ok) {
				if (r.error.code !== 'cancelled')
					setOpenError({
						error: r.error,
						url:
							prUrl ??
							(r.error.code === 'pr-unavailable' && target.kind === 'target' && target.target.kind === 'pr'
								? `https://github.com/${target.target.repo}/pull/${target.target.number}`
								: null),
					})
				return false
			}
			applyComparison(r)
			setView('review')
			await refreshSession(repoId)
			return true
		},
		[applyComparison, persist, refreshSession, setView],
	)

	const openSession = useCallback(
		async (r: Result<RepoSession | null>) => {
			if (!r.ok) {
				setRepoError(r.error)
				setBusy(null)
				return
			}
			if (!r.value) {
				setBusy(null)
				return
			}
			await flushBrowser()
			setRepoError(null)
			setTabError(null)
			setOpenError(null)
			setSession(r.value)
			setTabs(r.value.tabs)
			setBrowser(r.value.browser)
			comparisonIdRef.current = null
			setLoaded(null)
			setReview(null)
			setAiRuns([])
			setCompareError(null)
			setBusy(null)
			const s = r.value
			// Restore the review that was on screen last time; otherwise start in the browser.
			if (s.browser.view === 'review' && s.activeReviewId && s.reviews.some((x) => x.id === s.activeReviewId)) {
				const ok = await openReview(s.repo.id, { kind: 'snapshot', reviewId: s.activeReviewId })
				if (!ok) setView('browse')
			} else if (s.browser.view === 'review') setView('browse')
		},
		[flushBrowser, openReview, setView],
	)

	// A link that started the app is taken after the last session is back, so restoring it can't replace the link's review.
	const takeLinkRef = useRef<() => Promise<void>>(async () => {})
	useEffect(() => {
		void window.review
			.restoreLast()
			.then(async (r) => {
				await openSession(r)
				if (!r.ok || !r.value) setHome(true)
			})
			.then(() => takeLinkRef.current())
	}, [openSession])
	useEffect(() => window.review.onLinkOpen(() => void takeLinkRef.current()), [])
	useEffect(() => window.review.onFeedbackOpen(() => setFeedbackOpen(true)), [])
	const [mergeOpen, setMergeOpen] = useState(false)
	useEffect(() => window.review.onMergeOpen(() => setMergeOpen(true)), [])
	const closeMerge = useCallback(() => setMergeOpen(false), [])
	const [cellsOpen, setCellsOpen] = useState(false)
	useEffect(() => window.review.onCellsOpen(() => setCellsOpen(true)), [])
	const closeCells = useCallback(() => setCellsOpen(false), [])
	// What's new: once after an update (marked seen when closed), from the update banner, and from Help › What's New.
	const [whatsNew, setWhatsNew] = useState<{ range: NotesRange; afterUpdate: boolean } | null>(null)
	useEffect(() => {
		void window.review.whatsNewStatus().then((r) => r.ok && r.value && setWhatsNew({ range: r.value, afterUpdate: true }))
		return window.review.onWhatsNewOpen(() => setWhatsNew({ range: { kind: 'all' }, afterUpdate: false }))
	}, [])
	const closeWhatsNew = useCallback(() => {
		setWhatsNew((w) => {
			if (w?.afterUpdate) void window.review.whatsNewSeen()
			return null
		})
	}, [])
	// View › Toggle Sidebar, ⌘B / Ctrl+B: the menu owns the shortcut, so it works wherever focus is.
	useEffect(
		() => window.review.onSidebarToggle(() => setSidebarRef.current(sidebarRef.current === 'collapsed' ? 'expanded' : 'collapsed')),
		[],
	)

	const sessionRepoRef = useRef<string | null>(null)
	sessionRepoRef.current = session?.repo.id ?? null

	/** Switches to a repository opened before, restoring where you were in it. Returns whether it opened. */
	const switchRepo = useCallback(
		async (repoId: string): Promise<boolean> => {
			if (sessionRepoRef.current === repoId) return true
			await persist()
			const r = await window.review.openKnownRepo(repoId)
			if (!r.ok && sessionRepoRef.current) {
				// Keep the current repository on screen; the tab strip says why the other one did not open.
				setTabError(r.error.message)
				return false
			}
			await openSession(r)
			return r.ok
		},
		[openSession, persist],
	)

	/** Opens a pull request's review in the clone that maps to its repository; without one, asks for the clone first. */
	const openPr = useCallback(
		async (link: LinkOpen, prompt = false): Promise<boolean> => {
			if (!link.repoId) {
				setLinkWaiting({ link: { ...link, prompt }, note: null })
				return false
			}
			setLinkWaiting(null)
			if (!(await switchRepo(link.repoId))) return false
			setHome(false)
			void window.review.markPrSeen(link.repoId, link.number)
			return !!(await openReview(link.repoId, { kind: 'target', target: { kind: 'pr', repo: link.repo, number: link.number } }))
		},
		[switchRepo, openReview],
	)

	/** Opens the review a run in the sidebar belongs to, as the snapshot it reviewed. */
	const openRunReview = useCallback(
		async (run: AiRun): Promise<void> => {
			if (!(await switchRepo(run.repoId))) return
			setHome(false)
			await openReview(run.repoId, { kind: 'snapshot', reviewId: run.reviewId })
		},
		[switchRepo, openReview, setHome],
	)

	// A clicked review-request notification opens that PR's review, switching to its repository first if needed.
	useEffect(() => window.review.onPlaySound(playSound), [])
	useEffect(() => window.review.onInboxOpen((t) => void openPr({ repoId: t.repoId, repo: t.repo, number: t.number })), [openPr])

	/** Closes a repository tab. Closing the one on screen moves to its neighbour, or to the empty state if it was the last. */
	const closeTab = async (repoId: string): Promise<void> => {
		const active = sessionRepoRef.current === repoId
		if (active) await Promise.all([persist(), flushBrowser()])
		const r = await window.review.closeRepoTab(repoId)
		if (!r.ok) {
			setTabError(r.error.message)
			return
		}
		await leaveRepo(repoId, r.value, active)
	}

	/** After a repository's tab is gone: the tabs left, and if it was on screen, its neighbour or Home. */
	const leaveRepo = async (repoId: string, left: Array<RepoTab>, active: boolean): Promise<void> => {
		const at = tabsRef.current.findIndex((t) => t.id === repoId)
		setTabs(left)
		setTabError(null)
		if (!active) return
		const next = left[Math.min(Math.max(at, 0), left.length - 1)]
		if (next && (await switchRepo(next.id))) return
		setHome(true)
		comparisonIdRef.current = null
		setSession(null)
		setBrowser(null)
		setLoaded(null)
		setReview(null)
		setAiRuns([])
		setCompareError(null)
		setRepoError(null)
	}

	/** Deletes one of the app's own clones (the main process asks first). Returns whether it was deleted. */
	const deleteAppClone = async (repoId: string): Promise<boolean> => {
		const active = sessionRepoRef.current === repoId
		const r = await window.review.deleteAppClone(repoId)
		if (!r.ok) {
			setTabError(r.error.message)
			return false
		}
		if (!r.value.deleted) return false
		await leaveRepo(repoId, r.value.tabs, active)
		void refreshHomeInbox()
		return true
	}
	const tabsRef = useRef(tabs)
	tabsRef.current = tabs
	const switchRepoRef = useRef(switchRepo)
	switchRepoRef.current = switchRepo

	const openRepo = async (): Promise<void> => {
		await persist()
		setBusy('Opening repository…')
		const r = await window.review.openRepository()
		await openSession(r)
		setBusy(null)
		if (r.ok && r.value) setHome(false)
	}

	/** Opens a linked pull request's review in the clone that maps to its repository, with the Run dialog ready. */
	const openLink = async (link: LinkOpen): Promise<void> => {
		if (await openPr(link, true)) setRunPromptFor(comparisonIdRef.current)
	}
	takeLinkRef.current = async () => {
		const r = await window.review.takeLink()
		if (!r.ok || !r.value) return
		setLinked('yes')
		await openLink(r.value)
	}

	// Picks the clone for a waiting link; a folder that maps to another GitHub repository keeps the link waiting.
	const openLinkClone = async (link: LinkOpen & { prompt: boolean }): Promise<void> => {
		await persist()
		setBusy('Opening repository…')
		const r = await window.review.openRepository()
		await openSession(r)
		setBusy(null)
		if (!r.ok || !r.value) return
		const repos = [r.value.github.selected, ...r.value.github.candidates.map((c) => c.repo)]
		if (repos.some((x) => x?.toLowerCase() === link.repo.toLowerCase())) {
			if ((await openPr({ ...link, repoId: r.value.repo.id }, link.prompt)) && link.prompt) setRunPromptFor(comparisonIdRef.current)
		} else
			setLinkWaiting({
				link,
				note: r.value.github.selected ? `That folder is a clone of ${r.value.github.selected}.` : 'That folder has no GitHub remote.',
			})
	}

	const [homeInbox, setHomeInbox] = useHomeInbox(true, github?.state)
	const openFromHome = (pr: HomePr): Promise<boolean> => openPr({ repoId: pr.repoId, repo: pr.repo, number: pr.number })
	// The pull request's head in a worktree of its own, opened in Settings › Editor's choice.
	const openInEditor = async (): Promise<void> => {
		if (!session || !comparison?.pr) return
		const r = await window.review.openInEditor(session.repo.id, comparison.id)
		if (!r.ok) setTabError(r.error.message)
		else if (r.value) announce('Opened the pull request in your editor', 'result')
	}
	const markCommitsSeen = async (pr: HomePr): Promise<void> => {
		const r = await window.review.markCommitsSeen(pr.repo, pr.number, pr.head!)
		if (r.ok) setHomeInbox(r.value)
		else setTabError(r.error.message)
	}
	const muteRepo = async (repo: string, muted: boolean): Promise<void> => {
		const r = await window.review.setRepoMuted(repo, muted)
		if (r.ok) setHomeInbox(r.value)
	}
	const refreshHome = async (): Promise<void> => {
		const r = await window.review.refreshHome()
		if (r.ok) setHomeInbox(r.value)
	}
	// Re-reads what the last check saw (no GitHub request), e.g. after a clone is deleted.
	const refreshHomeInbox = async (): Promise<void> => {
		const r = await window.review.homeInbox()
		if (r.ok) setHomeInbox(r.value)
	}

	// Clones a waiting link's repository into the app's own folder (the first time), then opens the pull request there.
	const openAppClone = async (link: LinkOpen & { prompt: boolean }): Promise<void> => {
		const parent = await window.review.chooseCloneFolder(link.repo)
		if (!parent.ok) return setLinkWaiting({ link, note: parent.error.message })
		if (!parent.value) return
		await persist()
		setLinkWaiting(null)
		setCloning(link.repo)
		const r = await window.review.openGitHubClone(link.repo, parent.value).finally(() => setCloning(null))
		if (!r.ok) {
			setLinkWaiting({ link, note: `Could not clone it: ${r.error.message}` })
			return
		}
		await openSession(r)
		if ((await openPr({ ...link, repoId: r.value.repo.id }, link.prompt)) && link.prompt) setRunPromptFor(comparisonIdRef.current)
	}

	const chooseSnapshot = async (reviewId: string): Promise<void> => {
		if (!session) return
		await openReview(session.repo.id, { kind: 'snapshot', reviewId })
	}

	const loadLatest = async (): Promise<void> => {
		if (!session || !comparison) return
		await openReview(session.repo.id, { kind: 'target', target: targetOf(comparison), from: comparison.id })
	}

	// From the Browse tab the search box takes focus; from Escape (issue #372) the list does, on the PR you were reviewing.
	const backToBrowser = async (focus: 'search' | 'list' = 'search'): Promise<void> => {
		await persist()
		flushSync(() => setView('browse')) // shown now, so it can take focus
		const t = comparison && targetOf(comparison)
		if (focus === 'list') browserRef.current?.focusList(t?.kind === 'pr' ? t.number : undefined)
		else browserRef.current?.focusSearch()
	}

	const view = browser?.view ?? 'browse'
	const away = view !== 'review' || page !== null
	awayRef.current = away
	const leaveReviewRef = useRef<(() => void) | null>(null)
	// In focus mode the same Escape leaves focus mode first, as Escape leaves a browser's full screen.
	leaveReviewRef.current =
		view === 'review' && !page ? (focus && comparison ? () => setFocusMode('off') : () => void backToBrowser('list')) : null

	// A branch review whose branch has a pull request offers to open that instead (publishing needs a PR review).
	const branchHead =
		comparison && !comparison.pr && comparison.target?.kind === 'branch'
			? comparison.target.headRef
			: comparison && !comparison.pr && !comparison.target
				? 'HEAD'
				: null
	const branchPr = useBranchPr(session?.repo.id ?? '', branchHead, view === 'review' && !!session?.github.selected && !!branchHead)
	const openBranchPr = (pr: { number: number }): void => {
		const repo = branchPr.data?.repo
		if (session && repo && comparison)
			void openReview(session.repo.id, { kind: 'target', target: { kind: 'pr', repo, number: pr.number }, from: comparison.id })
	}

	// Detect new commits on the open review's target. Branch checks are local; PR checks use the API, so they run less often.
	useEffect(() => {
		if (!session || !comparison || view !== 'review') return
		const repoId = session.repo.id
		const id = comparison.id
		const isPr = comparison.pr !== null
		let live = true
		const check = (): void => {
			void window.review.probeTarget(repoId, id).then((r) => {
				if (live && r.ok) setProbe(r.value)
			})
		}
		check()
		const t = window.setInterval(check, isPr ? 120_000 : 15_000)
		window.addEventListener('focus', check)
		return () => {
			live = false
			window.clearInterval(t)
			window.removeEventListener('focus', check)
		}
	}, [session?.repo.id, comparison?.id, view]) // eslint-disable-line react-hooks/exhaustive-deps

	// The PR's existing discussion on GitHub, read when a PR review opens and on Refresh. Read-only.
	const loadDiscussion = useCallback((repoId: string, reviewId: string): void => {
		setDiscussion((d) => ({ reviewId, value: d?.reviewId === reviewId ? d.value : null, loading: true }))
		void window.review.prDiscussion(repoId, reviewId).then((r) => {
			if (comparisonIdRef.current !== reviewId) return
			setDiscussion({
				reviewId,
				loading: false,
				value: r.ok
					? r.value
					: {
							status: 'unavailable',
							reason: r.error.message,
							fetchedAt: new Date().toISOString(),
							prHead: null,
							threads: [],
							reviews: [],
							conversation: [],
							omitted: { threads: 0, comments: 0, reviews: 0, conversation: 0 },
						},
			})
		})
	}, [])
	const isPrReview = !!comparison?.pr
	useEffect(() => {
		if (session && comparison?.pr) loadDiscussion(session.repo.id, comparison.id)
		else setDiscussion(null)
	}, [session?.repo.id, comparison?.id]) // eslint-disable-line react-hooks/exhaustive-deps

	// What automatic review did on this pull request (its follow-up rounds, issue #166), read again when the window is back.
	const [autoRecord, setAutoRecord] = useState<AutoReviewRecord | null>(null)
	useEffect(() => {
		const pr = comparison?.pr
		setAutoRecord(null)
		if (!pr) return
		const load = (): void =>
			void window.review.autoReviewRecord(pr.repo, pr.number).then((r) => {
				if (r.ok) setAutoRecord(r.value)
			})
		load()
		window.addEventListener('focus', load)
		return () => window.removeEventListener('focus', load)
	}, [comparison?.pr?.repo, comparison?.pr?.number]) // eslint-disable-line react-hooks/exhaustive-deps

	// What landed on the base branch since the pull request branched off (issue #165), read once per snapshot opened.
	const [drift, setDrift] = useState<{ reviewId: string; value: BaseDrift } | null>(null)
	const [driftOpen, setDriftOpen] = useState(false)
	useEffect(() => {
		setDrift(null)
		setDriftOpen(false)
		if (!session || !comparison?.pr) return
		const id = comparison.id
		void window.review.baseDrift(session.repo.id, id).then((r) => {
			if (r.ok && comparisonIdRef.current === id) setDrift({ reviewId: id, value: r.value })
		})
	}, [session?.repo.id, comparison?.id]) // eslint-disable-line react-hooks/exhaustive-deps

	// The pull request this one takes over, and whose work on it isn't credited here (issue #168), once per snapshot.
	const [takeover, setTakeover] = useState<{ reviewId: string; value: TakeoverInfo } | null>(null)
	useEffect(() => {
		setTakeover(null)
		if (!session || !comparison?.pr) return
		const id = comparison.id
		void window.review.takeoverInfo(session.repo.id, id).then((r) => {
			if (r.ok && r.value && comparisonIdRef.current === id) setTakeover({ reviewId: id, value: r.value })
		})
	}, [session?.repo.id, comparison?.id]) // eslint-disable-line react-hooks/exhaustive-deps

	// Files that run on the machine of whoever opens the folder (issue #443), once per snapshot. Not on your own pull
	// request: you wrote the change.
	const [machine, setMachine] = useState<{ reviewId: string; value: Array<MachineFile> } | null>(null)
	useEffect(() => {
		setMachine(null)
		if (!session || !comparison?.pr) return
		const id = comparison.id
		void window.review.machineFiles(session.repo.id, id).then((r) => {
			if (r.ok && r.value.length && comparisonIdRef.current === id) setMachine({ reviewId: id, value: r.value })
		})
	}, [session?.repo.id, comparison?.id]) // eslint-disable-line react-hooks/exhaustive-deps

	// Other open PRs into the same base changing the same files (issue #304), once per snapshot; nothing when none do.
	const [overlap, setOverlap] = useState<{ reviewId: string; value: Array<OverlapPr> } | null>(null)
	const [overlapOpen, setOverlapOpen] = useState(false)
	useEffect(() => {
		setOverlap(null)
		setOverlapOpen(false)
		if (!session || !comparison?.pr || github?.state !== 'connected') return
		const id = comparison.id
		void window.review.overlappingPrs(session.repo.id, id).then((r) => {
			if (r.ok && r.value?.length && comparisonIdRef.current === id) setOverlap({ reviewId: id, value: r.value })
		})
	}, [session?.repo.id, comparison?.id, github?.state]) // eslint-disable-line react-hooks/exhaustive-deps

	// A pull request into a branch other than the default one, its commits matched with their originals (issue #275),
	// once per snapshot; nothing when no commit has an original there.
	const [backports, setBackports] = useState<{ reviewId: string; value: Backports } | null>(null)
	const [backportsOpen, setBackportsOpen] = useState(false)
	useEffect(() => {
		setBackports(null)
		setBackportsOpen(false)
		if (!session || !comparison?.pr) return
		const id = comparison.id
		void window.review.backports(session.repo.id, id).then((r) => {
			if (r.ok && r.value && (r.value.error || isBackport(r.value)) && comparisonIdRef.current === id)
				setBackports({ reviewId: id, value: r.value })
		})
	}, [session?.repo.id, comparison?.id]) // eslint-disable-line react-hooks/exhaustive-deps
	const backportsHere = backports && backports.reviewId === comparison?.id ? backports.value : null

	// A read that failed (offline, GitHub down) is tried again when the connection returns or the window regains focus.
	const discussionFailed = discussion?.value?.status === 'unavailable' && !discussion.loading
	useEffect(() => {
		if (!discussionFailed || !session || !comparison?.pr) return
		const repoId = session.repo.id
		const id = comparison.id
		const retry = (): void => loadDiscussion(repoId, id)
		window.addEventListener('online', retry)
		window.addEventListener('focus', retry)
		return () => {
			window.removeEventListener('online', retry)
			window.removeEventListener('focus', retry)
		}
	}, [discussionFailed, session?.repo.id, comparison?.id]) // eslint-disable-line react-hooks/exhaustive-deps

	// Who approved or reviewed the open pull request, re-read as often as the PR is checked for new commits.
	const [prReview, setPrReview] = useState<{ id: string; value: PrReviewState | null; author: string | null; body: string } | null>(null)
	useEffect(() => {
		if (!session || !comparison?.pr || view !== 'review') return
		const id = comparison.id
		const n = comparison.pr.number
		let live = true
		const read = (): void => {
			void window.review
				.prDetail(session.repo.id, n)
				.then((r) => live && r.ok && setPrReview({ id, value: r.value.review, author: r.value.author, body: r.value.body }))
		}
		read()
		const t = window.setInterval(read, 120_000)
		return () => {
			live = false
			window.clearInterval(t)
		}
	}, [session?.repo.id, comparison?.id, view]) // eslint-disable-line react-hooks/exhaustive-deps
	// A pull request that changes the UI with no image or video on it (issue #320). Only once the description and a complete
	// conversation are in, so a partial read never claims nothing was shown.
	const uiUnshown = useMemo(() => {
		const d = discussion?.reviewId === comparison?.id ? discussion?.value : null
		if (!comparison?.pr || prReview?.id !== comparison.id || d?.status !== 'complete') return null
		const ui = uiFiles(comparison.files.flatMap((f) => (f.newPath ? [f.newPath] : [])))
		const said = [prReview.body, ...d.conversation.map((c) => c.body), ...d.reviews.map((r) => r.body)]
		return ui.length && !showsMedia([...said, ...d.threads.flatMap((t) => t.comments.map((c) => c.body))]) ? ui : null
	}, [comparison, prReview, discussion])

	// Global shortcuts, as set in Settings › Keymap: settings, Home and Outcomes work from anywhere; quick open, the
	// repositories and search need one open. A shortcut without ⌘/Ctrl/Alt never fires while typing, except moving
	// between panes, which is how you get out of a box you typed in. An open dialog keeps focus inside it.
	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			if (document.querySelector('.modal')) return
			// Back to Browse from a review (issue #372), only when nothing has focus, so Escape still leaves a box first.
			// Decided once the press is done: a menu or popup that closed on it claims it with preventDefault.
			const focused = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
			if (isKey(e, 'browse') && !isTyping(document.activeElement) && !(e.key === 'Escape' && focused))
				window.setTimeout(() => !e.defaultPrevented && leaveReviewRef.current?.())
			// Escape lets go of focus anywhere, so Space and the plain-key shortcuts act on the open file again. Whatever
			// uses Escape itself (a comment box, a menu, the find bar) claims it first with preventDefault.
			if (e.key === 'Escape' && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
				const at = document.activeElement
				if (at instanceof HTMLElement && at !== document.body) at.blur()
				return
			}
			const dir = isKey(e, 'paneNext') ? 1 : isKey(e, 'panePrev') ? -1 : 0
			if (dir && cyclePane(dir)) return e.preventDefault()
			if (!e.defaultPrevented) focusScroller(e)
			if (!e.metaKey && !e.ctrlKey && !e.altKey && isTyping(document.activeElement)) return
			const run = (f: () => void): void => {
				e.preventDefault()
				f()
			}
			if (isKey(e, 'settings')) return run(() => openSettings())
			if (isKey(e, 'shortcuts')) return run(() => openSettings('keymap'))
			if (isKey(e, 'home')) return run(() => setHome(true))
			if (isKey(e, 'outcomes')) return run(() => setPage('outcomes'))
			if (!sessionRef.current) return
			if (isKey(e, 'quickOpen')) return run(() => setPaletteOpen(true))
			if (isKey(e, 'runDrawer')) return run(toggleDrawer)
			if (isKey(e, 'filesPanel')) return run(layoutRef.current.files)
			if (isKey(e, 'sidePanel')) return run(layoutRef.current.side)
			if (isKey(e, 'focusMode')) return run(layoutRef.current.focus)
			if (isKey(e, 'fullWidth')) return run(layoutRef.current.wide)
			const list = tabsRef.current
			const n = [1, 2, 3, 4, 5, 6, 7, 8].find((i) => isKey(e, `repo${i}`))
			const tab = n ? list[n - 1] : isKey(e, 'repoLast') ? list[list.length - 1] : undefined
			if (tab)
				return run(() => {
					setHome(false)
					void switchRepoRef.current(tab.id)
				})
			if (isKey(e, 'search') && !document.querySelector('.palette')) {
				const el = [...document.querySelectorAll<HTMLInputElement>('[data-search]')].find((x) => x.offsetParent !== null)
				if (el)
					run(() => {
						el.focus()
						el.select()
					})
			}
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [])

	const repo = probe?.repo ?? session?.repo ?? null
	const update = probe?.changed && comparison ? probe : null

	const viewed = useMemo(() => new Set(review?.viewed ?? []), [review?.viewed])
	const unviewedKeys = useMemo(() => files.filter((f) => !viewed.has(f.key)).map((f) => f.key), [files, viewed])
	const commented = useMemo(() => {
		const m = new Map<string, number>()
		for (const c of review?.comments ?? []) m.set(c.anchor.fileKey, (m.get(c.anchor.fileKey) ?? 0) + 1)
		return m
	}, [review?.comments])

	const selectFile = (key: string): void => {
		setOutside(null)
		setConclusionOpen(false)
		void showCommit(null) // a comment, finding or thread is opened at its place in all the changes
		if (key === selected) return
		if (activeDraftId) {
			const d = review?.drafts.find((x) => x.id === activeDraftId)
			if (d && ops.isBlank(d)) change((r) => ops.discardDraft(r, d.id))
		}
		setActiveDraftId(null)
		setSelected(key)
	}

	const nextUnreviewed = (): void => {
		const i = files.findIndex((f) => f.key === selected)
		const order = [...files.slice(i + 1), ...files.slice(0, Math.max(0, i))]
		const next = order.find((f) => !viewed.has(f.key))
		if (next) selectFile(next.key)
	}

	const openItem = (fileKey: string, itemId: string, anchor: Anchor, draftId: string | null): void => {
		if (!comparison?.files.some((x) => x.key === fileKey)) return // an outdated comment on a file no longer in the change
		selectFile(fileKey)
		if (draftId) setActiveDraftId(draftId)
		setSelectedFinding(null)
		setReveal({ fileKey, itemId, anchor, nonce: Date.now() })
	}

	const roots = useMemo(() => findingRoots(aiRuns), [aiRuns])
	const findingsById = useMemo(() => new Map(aiRuns.flatMap((r) => r.findings.map((f) => [f.id, f] as const))), [aiRuns])

	const current = discussion && comparison && discussion.reviewId === comparison.id ? discussion : null
	const threads: Array<DiscussionThread> = useMemo(() => current?.value?.threads ?? [], [current?.value])
	const fileThreads = useMemo(() => threads.filter((t) => t.fileKey === selected), [threads, selected])
	// What the author changed since your last review when the branch was force-pushed (issue #274), once per snapshot
	// and reviewed head. Your review's head comes from the discussion read.
	const reviewedHead = current?.value?.mine?.commit ?? null
	const [since, setSince] = useState<{ reviewId: string; value: SinceReview } | null>(null)
	const [sinceOpen, setSinceOpen] = useState(false)
	useEffect(() => {
		setSince(null)
		setSinceOpen(false)
		if (!session || !comparison?.pr || !reviewedHead || reviewedHead === comparison.headSha) return
		const id = comparison.id
		void window.review.sinceReview(session.repo.id, id, reviewedHead).then((r) => {
			if (r.ok && comparisonIdRef.current === id) setSince({ reviewId: id, value: r.value })
		})
	}, [session?.repo.id, comparison?.id, reviewedHead]) // eslint-disable-line react-hooks/exhaustive-deps
	// "@" in a comment suggests the PR's author, then whoever spoke on it most recently, then GitHub's matches.
	const prAuthor = comparison?.pr?.author ?? (prReview?.id === comparison?.id ? (prReview?.author ?? null) : null)
	const ownPr = !!prAuthor && !!github?.login && prAuthor.toLowerCase() === github.login.toLowerCase()
	const machineHere = machine && machine.reviewId === comparison?.id && !ownPr ? machine.value : null
	const mentionRepo = session?.repo.id ?? null
	const mentions: Mentions | null = useMemo(() => {
		if (!comparison?.pr || !mentionRepo) return null
		const d = current?.value
		const said = [
			...(d?.threads ?? []).flatMap((t) => t.comments.map((c) => ({ author: c.author, at: c.createdAt }))),
			...(d?.reviews ?? []).map((r) => ({ author: r.author, at: r.submittedAt })),
			...(d?.conversation ?? []).map((c) => ({ author: c.author, at: c.createdAt })),
		].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
		const logins = [...new Set([prAuthor, ...said.map((x) => x.author)].filter((x): x is string => !!x))]
		const repoId = mentionRepo
		const reviewId = comparison.id
		const cache = new Map<string, Promise<Array<MentionUser>>>()
		return {
			people: logins.map((login) => ({ login, name: null })),
			me: github?.login ?? null,
			search: github?.login
				? (q) => {
						const key = q.toLowerCase()
						if (!cache.has(key))
							cache.set(
								key,
								window.review.mentionable(repoId, reviewId, q).then((r) => (r.ok ? r.value : [])),
							)
						return cache.get(key)!
					}
				: null,
		}
	}, [comparison?.pr, comparison?.id, mentionRepo, current?.value, prAuthor, github?.login])
	// The GitHub ids and links of a comment's own published copy.
	const ownIds = (commentId: string | null): Set<string> => {
		const c = commentId ? review?.comments.find((x) => x.id === commentId) : undefined
		const own = new Set<string>()
		const pub = commentId ? review?.publication?.comments[commentId] : undefined
		if (pub) own.add(pub.githubId).add(pub.url)
		if (c?.carried?.published) own.add(c.carried.published.url)
		return own
	}
	// A comment isn't "already discussed" by the thread it was itself published as.
	const discussed = (anchor: Anchor, commentId: string | null): Array<DiscussionThread> => discussedAt(threads, anchor, ownIds(commentId))
	const openThread = (t: DiscussionThread): void => {
		if (!t.fileKey || !comparison) return
		selectFile(t.fileKey)
		setSelectedFinding(null)
		const at = t.placed
		const anchor: Anchor | null =
			at && at.startLine !== null && t.side
				? {
						repoId: comparison.repoId,
						baseSha: comparison.baseSha,
						headSha: comparison.headSha,
						fileKey: t.fileKey,
						oldPath: null,
						newPath: null,
						side: t.side,
						startLine: at.startLine,
						endLine: at.endLine,
						excerpt: '',
					}
				: null
		setReveal({ fileKey: t.fileKey, itemId: t.id, anchor, nonce: Date.now() })
	}
	const activeRun = aiRuns.find((r) => r.status === 'running') ?? null

	const aiSelection: ModelSelection | null = aiSettings?.selection ?? null
	const aiProblem =
		aiSettings && !aiSettings.connections.some((c) => c.status === 'connected')
			? 'No AI provider is connected. Open Settings → AI review → Providers to connect one; manual review works without it.'
			: (aiSettings?.selectionIssue ?? null)

	const selectModel = async (sel: ModelSelection): Promise<void> => {
		const r = await window.review.selectModel(sel)
		if (r.ok) setAiSettings(r.value)
		else setAiError(r.error.message)
	}

	const reviewer: ReviewerChoice | null = aiSettings?.reviewer ?? null
	const selectTeam = async (teamId: string): Promise<void> => {
		const r = await window.review.selectTeam(teamId)
		if (r.ok) setAiSettings(r.value)
		else setAiError(r.error.message)
	}

	const startAi = async (
		scope: AiStartScope,
		passes = false,
		bugsOnly = false,
		persona: PersonaId | null = null,
		overBudget = false,
	): Promise<{ run: AiRun } | { error: string }> => {
		if (!comparison) return { error: 'No review is open.' }
		if (!reviewer) return { error: 'Choose a model or a team to review with first.' }
		await persist()
		setAiError(null)
		// Only a review's first run takes you to Findings, so you learn where results go (issue #314). After that you stay
		// on your tab; the Findings tab shows the run going.
		if (!aiRuns.length) setRightTab('findings')
		const choice = reviewer.kind === 'model' ? { ...reviewer, passes, bugsOnly, persona } : reviewer
		let r = await window.review.startAiReview(comparison.id, scope, choice, overBudget)
		// A budget was reached after the dialog showed the estimate: ask, as the dialog would have.
		if (!r.ok && r.error.code === 'over-budget' && window.confirm(`${r.error.message}\n\nStart this review anyway?`))
			r = await window.review.startAiReview(comparison.id, scope, choice, true)
		if (!r.ok) {
			setAiError(r.error.message)
			return { error: r.error.message }
		}
		if (comparisonIdRef.current === r.value.reviewId) {
			setAiRuns((runs) => (runs.some((x) => x.id === r.value.id) ? runs : [...runs, r.value]))
			// A run you start opens the Run drawer, once you have opened the drawer yourself.
			if (drawerUsed()) {
				setDrawerRun(r.value.id)
				setDrawerOpen(true)
			}
		}
		return { run: r.value }
	}

	// Asked when the run dialog opens; a newly finished run can change the answer, so it is part of the key.
	const comparisonKey = comparison?.id ?? null
	const finishedRuns = aiRuns.filter((r) => r.status !== 'running').length
	const [clearedAt, setClearedAt] = useState(0) // findings cleared: what a run can build on is asked again
	const aiReviews = useAiReviews(`${clearedAt} ${activeRun?.id} ${away}`)
	const loadOffer = useCallback(
		async (choice: ReviewerChoice): Promise<IncrementalOffer | null> => {
			if (!comparisonKey) return null
			const r = await window.review.incrementalOffer(comparisonKey, choice)
			return r.ok ? r.value : null
		},
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[comparisonKey, finishedRuns, clearedAt],
	)

	// Prices and limits change the estimate too.
	const loadEstimate = useCallback(
		async (choice: ReviewerChoice, scope: AiStartScope): Promise<RunEstimate | null> => {
			if (!comparisonKey) return null
			const r = await window.review.estimateRun(comparisonKey, choice, scope)
			return r.ok ? r.value : null
		},
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[comparisonKey, finishedRuns, clearedAt, aiSettings],
	)

	const retryRules = async (run: AiRun, rules: Array<ReviewRule>): Promise<void> => {
		if (!comparison) return
		await persist()
		setAiError(null)
		const r = await window.review.retryAiRules(comparison.id, run.id, rules)
		if (!r.ok) setAiError(r.error.message)
		else if (comparisonIdRef.current === r.value.reviewId) setAiRuns((runs) => runs.map((x) => (x.id === r.value.id ? r.value : x)))
	}

	// Clear findings: a fresh start for the pull request or branch, on all its snapshots (see ReviewService.clearFindings).
	const clearFindings = async (): Promise<void> => {
		if (!comparison) return
		const ok = window.confirm(
			`Clear the AI findings of this ${comparison.pr ? 'pull request' : 'branch'}?\n\nEvery AI review of it goes, on all its snapshots and commits, with your decisions on the findings, the conclusion, and the comments added from findings that are not on GitHub yet. Outcomes stops counting them. The next AI review starts fresh. This can’t be undone.`,
		)
		if (!ok) return
		await persist()
		// An unsaved edit would be lost under the stored review that comes back.
		if (dirtyRef.current) return setAiError('The review could not be saved, so nothing was cleared.')
		setAiError(null)
		const r = await window.review.clearFindings(comparison.id)
		if (!r.ok) return setAiError(r.error.message)
		setClearedAt(Date.now())
		void refreshSession(comparison.repoId) // the other snapshots' AI reviews went too
		if (comparisonIdRef.current !== r.value.id) return
		reviewRef.current = r.value
		setReview(r.value)
		runsRef.current = []
		setAiRuns([])
		setConclusion(null)
		setSelectedFinding(null)
		if (activeDraftId && !r.value.drafts.some((d) => d.id === activeDraftId)) setActiveDraftId(null)
		const said = 'Findings cleared. The next AI review starts fresh.'
		setNotice(said)
		announce(said, 'result')
	}

	// Where the open pull request sits in its stack, from the mapped repository's open PRs.
	const stackRepo = view === 'review' && comparison?.pr && session?.github.selected?.toLowerCase() === comparison.pr.repo.toLowerCase()
	const prGraph = usePrGraph(session?.repo.id ?? null, !!stackRepo && github?.state === 'connected', comparison?.id)
	const myReviews = useMyReviews(session?.repo.id ?? null, !!stackRepo && github?.state === 'connected', comparison?.id)
	const guide = stackRepo && prGraph && comparison?.pr ? stackGuide(prGraph, comparison.pr.number, myReviews) : null
	// The open pull request waits for you only because of new commits since your review: offer to mark them seen.
	const seenable =
		(comparison?.pr &&
			homeInbox?.prs.find(
				(p) => p.number === comparison.pr!.number && p.repo.toLowerCase() === comparison.pr!.repo.toLowerCase() && canMarkSeen(p),
			)) ||
		null

	const openFinding = (f: Finding): void => {
		selectFile(f.anchor.fileKey)
		setSelectedFinding(f)
		setReveal({ fileKey: f.anchor.fileKey, itemId: null, anchor: f.anchor, nonce: Date.now() })
	}

	const acceptFinding = (f: Finding): void => {
		if (!review) return
		const res = ops.acceptFinding(review, f, roots)
		if (res.created) change(() => res.review)
		selectFile(f.anchor.fileKey)
		setSelectedFinding(null)
		if (res.draftId) setActiveDraftId(res.draftId)
		setReveal({ fileKey: f.anchor.fileKey, itemId: res.draftId ?? res.commentId, anchor: f.anchor, nonce: Date.now() })
	}

	// Questions about selected code. The question shows at once with "Reading the code…"; the saved list replaces it when the
	// answer arrives. The list lives on the review, but only the main process writes it, so it is kept apart from edits.
	const [questions, setQuestions] = useState<Array<CodeQuestion>>([])
	const [asking, setAsking] = useState<ReadonlySet<string>>(new Set())
	useEffect(() => {
		setQuestions(loaded?.review.questions ?? [])
		setAsking(new Set())
	}, [loaded])
	const askDisabled = !aiSettings?.connections.some((c) => c.status === 'connected')
		? (aiProblem ?? 'No AI provider is connected.')
		: !aiSettings.questionModel
			? 'Choose a model for questions first.'
			: null
	// One model for every Ask AI box (code and findings); picking it in any box changes them all.
	const askModelPicker = <AskModel settings={aiSettings} onManage={() => openSettings()} />

	// What the change is for, from the AI. Like questions, it lives on the review but only the main process writes it.
	const [explanation, setExplanation] = useState<ChangeExplanation | null>(null)
	const [explaining, setExplaining] = useState<string | null>(null) // the review being explained
	const [explainError, setExplainError] = useState<string | null>(null)
	useEffect(() => {
		setExplanation(loaded?.review.explanation ?? null)
		setExplainError(null)
	}, [loaded])
	const explainChange = async (): Promise<void> => {
		if (!comparison || explaining) return
		const reviewId = comparison.id
		setExplaining(reviewId)
		setExplainError(null)
		const r = await window.review.explainChange(reviewId)
		setExplaining(null)
		if (comparisonIdRef.current !== reviewId) return
		if (r.ok) setExplanation(r.value)
		else setExplainError(r.error.message)
	}
	const openPath = (path: string): void => {
		const f = comparison?.files.find((x) => (x.newPath ?? x.oldPath) === path)
		if (f) selectFile(f.key)
	}
	// "This is wrong" on the explanation, the conclusion or an answer (issue #289): both come back with the flag in place.
	const flagAiText = async (textId: string, flag: { note: string | null } | null): Promise<string | null> => {
		if (!comparison) return 'No review is open.'
		const reviewId = comparison.id
		const r = await window.review.flagAiText(reviewId, textId, flag)
		if (!r.ok) return r.error.message
		if (comparisonIdRef.current === reviewId) {
			setExplanation(r.value.explanation)
			setConclusion(r.value.conclusion)
		}
		return null
	}
	const explainPanel = (
		<ExplainChange
			explanation={explanation}
			busy={!!comparison && explaining === comparison.id}
			error={explainError}
			disabled={askDisabled}
			modelPicker={askModelPicker}
			described={!!comparison?.pr?.body?.trim()}
			onExplain={() => void explainChange()}
			onOpenPath={openPath}
			onFlag={flagAiText}
		/>
	)
	// The AI's conclusion on the whole change, shown in place of the code. Like questions, only the main process writes it.
	// One request per review at a time: the ref turns away a second click before the busy state has rendered.
	const [conclusion, setConclusion] = useState<ChangeConclusion | null>(null)
	const [concluding, setConcluding] = useState<{ reviewId: string; kind: 'writing' | 'asking'; asked: string | null } | null>(null)
	const concludingRef = useRef<string | null>(null)
	const [conclusionError, setConclusionError] = useState<string | null>(null)
	const [conclusionOpen, setConclusionOpen] = useState(false)
	// A conclusion written after a run (issue #313) waits behind a dot on its button instead of covering the open file;
	// opening it clears the dot. One that lands while it is open is already seen.
	const [conclusionUnseen, setConclusionUnseen] = useState(false)
	const conclusionOpenRef = useRef(conclusionOpen)
	conclusionOpenRef.current = conclusionOpen
	useEffect(() => {
		setConclusion(loaded?.review.conclusion ?? null)
		setConclusionError(null)
	}, [loaded])
	useEffect(() => {
		setConclusionOpen(false)
		setConclusionUnseen(false)
	}, [loaded?.review.id])
	const lastFinished = [...aiRuns].reverse().find((r) => r.status === 'completed' || r.status === 'partial') ?? null
	// Your threads from findings the latest run found gone, double-checked (issue #193): offered for resolving, never resolved
	// for you. Read again when a double-check lands on the run, and after you resolve some.
	const [fixed, setFixed] = useState<{ reviewId: string; rows: Array<FixedThread> } | null>(null)
	const [fixedTick, setFixedTick] = useState(0)
	// And the replies the AI suggests in open threads after that run (issue #356). Both are offered in their threads (issue #373).
	const [suggested, setSuggested] = useState<{ reviewId: string; rows: Array<ThreadReply> } | null>(null)
	const fixedKey = lastFinished
		? `${lastFinished.id}:${(lastFinished.history?.gone ?? []).map((g) => g.check?.verdict ?? '-').join('')}:${lastFinished.replies?.length ?? '-'}`
		: ''
	useEffect(() => {
		if (!session || !comparison?.pr || !lastFinished) {
			setFixed(null)
			return setSuggested(null)
		}
		const id = comparison.id
		if (lastFinished.history)
			void window.review.fixedThreads(session.repo.id, id).then((r) => {
				if (r.ok && comparisonIdRef.current === id) setFixed({ reviewId: id, rows: r.value })
			})
		else setFixed(null)
		void window.review.threadReplies(session.repo.id, id).then((r) => {
			if (r.ok && comparisonIdRef.current === id) setSuggested({ reviewId: id, rows: r.value })
		})
	}, [session?.repo.id, comparison?.id, fixedKey, fixedTick]) // eslint-disable-line react-hooks/exhaustive-deps
	const suggestions = useMemo(
		() =>
			threadSuggestions(
				comparison && fixed?.reviewId === comparison.id ? fixed.rows : [],
				comparison && suggested?.reviewId === comparison.id ? suggested.rows : [],
			),
		[comparison, fixed, suggested],
	)
	const replyEdits = useRef(new Map<string, { text: string; resolve: boolean }>()) // your unsent edits of suggestions
	const editKey = (x: { threadId: string; newest: string }): string => `${comparison?.id}:${x.threadId}:${x.newest}`
	const suggest: SuggestHandlers | undefined =
		session && comparison?.pr
			? {
					get: (id) => suggestions.get(id),
					skip: async (x) => {
						const r = await window.review.skipThreadReply(session.repo.id, comparison.id, x.threadId, x.newest)
						if (!r.ok) return r.error.message
						replyEdits.current.delete(editKey(x))
						setFixedTick((t) => t + 1)
						return null
					},
					sent: (x, body) => {
						replyEdits.current.delete(editKey(x))
						// Emptied and only resolved counts as not sent, as for a drafted reply.
						if (x.reply?.textId && body) void window.review.aiReplySent(session.repo.id, x.reply.textId, x.text, body)
						setFixedTick((t) => t + 1)
					},
					patch: (f) => window.review.fixedPatch(session.repo.id, comparison.id, f.runId, f.findingId),
					edited: (x) => replyEdits.current.get(editKey(x)),
					keep: (x, text, resolve) => void replyEdits.current.set(editKey(x), { text, resolve }),
				}
			: undefined
	const replyToThread =
		session && comparison
			? async (threadId: string, body: string, resolve: boolean): Promise<string | null> => {
					const r = await window.review.replyToThread(session.repo.id, comparison.id, threadId, body, resolve)
					if (!r.ok) return r.error.message
					loadDiscussion(session.repo.id, comparison.id)
					return null
				}
			: undefined
	// The PR's conversation counts as one more thread for suggested replies (issue #398).
	const replyThreads = useMemo(() => {
		const c = current?.value ? conversationThread(current.value) : null
		return c ? [...threads, c] : threads
	}, [threads, current?.value])
	// The threads with a suggestion, in file order, and going through them one by one so none is forgotten (issue #373).
	const suggestedThreads = useMemo(() => {
		const order = new Map(files.map((f, i) => [f.key, i]))
		return replyThreads
			.filter((t) => suggestions.has(t.id))
			.sort(
				(a, b) =>
					(order.get(a.fileKey ?? '') ?? 1e9) - (order.get(b.fileKey ?? '') ?? 1e9) ||
					a.path.localeCompare(b.path) ||
					(a.placed?.startLine ?? a.originalLine ?? 0) - (b.placed?.startLine ?? b.originalLine ?? 0),
			)
	}, [replyThreads, suggestions, files])
	const [walk, setWalk] = useState<Array<string> | null>(null)
	const [walkDismissed, setWalkDismissed] = useState<Set<string>>(new Set()) // run ids you said "not now" for
	useEffect(() => setWalk(null), [comparison?.id])
	const openWalk = (): void => setWalk(suggestedThreads.map((t) => t.id))
	// Members the newest finished run didn't wait for: who is still reviewing, and the findings they added since the conclusion.
	const stillReviewing = (lastFinished?.team?.members ?? []).filter((m) => m.late && m.status === 'running').map((m) => m.role)
	const unreadLate = lateUnread(conclusion, lastFinished)
	// The newest finished run's checks of the bot threads, shown on each thread.
	const botChecks = useMemo(() => new Map((lastFinished?.botChecks ?? []).map((c) => [c.threadId, c])), [lastFinished])
	const concludeDisabled =
		askDisabled ??
		(activeRun
			? 'Wait for the AI review to finish. The conclusion builds on its findings.'
			: !lastFinished
				? 'Run the AI review first. The conclusion builds on its findings.'
				: null)
	const concludingHere = comparison && concluding?.reviewId === comparison.id ? concluding : null
	const conclude = async (question: string | null): Promise<boolean> => {
		if (!comparison || concludingRef.current === comparison.id) return false
		const reviewId = comparison.id
		concludingRef.current = reviewId
		setConcluding({ reviewId, kind: question === null ? 'writing' : 'asking', asked: question })
		setConclusionError(null)
		const r = await window.review.conclude(reviewId, question)
		if (concludingRef.current === reviewId) concludingRef.current = null
		setConcluding((c) => (c?.reviewId === reviewId ? null : c))
		if (comparisonIdRef.current !== reviewId) return true
		if (r.ok) setConclusion(r.value)
		else setConclusionError(r.error.message)
		return r.ok
	}
	// The Console's commands (issue #299) go through the same code as the buttons; the ones that change GitHub open their dialog.
	const openAt = (path: string, line: number | null): void => {
		if (comparison?.files.some((x) => x.key === path)) selectFile(path)
		else setOutside({ path, side: 'new', line, scrollTop: null, nonce: Date.now() })
	}
	const reviewerName =
		reviewer?.kind === 'team'
			? (aiSettings?.teams.find((t) => t.id === reviewer.teamId)?.name ?? null)
			: (reviewer?.selection.modelId ?? null)
	const consoleActions: ConsoleActions = {
		review: (scope) => startAi(scope === 'all' ? { kind: 'all' } : { kind: 'changed' }),
		estimate: async (scope) => {
			if (!comparison || !reviewer) return null
			const r = await window.review.estimateRun(comparison.id, reviewer, scope === 'all' ? { kind: 'all' } : { kind: 'changed' })
			return r.ok ? r.value : null
		},
		stop: () => {
			if (!activeRun) return 'No AI review is running.'
			void window.review.cancelAiReview(activeRun.id)
			return null
		},
		conclude: async (question) => {
			if (concludeDisabled) return { error: concludeDisabled }
			if (question !== null && !conclusion) return { error: 'There is no conclusion yet to ask about. Run “conclude” first.' }
			if (!comparison) return { error: 'No review is open.' }
			const reviewId = comparison.id
			const r = await window.review.conclude(reviewId, question)
			if (!r.ok) return { error: r.error.message }
			if (comparisonIdRef.current === reviewId) setConclusion(r.value)
			const last = [...r.value.messages].reverse().find((m) => m.role === 'ai')
			return last && !last.error ? { text: last.text } : { error: last?.text ?? 'No answer came back.' }
		},
		openFile: openAt,
		openFinding: (f) => openFinding(f),
		showRun: (id) => {
			setDrawerRun(id)
			setDrawerTab('run')
		},
		submit: (event) => {
			if (!comparison?.pr) return 'This review is not of a pull request, so there is nothing to submit on GitHub.'
			if (!github) return 'Connect GitHub in Settings first.'
			setPublishEvent(event)
			setPublishOpen(true)
			return null
		},
		resolve: () => {
			if (!comparison?.pr) return 'This review is not of a pull request.'
			if (!suggestedThreads.length) return 'The newest run found no thread fixed and suggested no replies.'
			openWalk()
			return null
		},
	}
	const toggleConclusion = (): void => {
		if (conclusionOpen) return setConclusionOpen(false)
		setConclusionOpen(true)
		setConclusionUnseen(false)
		if (!conclusion && !concludingHere && !concludeDisabled) void conclude(null)
	}
	// The file:line references in the explanation and the conclusion's messages, opened at the head commit once each is
	// shown (issue #289). Only the check's result is merged in, so it never undoes a newer answer that arrived meanwhile.
	const citationChecks = useRef(new Set<string>()) // text ids asked about in this window
	useEffect(() => {
		if (!comparison) return
		const reviewId = comparison.id
		const due = [explanation, ...(conclusion?.messages ?? [])].flatMap((t) =>
			t?.textId && !t.citations && !('error' in t && t.error) && !citationChecks.current.has(t.textId) ? [t.textId] : [],
		)
		for (const textId of due) {
			citationChecks.current.add(textId)
			void window.review.checkAiCitations(reviewId, textId).then((r) => {
				if (!r.ok || comparisonIdRef.current !== reviewId) return
				const e = r.value.explanation
				if (e?.textId === textId) setExplanation((x) => (x?.textId === textId ? { ...x, citations: e.citations } : x))
				const m = r.value.conclusion?.messages.find((x) => x.textId === textId)
				if (m)
					setConclusion((c) =>
						c ? { ...c, messages: c.messages.map((x) => (x.textId === textId ? { ...x, citations: m.citations } : x)) } : c,
					)
			})
		}
	}, [comparison?.id, explanation, conclusion]) // eslint-disable-line react-hooks/exhaustive-deps
	const changedPaths = useMemo(() => new Set((comparison?.files ?? []).map((f) => (f.newPath ?? f.oldPath) as string)), [comparison?.files])

	const askCode = async (anchor: Anchor, text: string, questionId: string | null): Promise<string | null> => {
		if (!comparison) return 'No comparison is open.'
		const id = questionId ?? `new:${Date.now()}`
		const mine: CodeMessage = { id: `${id}:q`, role: 'you', text, at: new Date().toISOString() }
		setQuestions((qs) =>
			questionId
				? qs.map((q) => (q.id === questionId ? { ...q, messages: [...q.messages, mine] } : q))
				: [...qs, { id, anchor, messages: [mine] }],
		)
		setAsking((s) => new Set([...s, id, ...(questionId ? [] : ['new'])]))
		const reviewId = comparison.id
		const r = await window.review.askCode(reviewId, anchor, text, questionId)
		if (comparisonIdRef.current !== reviewId) return null
		setAsking((s) => new Set([...s].filter((x) => x !== id && x !== 'new')))
		if (!r.ok) {
			// Nothing was saved. A follow-up goes back to its box (which keeps the text); a first question stays on screen,
			// with why, so its text is not lost.
			const why: CodeMessage = {
				id: `${id}:e`,
				role: 'ai',
				text: `Not sent: ${r.error.message}`,
				at: new Date().toISOString(),
				error: true,
			}
			setQuestions((qs) =>
				qs.map((q) =>
					q.id !== id
						? q
						: questionId
							? { ...q, messages: q.messages.filter((m) => m !== mine) }
							: { ...q, messages: [...q.messages, why] },
				),
			)
			return r.error.message
		}
		// The saved list, plus first questions that are still on their way or were not sent.
		setQuestions((qs) => [...qs.filter((q) => q.id.startsWith('new:') && q.id !== id), ...r.value])
		return null
	}
	const deleteQuestion = async (id: string): Promise<void> => {
		if (!comparison) return
		if (id.startsWith('new:')) return setQuestions((qs) => qs.filter((q) => q.id !== id)) // never saved
		const r = await window.review.deleteCodeQuestion(comparison.id, id)
		if (r.ok && comparisonIdRef.current === comparison.id) setQuestions((qs) => [...qs.filter((q) => q.id.startsWith('new:')), ...r.value])
	}

	// A finding a comment was made from, for Ask AI in that comment's card. Like the Findings tab, a question waits for
	// its run to finish.
	const findingFor = (
		id: string,
	): { finding: Finding; disabled: string | null; who: (memberId: string | null, model: string) => string } | null => {
		for (const r of aiRuns) {
			const f = r.findings.find((x) => x.id === id)
			if (f)
				return {
					finding: f,
					disabled: r.status === 'running' ? 'Wait for the run to finish before asking.' : null,
					who: (memberId, model) => r.team?.members.find((m) => m.id === memberId)?.role ?? model,
				}
		}
		return null
	}

	const askFinding = async (f: Finding, question: string): Promise<string | null> => {
		if (!comparison) return 'No comparison is open.'
		const r = await window.review.askFinding(comparison.id, f.id, question)
		if (!r.ok) return r.error.message
		if (comparisonIdRef.current === r.value.reviewId) setAiRuns((runs) => runs.map((x) => (x.id === r.value.id ? r.value : x)))
		return null
	}

	const verifyFinding = (f: Finding): Promise<string | null> => onFinding((id) => window.review.verifyFinding(id, f.id))
	const writeFindingTest = (f: Finding): Promise<string | null> => onFinding((id) => window.review.writeFindingTest(id, f.id))
	const checkFixed = (run: AiRun, g: GoneFinding): Promise<string | null> =>
		onFinding((id) => window.review.checkFixed(id, run.id, g.finding.id))
	const onFinding = async (call: (comparisonId: string) => Promise<Result<AiRun>>): Promise<string | null> => {
		if (!comparison) return 'No comparison is open.'
		const r = await call(comparison.id)
		if (!r.ok) return r.error.message
		if (comparisonIdRef.current === r.value.reviewId) setAiRuns((runs) => runs.map((x) => (x.id === r.value.id ? r.value : x)))
		return null
	}

	// From a draft or comment made from a finding: show that finding in the Findings tab. Asking about it happens in the card.
	const showFinding = (findingId: string): void => {
		const f = aiRuns.flatMap((r) => r.findings).find((x) => x.id === findingId)
		if (!f) return
		setRightTab('findings')
		if (wide || sidePanel !== 'open') {
			setFocusMode('off')
			setSidePanel('open')
		}
		setSelectedFinding(f)
	}

	const file = comparison?.files.find((f) => f.key === selected) ?? null

	// Go to definition and find uses. The center shows a changed file's diff, or a file outside the change read-only;
	// each jump records where you were, for back (⌘[ / Alt+←) and forward (⌘] / Alt+→).
	// A diff place keeps the line a jump marked there, so the same context is shown when you come back.
	type Place = { kind: 'diff'; fileKey: string; scrollTop: number; mark: Anchor | null } | ({ kind: 'file' } & Omit<OutsideFile, 'nonce'>)
	const [outside, setOutside] = useState<OutsideFile | null>(null)
	const [symbolPop, setSymbolPop] = useState<SymbolPop | null>(null)
	const placeRef = useRef<(() => number) | null>(null)
	const history = useRef<{ back: Array<Place>; forward: Array<Place> }>({ back: [], forward: [] })
	const lookupGen = useRef(0)
	// What each changed file reaches (issue #466), once per snapshot. A partial clone answers null until a run on this
	// commit has read every file, so it is asked again after one.
	const [reach, setReach] = useState<{ reviewId: string; value: Record<string, FileReach> } | null>(null)
	const [reachAt, setReachAt] = useState<{ fileKey: string; x: number; y: number } | null>(null)
	const searched = aiRuns.some((r) => r.status !== 'running' && r.headSha === comparison?.headSha && r.coverage.related)
	useEffect(() => {
		if (!comparison) return
		const id = comparison.id
		void window.review.loadReach(id).then((r) => {
			// Shown nowhere when it fails: an empty header doesn't claim the file reaches nothing.
			if (!r.ok) return console.warn('What the change reaches could not be searched:', r.error.message)
			if (r.value && comparisonIdRef.current === id) setReach({ reviewId: id, value: r.value })
		})
	}, [comparison?.id, searched]) // eslint-disable-line react-hooks/exhaustive-deps
	const fileReach = (reach && reach.reviewId === comparison?.id && selected && reach.value[selected]) || null
	const closeReach = useCallback(() => setReachAt(null), [])
	useEffect(() => {
		setOutside(null)
		setSymbolPop(null)
		setReachAt(null)
		history.current = { back: [], forward: [] }
	}, [comparison?.id])
	const here = (): Place | null => {
		const scrollTop = placeRef.current?.() ?? 0
		if (outside) return { kind: 'file', path: outside.path, side: outside.side, line: outside.line, scrollTop }
		const mark = reveal?.mark && reveal.fileKey === selected ? reveal.anchor : null
		return selected ? { kind: 'diff', fileKey: selected, scrollTop, mark } : null
	}
	const goTo = (p: Place): void => {
		if (p.kind === 'file') return setOutside({ ...p, nonce: Date.now() })
		selectFile(p.fileKey)
		setReveal({ fileKey: p.fileKey, itemId: null, anchor: p.mark, mark: !!p.mark, nonce: Date.now(), scrollTop: p.scrollTop })
	}
	const travel = (dir: 'back' | 'forward'): void => {
		const h = history.current
		const [from, to] = dir === 'back' ? [h.back, h.forward] : [h.forward, h.back]
		const next = from.pop()
		if (!next) return
		const cur = here()
		if (cur) to.push(cur)
		setSymbolPop(null)
		goTo(next)
	}
	const travelRef = useRef(travel)
	travelRef.current = travel
	// `whole`: a module's file, opened at its top with no line marked.
	const jumpTo = (hit: SymbolHit, side: Side, whole = false): void => {
		if (!comparison) return
		setSymbolPop(null)
		setReachAt(null)
		const cur = here()
		if (cur) history.current = { back: [...history.current.back.slice(-99), cur], forward: [] }
		if (!hit.fileKey) return setOutside({ path: hit.path, side, line: whole ? null : hit.line, scrollTop: null, nonce: Date.now() })
		const f = comparison.files.find((x) => x.key === hit.fileKey)
		selectFile(hit.fileKey)
		setSelectedFinding(null)
		setReveal({
			fileKey: hit.fileKey,
			itemId: null,
			nonce: Date.now(),
			mark: !whole,
			anchor: whole
				? null
				: {
						repoId: comparison.repoId,
						baseSha: comparison.baseSha,
						headSha: comparison.headSha,
						fileKey: hit.fileKey,
						oldPath: f?.oldPath ?? null,
						newPath: f?.newPath ?? null,
						side,
						startLine: hit.line,
						endLine: hit.line,
						excerpt: '',
					},
		})
	}
	// A file a finding's text refers to: a changed file in its diff, any other read-only. Back returns to the finding.
	const openRef = (t: RefTarget, line: number | null): void => {
		if (!comparison) return
		const cur = here()
		if (cur) history.current = { back: [...history.current.back.slice(-99), cur], forward: [] }
		if (!t.fileKey) return setOutside({ path: t.path, side: t.side, line, scrollTop: null, nonce: Date.now() })
		const f = comparison.files.find((x) => x.key === t.fileKey)
		selectFile(t.fileKey)
		setReveal({
			fileKey: t.fileKey,
			itemId: null,
			nonce: Date.now(),
			mark: line !== null,
			anchor:
				line === null
					? null
					: {
							repoId: comparison.repoId,
							baseSha: comparison.baseSha,
							headSha: comparison.headSha,
							fileKey: t.fileKey,
							oldPath: f?.oldPath ?? null,
							newPath: f?.newPath ?? null,
							side: t.side,
							startLine: line,
							endLine: line,
							excerpt: '',
						},
		})
	}
	const lookup = async (r: SymbolRequest): Promise<void> => {
		if (!comparison) return
		const gen = ++lookupGen.current
		setSymbolPop({ ...r, state: 'loading' })
		const res =
			r.kind === 'definition' && r.module
				? await window.review.lookupImport(comparison.id, r.side, r.from.path, r.module)
				: await window.review.lookupSymbol(comparison.id, r.name, r.side, r.kind, r.from.path, r.from.line)
		if (gen !== lookupGen.current) return
		if (!res.ok) return setSymbolPop({ ...r, state: 'error', message: res.error.message })
		if (r.kind === 'uses') return setSymbolPop({ ...r, state: 'done', value: res.value })
		// A module in an import: its file opens; several places it could be are listed, nearest first.
		if (res.value.by === 'module') {
			const files = byProximity(res.value.hits, r.from)
			if (files.length === 1) return jumpTo(files[0], r.side, true)
			return setSymbolPop({ ...r, state: 'done', value: { ...res.value, hits: files } })
		}
		const hits = byProximity(res.value.hits, r.from)
		// A definition in the clicked file shadows same-named ones elsewhere; one candidate opens directly.
		const local = hits.filter((h) => h.path === r.from.path)
		const only = local.length === 1 ? local[0] : hits.length === 1 ? hits[0] : null
		// ⌘/Ctrl-click on the name where it is defined: there is nowhere to go, so show its uses instead.
		if (only && only.path === r.from.path && only.line === r.from.line) return void lookup({ ...r, kind: 'uses' })
		if (only) return jumpTo(only, r.side)
		setSymbolPop({ ...r, state: 'done', value: { ...res.value, hits } })
	}
	const closeSymbolPop = useCallback(() => {
		lookupGen.current++
		setSymbolPop(null)
	}, [])
	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			if (document.querySelector('.modal') || isTyping(document.activeElement)) return
			const back = isKey(e, 'back')
			const fwd = isKey(e, 'forward')
			if (!back && !fwd) return
			e.preventDefault()
			travelRef.current(back ? 'back' : 'forward')
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [])
	const fileComments = useMemo(() => review?.comments.filter((c) => c.anchor.fileKey === selected) ?? [], [review?.comments, selected])
	const fileDrafts = useMemo(() => review?.drafts.filter((d) => d.anchor.fileKey === selected) ?? [], [review?.drafts, selected])
	const fileQuestions = useMemo(() => questions.filter((q) => q.anchor.fileKey === selected), [questions, selected])
	// Where each comment stands on GitHub (PR reviews only): its published copy, whether a later edit is still unsent, and
	// the thread it started, whose replies show on the comment instead of in a second card.
	const published = useMemo(() => {
		const m = new Map<string, PostedState>()
		if (!comparison?.pr) return m
		for (const c of fileComments) {
			const pub = review?.publication?.comments[c.id]
			const url = pub?.url ?? c.carried?.published?.url ?? null
			// A reply (issue #373) sits in someone's thread, which shows it once GitHub has it.
			const answered = c.replyTo ? fileThreads.find((t) => t.id === c.replyTo) : undefined
			m.set(c.id, {
				url,
				edited: !!pub && pub.body !== c.body,
				thread: url || pub ? (c.replyTo ? null : ownThread(fileThreads, ownIds(c.id))) : null,
				inThread: !!pub && !(pub.body !== c.body) && !!answered?.comments.some((x) => x.id === pub.githubId),
			})
		}
		return m
	}, [comparison?.pr, fileComments, fileThreads, review?.publication]) // eslint-disable-line react-hooks/exhaustive-deps

	// Settings › Reviewing › Step through commits: a commit picker on pull request and branch reviews. Off: none of this
	// reads anything, and the review shows all its changes as always.
	const [reviewing, setReviewing] = useState<ReviewingPrefs>({ stepCommits: false, offerWalk: false, autoConclusion: true })
	useEffect(() => {
		void window.review.reviewing().then((r) => r.ok && setReviewing(r.value))
		return window.review.onReviewingChanged(setReviewing)
	}, [])
	// Leaving a review: its runs still going move to the sidebar. Opening one: its entries leave it, you're looking at them.
	const shownRef = useRef<{ id: string | null; name: string; runs: Array<AiRun> }>({ id: null, name: '', runs: [] })
	useEffect(() => {
		const was = shownRef.current
		const id = away ? null : (comparison?.id ?? null)
		if (was.id !== id) updateElsewhere((list) => leftReview(list, was.runs, was.name).filter((e) => e.run.reviewId !== id))
		shownRef.current = { id, name: reviewName(review ?? undefined), runs: aiRuns }
	}, [comparison?.id, away, aiRuns, review, updateElsewhere])
	// Settings › Reviewing › Write the conclusion after each AI review: when a run finishes on the review on screen and no
	// other run is still going, the conclusion is written and shown in place of the code. A run of yours that finished
	// while another review was on screen gets it when you open its review; any other run that finished earlier gets none,
	// so nothing is spent unseen.
	const concludedRunRef = useRef<{ reviewId: string | null; runId: string | null }>({ reviewId: null, runId: null })
	useEffect(() => {
		const reviewId = comparison?.id ?? null
		const runId = lastFinished?.id ?? null
		const seen = concludedRunRef.current
		if (seen.reviewId !== reviewId) {
			concludedRunRef.current = { reviewId, runId } // just opened: what already finished is not new, unless it finished away
			if (activeRun || !runId || !finishedAwayRef.current.delete(runId)) return
		} else if (activeRun || !runId || runId === seen.runId) return
		concludedRunRef.current = { reviewId, runId }
		if (!reviewing.autoConclusion || concludeDisabled || conclusion?.runId === runId) return
		void conclude(null).then((ok) => {
			if (!ok || comparisonIdRef.current !== reviewId || conclusionOpenRef.current) return
			setConclusionUnseen(true)
			announce('Conclusion ready. Open it with the Conclusion button.', 'result')
		})
	}, [comparison?.id, lastFinished?.id, activeRun?.id]) // eslint-disable-line react-hooks/exhaustive-deps
	const stepCommits = reviewing.stepCommits
	// The walkthrough: commit by commit, file by file, asking before each next commit. It ends when you leave the commits
	// for all the changes. The offer to start one is made once per review this session.
	const [walking, setWalking] = useState(false)
	const [walkAi, setWalkAi] = useState<WalkAi | null>(null)
	const [walkOffered, setWalkOffered] = useState<ReadonlySet<string>>(new Set())
	const steppable = stepCommits && !!comparison && comparison.target?.kind !== 'commits'
	const [commitList, setCommitList] = useState<CommitList | null>(null)
	const [commitListError, setCommitListError] = useState<string | null>(null)
	const [openCommit, setOpenCommit] = useState<CommitData | null>(null)
	const [commitLoading, setCommitLoading] = useState<string | null>(null) // the commit being opened
	const [seenCommits, setSeenCommits] = useState<ReadonlySet<string>>(new Set()) // "review id:sha", this session
	const commitGen = useRef(0)
	useEffect(() => {
		commitGen.current++
		setOpenCommit(null)
		setCommitLoading(null)
		setCommitList(null)
		setCommitListError(null)
		setWalking(false)
		if (!steppable || !comparison) return
		const id = comparison.id
		void window.review.commitList(id).then((r) => {
			if (comparisonIdRef.current !== id) return
			if (r.ok) setCommitList(r.value)
			else setCommitListError(r.error.message)
		})
	}, [steppable, comparison?.id]) // eslint-disable-line react-hooks/exhaustive-deps
	const commitsHere = commitList && commitList.reviewId === comparison?.id ? commitList.commits : []
	const commitIndex = openCommit ? commitsHere.findIndex((x) => x.sha === openCommit.entry.sha) : -1
	const commitRuns = useCommitRuns(
		steppable && comparison ? comparison.id : null,
		steppable && comparison ? targetKey(targetOf(comparison)) : null,
		clearedAt, // findings cleared: the commits' reviews went too
	)
	const commitChecks = useCommitChecks(steppable && comparison ? comparison.id : null, loaded?.review.commitChecks, commitsHere)
	/** Shows one commit on its own, or all the review's changes for null. */
	const showCommit = async (sha: string | null): Promise<void> => {
		const gen = ++commitGen.current
		if (!sha || !comparison) {
			setOpenCommit(null)
			setCommitLoading(null)
			setWalking(false)
			return
		}
		setCommitLoading(sha)
		const id = comparison.id
		const r = await window.review.openCommit(id, sha)
		if (gen !== commitGen.current || comparisonIdRef.current !== id) return
		setCommitLoading(null)
		if (!r.ok) return setNotice(`Could not open commit ${sha.slice(0, 7)}: ${r.error.message}`)
		setConclusionOpen(false)
		setOutside(null)
		setOpenCommit(r.value)
		setSeenCommits((s) => new Set(s).add(`${id}:${sha}`))
	}
	/**
	 * Shows the review's fixup! commits on their own or folded again (issue #276), staying on the open commit: the
	 * commit a folded step stands for, or the step a commit now folds into.
	 */
	const separateFixups = async (separate: boolean): Promise<void> => {
		if (!comparison) return
		const id = comparison.id
		const r = await window.review.separateFixups(id, separate)
		if (comparisonIdRef.current !== id) return
		if (!r.ok) return setNotice(`Could not ${separate ? 'unfold' : 'fold'} the fixups: ${r.error.message}`)
		setCommitList(r.value)
		const was = openCommit?.entry
		if (!was) return
		const real = new Set(was.folded ? [was.folded.original, ...was.folded.fixups.map((f) => f.sha)] : [was.sha])
		const step =
			r.value.commits.find((x) => real.has(x.sha)) ??
			r.value.commits.find((x) => x.folded && (real.has(x.folded.original) || x.folded.fixups.some((f) => real.has(f.sha))))
		void showCommit(step?.sha ?? null)
	}
	/**
	 * `ai`: an AI review commit by commit (from Run AI review): the AI reviews each commit as the walkthrough reaches
	 * it, with the reviewer chosen there, and moving on waits for it. Null: a walkthrough without the AI.
	 */
	const startWalk = (ai: WalkAi | null, from = 0): void => {
		if (!comparison || !commitsHere[from]) return
		setWalkOffered((s) => new Set(s).add(comparison.id))
		if (ai) setRightTab('comments')
		void showCommit(commitsHere[from].sha).then(() => {
			setWalking(true)
			setWalkAi(ai)
		})
	}
	// A commit the AI walkthrough reaches is reviewed once, by itself; one that already has a review keeps it.
	const autoReviewed = useRef(new Set<string>())
	useEffect(() => {
		if (!walking || !walkAi || !openCommit || !comparison || !commitRuns.loaded) return
		const sha = openCommit.entry.sha
		const key = `${comparison.id}:${sha}`
		// A review from any snapshot of this pull request or branch holds; one that failed or was stopped doesn't.
		const reviewed = commitRuns.runs[sha]?.some((r) => r.status !== 'failed' && r.status !== 'cancelled')
		if (autoReviewed.current.has(key) || reviewed) return
		autoReviewed.current.add(key)
		void commitRuns.start(sha, walkAi.choice, walkAi.overBudget)
	}, [walking, walkAi, openCommit?.entry.sha, commitRuns.loaded]) // eslint-disable-line react-hooks/exhaustive-deps
	// Run AI review › Commit by commit asks first, in a modal, before the walkthrough starts.
	const [askCommits, setAskCommits] = useState<(WalkAi & { since: { sha: string; label: string; index: number } | null }) | null>(null)
	/**
	 * Opens that question, knowing where you last left the commits: your last review on GitHub, or an earlier snapshot
	 * you opened here, whichever reaches furthest along them (a head is often a merge, so git says what it contains).
	 */
	const askCommitByCommit = async (ai: WalkAi): Promise<void> => {
		if (!comparison) return
		const id = comparison.id
		const day = (at: string): string => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })
		const tips = [
			...(current?.value?.mine?.commit ? [{ sha: current.value.mine.commit, label: 'your last review on GitHub' }] : []),
			...snapshotsForTarget
				.filter((x) => x.id !== id && x.headSha !== comparison.headSha)
				.map((x) => ({ sha: x.headSha, label: `the snapshot you opened on ${day(x.updatedAt)}` })),
		]
		const r = tips.length
			? await window.review.reviewedUpTo(
					id,
					tips.map((t) => t.sha),
				)
			: null
		if (comparisonIdRef.current !== id) return
		const since = r?.ok ? lastReviewed(tips.map((t, i) => ({ ...t, index: r.value[i] }))) : null
		setAskCommits({ ...ai, since })
	}
	// After the last commit: every note is checked against the final code, and those that still hold become the
	// review's findings (a run of its own, which arrives like any other); then the review shows all its changes.
	const [finishing, setFinishing] = useState(false)
	const finishWalk = async (): Promise<void> => {
		if (!walkAi || !comparison) return void showCommit(null)
		const id = comparison.id
		setFinishing(true)
		setAiError(null)
		let r: Result<AiRun>
		try {
			r = await window.review.finishCommitReview(id)
		} catch (e) {
			// e.g. a window newer than the app behind it; never leave the walk saying it is still checking
			r = { ok: false, error: { code: 'ai-unavailable', message: e instanceof Error ? e.message : String(e) } }
		}
		setFinishing(false)
		if (comparisonIdRef.current !== id) return
		if (!r.ok) return setNotice(`The notes could not be checked: ${r.error.message}`)
		setAiRuns((runs) => (runs.some((x) => x.id === r.value.id) ? runs : [...runs, r.value]))
		const b = r.value.byCommit
		setNotice(
			b
				? `${r.value.findings.length} finding${r.value.findings.length === 1 ? '' : 's'} from ${b.commits} commit${b.commits === 1 ? '' : 's'}. ${b.dropped.length} note${b.dropped.length === 1 ? ' was' : 's were'} dropped because later commits fixed or removed what ${b.dropped.length === 1 ? 'it was' : 'they were'} about.`
				: null,
		)
		await showCommit(null)
		setRightTab('findings')
	}
	// Comments in your pending GitHub review of this snapshot, waiting to be submitted.
	const pendingHere = pendingReview && pendingReview.reviewId === comparison?.id && pendingReview.comments > 0 ? pendingReview : null
	const offerWalk =
		reviewing.offerWalk &&
		steppable &&
		view === 'review' &&
		commitsHere.length >= 2 &&
		!openCommit &&
		!walking &&
		!!comparison &&
		!walkOffered.has(comparison.id)
	const stepCommit = (dir: 1 | -1): void => {
		if (!commitsHere.length) return
		const i = openCommit ? commitIndex : -1
		const next = i + dir
		if (next < -1 || next >= commitsHere.length) return
		void showCommit(next === -1 ? null : commitsHere[next].sha)
	}
	const stepRef = useRef(stepCommit)
	stepRef.current = stepCommit
	const steppableRef = useRef(false)
	steppableRef.current = steppable && view === 'review'
	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			if (!steppableRef.current || document.querySelector('.modal') || isTyping(document.activeElement)) return
			const dir = isKey(e, 'commitNext') ? 1 : isKey(e, 'commitPrev') ? -1 : 0
			if (!dir) return
			e.preventDefault()
			stepRef.current(dir)
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [])
	// v marks the open file as viewed, like its box; Shift+J and Shift+K open the next and previous file, in the
	// sidebar's order (issue #369), among the files it lists. Only on the whole change: a commit's own view has its own
	// files and no viewed boxes.
	const fileKeysRef = useRef<{ toggle: () => void; step: (dir: 1 | -1) => void } | null>(null)
	fileKeysRef.current =
		view === 'review' && !openCommit && files.length
			? {
					toggle: () =>
						selected && files.some((x) => x.key === selected) && change((r) => ops.setViewed(r, selected, !viewed.has(selected))),
					step: (dir) => {
						const next = stepFile(files, selected, dir, shownFiles)
						if (next) selectFile(next.key)
					},
				}
			: null
	// The open file's place in the same order, for its header's "File 3 of 12" and Next file button (issue #371).
	const filePlace = (key: string): { index: number; total: number; next: string | null; onNext(): void } | undefined => {
		const at = files.findIndex((x) => x.key === key)
		if (at < 0) return undefined
		const next = stepFile(files, key, 1, shownFiles)
		return { index: at + 1, total: files.length, next: next ? displayPath(next) : null, onNext: () => next && selectFile(next.key) }
	}
	useEffect(() => {
		// Space marks the open file too when nothing has focus (say after Shift+J), or you are in the Changed files
		// pane: your last click was there or focus is, and no control has focus (a focused row has already marked its
		// own file). Once you click into the code, Space scrolls it as before.
		let inFiles = false
		const onPointer = (e: PointerEvent): void => {
			inFiles = e.target instanceof Element && !!e.target.closest('[data-pane="Changed files"]')
		}
		const onKey = (e: KeyboardEvent): void => {
			const keys = fileKeysRef.current
			const at = document.activeElement
			if (!keys || e.defaultPrevented || document.querySelector('.modal') || isTyping(at)) return
			const space =
				e.key === ' ' &&
				!e.metaKey &&
				!e.ctrlKey &&
				!e.altKey &&
				(!at || at === document.body || inFiles || !!at.closest('[data-pane="Changed files"]')) &&
				!(at instanceof HTMLElement && at !== document.body && at.matches('input, button, select, a[href], summary'))
			if (space || isKey(e, 'fileViewed')) keys.toggle()
			else if (isKey(e, 'fileNext')) keys.step(1)
			else if (isKey(e, 'filePrev')) keys.step(-1)
			else return
			e.preventDefault()
		}
		window.addEventListener('pointerdown', onPointer, true)
		window.addEventListener('keydown', onKey)
		return () => {
			window.removeEventListener('pointerdown', onPointer, true)
			window.removeEventListener('keydown', onKey)
		}
	}, [])
	// The conclusion, a file outside the change and a finding's place are views of the whole review.
	useEffect(() => {
		if (conclusionOpen || outside) void showCommit(null)
	}, [conclusionOpen, outside]) // eslint-disable-line react-hooks/exhaustive-deps

	const draftHandlers: DraftHandlers = {
		start: (a) => {
			if (!review) return
			const res = ops.startDraft(review, a, activeDraftId)
			change(() => res.review)
			setActiveDraftId(res.id)
		},
		startWith: (a, body) => {
			if (!review) return
			const res = ops.startDraft(review, a, activeDraftId)
			change(() => ops.updateDraft(res.review, res.id, { body }))
			setActiveDraftId(res.id)
		},
		update: (id, patch) => change((r) => ops.updateDraft(r, id, patch)),
		activate: (id) => {
			const cur = review?.drafts.find((d) => d.id === activeDraftId)
			if (cur && cur.id !== id && ops.isBlank(cur)) change((r) => ops.discardDraft(r, cur.id))
			setActiveDraftId(id)
		},
		submit: (id) => {
			change((r) => ops.submitDraft(r, id))
			setActiveDraftId(null)
		},
		discard: (id) => {
			change((r) => ops.discardDraft(r, id))
			if (id === activeDraftId) setActiveDraftId(null)
		},
		edit: (cid) => {
			if (!review) return
			const res = ops.editComment(review, cid)
			if (!res.id) return
			change(() => res.review)
			setActiveDraftId(res.id)
		},
		remove: (cid) => {
			if (!window.confirm('Delete this comment?')) return
			change((r) => ops.deleteComment(r, cid))
		},
		showFinding,
	}

	// A pending review this app started, from the local record (no GitHub read); the Publish dialog corrects it.
	useEffect(() => {
		const r = reviewRef.current
		const p = r?.pr ? r.publication?.reviews.find((x) => x.state === 'pending') : undefined
		const comments = p ? Object.values(r!.publication!.comments).filter((c) => c.reviewId === p.id).length : 0
		setPendingReview(p && comments ? { reviewId: r!.id, comments, url: p.url } : null)
	}, [comparison?.id])

	// Short on screen; when it was saved, or why it failed, is in the tooltip.
	const unsent = review ? ops.unsentComments(review) : 0
	const saveLabel =
		save.kind === 'saving' ? 'Saving…' : save.kind === 'dirty' ? 'Unsaved' : save.kind === 'error' ? 'Save failed' : review ? 'Saved' : ''
	const savedAt = save.kind === 'saved' ? save.at! : (review?.updatedAt ?? null)
	const saveTitle =
		save.kind === 'error'
			? `Save failed: ${save.message}\nClick to try again.`
			: `${savedAt && save.kind !== 'dirty' && save.kind !== 'saving' ? `Saved on this computer ${new Date(savedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}.\n` : ''}Edits save automatically; click to save now. Nothing is sent to GitHub until you publish.`

	const snapshotsForTarget: Array<ReviewSummary> = useMemo(() => {
		if (!comparison || !session) return []
		const key = targetKey(targetOf(comparison))
		return session.reviews.filter((r) => targetKey(targetOf(r)) === key)
	}, [comparison, session])

	const aiAt = comparison ? aiReviewElsewhere(snapshotsForTarget, comparison.id, aiRuns) : null
	const aiElsewhere = aiAt && <AiReviewElsewhere at={aiAt} onOpen={(id) => void chooseSnapshot(id)} />

	// Focus mode only acts on a review; Browse, Home and the other pages keep the sidebar.
	const inReview = view === 'review' && !home && !page && !!comparison
	const focusing = focus && inReview // only the code, full screen
	const widening = wide && inReview // no changed files or side panel (focus mode included)
	const filesShown = shown(filesPanel, widening)
	const sideShown = shown(sidePanel, widening)
	// Focus mode hides the top bar with its layout buttons. As in a browser's full screen, entering it says how to leave
	// for a few seconds, and the way out shows when the pointer reaches the top edge (or the open Run drawer's header).
	const focusExit = focusing && (
		<button className="btn small ai focus-exit" onClick={layout.focus} title="Bring back the bars and panels">
			{ICONS.focus}
			Exit focus
			{keyLabel('focusMode') && <kbd>{keyLabel('focusMode')}</kbd>}
		</button>
	)
	// And it takes the window full screen, as the OS does it; leaving full screen some other way ends focus mode.
	useEffect(() => void window.review.focusFullScreen(focusing), [focusing])
	useEffect(() => window.review.onFocusFullScreenLeft(() => setFocusMode('off')), []) // eslint-disable-line react-hooks/exhaustive-deps
	const [focusNotice, setFocusNotice] = useState(false)
	useEffect(() => {
		setFocusNotice(focusing)
		if (!focusing) return
		const t = setTimeout(() => setFocusNotice(false), FOCUS_NOTICE_MS)
		return () => clearTimeout(t)
	}, [focusing])

	return (
		<MentionProvider value={mentions}>
			<div className={`app${focusing ? ' focusing' : ''}`}>
				{focusing && <div className="focus-reveal">{focusExit}</div>}
				{focusNotice && (
					<div className="focus-notice" role="status">
						Press {keyLabel('browse') || 'Esc'}
						{keyLabel('focusMode') ? ` or ${keyLabel('focusMode')}` : ''} to exit focus
					</div>
				)}
				{!focusing && (
					<Sidebar
						collapsed={sidebar === 'collapsed'}
						tabs={tabs}
						activeId={session?.repo.id ?? null}
						page={page}
						homeCount={homeInbox ? homeCount(homeInbox.prs) : 0}
						github={github}
						githubText={githubStatusText(github)}
						error={tabError}
						extensionHint={linked === 'no' ? EXTENSION_URLS : null}
						runs={elsewhere}
						onOpenRun={(run) => void openRunReview(run)}
						onDismissRun={(id) => updateElsewhere((list) => list.filter((e) => e.run.id !== id))}
						onToggle={() => setSidebar(sidebar === 'collapsed' ? 'expanded' : 'collapsed')}
						onHome={() => setHome(true)}
						onOutcomes={() => setPage('outcomes')}
						onSelect={(id) => {
							setHome(false)
							void switchRepo(id)
						}}
						onClose={(id) => void closeTab(id)}
						onOpen={() => void openRepo()}
						onGitHub={() => openSettings('github')}
						onSettings={() => openSettings()}
						onFeedback={() => setFeedbackOpen(true)}
						onDismissError={() => setTabError(null)}
					/>
				)}
				<div className="app-main">
					{!focusing && (
						<FinishedRuns
							runs={finishedElsewhere(elsewhere, endedDismissed)}
							onOpen={(run) => void openRunReview(run)}
							onDismiss={() => setEndedDismissed(new Set(elsewhere.filter((e) => e.run.status !== 'running').map((e) => e.run.id)))}
						/>
					)}
					{cloning && (
						<div className="notice link-notice" role="status">
							<span>
								<span className="spinner" aria-hidden /> Cloning {cloning}… The first time can take a few minutes for a large repository.
							</span>
						</div>
					)}
					{linkWaiting && (
						<div className="notice link-notice" role="status">
							<span>
								{linkWaiting.note ? `${linkWaiting.note} ` : ''}To review {linkWaiting.link.repo}#{linkWaiting.link.number}, open your clone
								of {linkWaiting.link.repo}, or let the app clone it.
							</span>
							<button className="btn small" onClick={() => void openLinkClone(linkWaiting.link)}>
								Open clone…
							</button>
							<button
								className="btn small"
								onClick={() => void openAppClone(linkWaiting.link)}
								title="The app keeps its own partial clone in its data folder: file contents download as they are read. The first time can take a few minutes for a large repository. A clone you open yourself is used instead whenever there is one."
							>
								Clone for me
							</button>
							<button className="btn small ghost" onClick={() => setLinkWaiting(null)} aria-label="Dismiss">
								✕
							</button>
						</div>
					)}
					{!home && (
						<>
							<header className="header">
								<div className="hctx">
									{!repo && (
										<button className="btn repo-btn" onClick={() => void openRepo()}>
											<span className="ellipsis">Open repository</span>
										</button>
									)}
									{repo && session && browser && (
										<>
											<div className="seg view-switch" role="tablist" aria-label="Workspace">
												<button
													role="tab"
													aria-selected={view === 'browse'}
													className={view === 'browse' ? 'on' : ''}
													onClick={() => void backToBrowser()}
													title={keyLabel('browse') ? `Back to Browse (${keyLabel('browse')})` : undefined}
												>
													Browse
												</button>
												<button
													role="tab"
													aria-selected={view === 'review'}
													className={view === 'review' ? 'on' : ''}
													disabled={!comparison}
													onClick={() => setView('review')}
													title={comparison ? undefined : 'Open a review from the browser first'}
												>
													Review
												</button>
											</div>
											{view === 'browse' && (
												<span
													className="hfield shrink checked-out"
													title={`Checked out: ${repo.branch ?? 'detached HEAD'}. Opening a review never changes it.`}
												>
													<span className="muted">Checked out</span>
													<span className="mono ellipsis">
														{repo.branch ?? `detached HEAD${repo.headSha ? ` @ ${short(repo.headSha)}` : ''}`}
													</span>
												</span>
											)}
										</>
									)}
								</div>
								<div className="hactions">
									{session && (
										<button
											className="btn ghost icon"
											onClick={() => setPaletteOpen(true)}
											title={`Go to a pull request or branch${keyLabel('quickOpen') ? ` (${keyLabel('quickOpen')})` : ''}`}
											aria-label="Go to"
										>
											<svg
												width="15"
												height="15"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												strokeWidth="2"
												strokeLinecap="round"
												aria-hidden="true"
											>
												<circle cx="11" cy="11" r="7" />
												<path d="m20 20-3.5-3.5" />
											</svg>
										</button>
									)}
									{view === 'review' && comparison && review && (
										<div className="hgroup ai-group">
											<ModelPicker
												settings={aiSettings}
												selection={aiSelection}
												disabled={activeRun !== null}
												onSelect={(sel) => void selectModel(sel)}
												onSelectTeam={(id) => void selectTeam(id)}
												onManage={(team) => openSettings(team === 'new' ? 'team-new' : team ? `team:${team}` : 'teams')}
											/>
											{reviewer && (
												<AiRunControl
													settings={aiSettings}
													reviewer={reviewer}
													activeRun={activeRun}
													currentFile={file}
													fileCount={comparison.files.length}
													unviewed={unviewedKeys}
													loadOffer={loadOffer}
													onClear={() => void clearFindings()}
													loadEstimate={loadEstimate}
													openNow={runPromptFor === comparison.id}
													onOpened={() => setRunPromptFor(null)}
													onStart={(scope, passes, bugsOnly, persona, overBudget) =>
														void startAi(scope, passes, bugsOnly, persona, overBudget)
													}
													onPlay={() => setMergeOpen(true)}
													onPlayCells={() => setCellsOpen(true)}
													onCancel={() => activeRun && void window.review.cancelAiReview(activeRun.id)}
													onSelectModel={(sel) => void selectModel(sel)}
													commits={steppable ? commitsHere.length : 0}
													onStartCommits={(choice, overBudget) => void askCommitByCommit({ choice, overBudget })}
												/>
											)}
										</div>
									)}
									{view === 'review' && comparison && review && (
										<LayoutButtons
											files={filesShown}
											drawer={drawerOpen}
											side={sideShown}
											focus={focusing}
											onFiles={layout.files}
											onDrawer={toggleDrawer}
											onSide={layout.side}
											onFocus={layout.focus}
											wide={widening && !focusing}
											onWide={layout.wide}
										/>
									)}
									{view === 'review' && comparison && review && (
										<>
											<button
												className={`btn ghost small save-status ${save.kind === 'error' ? 'error' : 'muted'}`}
												onClick={() => {
													dirtyRef.current = true
													void persist()
												}}
												disabled={save.kind === 'saving'}
												title={saveTitle}
											>
												<span role="status" aria-live="polite">
													{saveLabel}
												</span>
											</button>
											{comparison?.pr ? (
												<button
													className="btn primary"
													onClick={() => setPublishOpen(true)}
													title={
														unsent
															? `Send your ${unsent} unsent comment${unsent === 1 ? '' : 's'} to a pending review on GitHub, then submit it when you're ready.`
															: 'Nothing new to send. Open to submit your pending review on GitHub, or see what was published.'
													}
												>
													Publish
												</button>
											) : (
												// A commits review has no branch or pull request to publish to.
												!branchPr.data?.prs.length &&
												comparison?.target?.kind !== 'commits' && (
													<button
														className="btn"
														disabled
														title={
															!session?.github.selected
																? 'Publishing needs a GitHub remote and a pull request.'
																: branchPr.error
																	? `This is a branch review, and its pull request couldn’t be looked up: ${lookupProblem(branchPr.error)}`
																	: 'This is a branch review, and no pull request was found for this branch. Publishing works on pull request reviews.'
														}
													>
														Publish
													</button>
												)
											)}
										</>
									)}
								</div>
							</header>
							{view === 'review' && comparison && repo && (
								<div className="target-bar">
									<div className="tb-top">
										<TargetTitle
											comparison={comparison}
											author={comparison.pr?.author ?? (prReview?.id === comparison.id ? prReview.author : null)}
										/>
										{comparison.pr && prReview?.id === comparison.id && (
											<ReviewBadge review={prReview.value} viewer={github?.login ?? null} short />
										)}
										<span className="spacer" />
										{guide && comparison.pr && session && (
											<StackControl
												guide={guide}
												number={comparison.pr.number}
												onOpen={(n) =>
													void openReview(session.repo.id, { kind: 'target', target: { kind: 'pr', repo: comparison.pr!.repo, number: n } })
												}
											/>
										)}
										{snapshotsForTarget.length > 1 && (
											<label
												className="hfield shrink snapshot-pick"
												title="Earlier snapshots of this target stay pinned to their original commits"
											>
												{ICONS.commit}
												<select aria-label="Snapshot" value={comparison.id} onChange={(e) => void chooseSnapshot(e.target.value)}>
													{snapshotsForTarget.map((s) => (
														<option key={s.id} value={s.id}>
															{short(s.headSha)} · {new Date(s.updatedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
															{s.comments ? ` · ${s.comments} comment${s.comments === 1 ? '' : 's'}` : ''}
															{s.ai && s.id !== comparison.id ? ` · ${aiReviewLabel(s.ai)}` : ''}
														</option>
													))}
												</select>
											</label>
										)}
										{steppable && (
											<label
												className="hfield shrink commit-pick"
												title={
													commitListError
														? `Could not list the commits: ${commitListError}`
														: `Read one commit at a time${keyLabel('commitNext') ? ` (${keyLabel('commitNext')} / ${keyLabel('commitPrev')})` : ''}. Merge commits are left out.`
												}
											>
												{ICONS.commit}
												<select
													aria-label="Commit"
													value={commitLoading ?? openCommit?.entry.sha ?? ''}
													disabled={!commitsHere.length}
													onChange={(e) => void showCommit(e.target.value || null)}
												>
													<option value="">
														{commitListError
															? 'Commits unavailable'
															: !commitList
																? 'Loading commits…'
																: `All changes · ${commitList.total} commit${commitList.total === 1 ? '' : 's'}${commitList.fixups ? ` (${commitList.fixups} fixup${commitList.fixups === 1 ? '' : 's'} folded in)` : ''}`}
													</option>
													{commitsHere.map((x, i) => (
														<option key={x.sha} value={x.sha}>
															{seenCommits.has(`${comparison.id}:${x.sha}`) ? '✓ ' : ''}
															{i + 1}. {(x.folded?.original ?? x.sha).slice(0, 7)} {x.subject}
															{x.folded ? ` (+${x.folded.fixups.length} fixup${x.folded.fixups.length === 1 ? '' : 's'})` : ''}
															{backportTag(backportsHere, x.sha)}
															{commitChecks.checks[x.sha] ? ` · ${VERDICT_SHORT[commitChecks.checks[x.sha].verdict]}` : ''}
														</option>
													))}
												</select>
												{commitList && commitList.total > commitsHere.length && (
													<span className="muted small nowrap">first {commitsHere.length}</span>
												)}
												{commitLoading && <span className="spinner small" aria-label="Opening the commit" />}
											</label>
										)}
										{steppable && commitsHere.length > 0 && !walking && (
											// Settings › Reviewing › Offer a walkthrough: the offer is this button, highlighted, not a banner (issue #357).
											<button
												className={`btn small${offerWalk ? ' primary' : ''}`}
												onClick={() => startWalk(null)}
												title="Go through the commits oldest first, file by file, and say when to move on to the next commit"
											>
												{ICONS.walk}
												{offerWalk ? `Walk through ${commitsHere.length} commits` : 'Walk through'}
											</button>
										)}
										{comparison.files.length > 0 && (
											<button
												className={`btn small conclusion-toggle${conclusionOpen ? ' on' : ''}`}
												aria-pressed={conclusionOpen}
												onClick={toggleConclusion}
												disabled={!conclusionOpen && !conclusion && !concludingHere && !aiAt && !!concludeDisabled}
												title={
													conclusionOpen
														? 'Hide the conclusion and go back to the code'
														: conclusionUnseen
															? 'A new conclusion is ready. Show it'
															: conclusion || concludingHere
																? 'Show the AI’s conclusion on the whole change'
																: aiAt
																	? 'The AI review is on another snapshot. Show which one'
																	: (concludeDisabled ??
																		'The AI steps back and says what the change does, whether the approach was a good one, and what to follow up')
												}
											>
												{concludingHere ? <BlockMark activity="reasoning" size={12} /> : ICONS.conclusion} Conclusion
												{conclusionUnseen && !concludingHere && (
													<>
														<span className="dot new" aria-hidden />
														<span className="sr-only">, new</span>
													</>
												)}
											</button>
										)}
										<MoreMenu
											items={[
												...(comparison.pr
													? [
															{
																label: 'Open in editor',
																icon: ICONS.editor,
																title: `Checks out this pull request's latest commit in a folder of its own and opens it in your editor (Settings › Editor). Your own folder is not touched.${machineHere ? `\n\nThis pull request changes files that can run on your machine once the folder is open:\n${machineDetail(machineHere)}` : ''}`,
																onSelect: () => void openInEditor(),
															},
														]
													: []),
												...(seenable
													? [
															{
																label: 'Mark new commits seen',
																icon: ICONS.seen,
																title: `Nothing in the commits since your review needs a look (e.g. the base branch was merged in). #${seenable.number} stops waiting for you until the next push.`,
																onSelect: () => void markCommitsSeen(seenable),
															},
														]
													: []),
											]}
										/>
									</div>
									{/* Facts about the change: quiet, each explained in its tooltip. Empty, the line takes no room. */}
									<div className="tb-meta">
										{comparison.pr && <TargetRefs comparison={comparison} />}
										{uiUnshown && <UiUnshownLabel files={uiUnshown} />}
										{machineHere && <MachineLabel files={machineHere} />}
										{overlap?.reviewId === comparison.id && (
											<OverlapLabel prs={overlap.value} open={overlapOpen} onToggle={() => setOverlapOpen((x) => !x)} />
										)}
										{backportsHere && (
											<BackportLabel backports={backportsHere} open={backportsOpen} onToggle={() => setBackportsOpen((x) => !x)} />
										)}
										{since?.reviewId === comparison.id && (
											<SinceReviewLabel since={since.value} open={sinceOpen} onToggle={() => setSinceOpen((x) => !x)} />
										)}
										{drift?.reviewId === comparison.id && (
											<DriftLabel drift={drift.value} open={driftOpen} onToggle={() => setDriftOpen((x) => !x)} />
										)}
										{takeover?.reviewId === comparison.id && !takeover.value.uncredited?.length && <TakeoverLabel info={takeover.value} />}
										{comparison.pr && autoRecord?.rounds ? <FollowUpLabel record={autoRecord} /> : null}
										{/* A pull request is read from GitHub's commits: your working tree has nothing to do with it. */}
										{!comparison.pr && repo.uncommitted > 0 && (
											<span
												className="pill warn"
												title="Only committed changes are reviewed. Working-tree and staged changes are not included."
											>
												{repo.uncommitted} uncommitted change{repo.uncommitted === 1 ? '' : 's'} excluded
											</span>
										)}
									</div>
								</div>
							)}

							{view === 'review' && comparison && (
								<ActionQueue
									key={comparison.id}
									items={[
										!!update && {
											key: 'update',
											text: (
												<>
													Update available: {update.summary}. Your comments carry over to the update, and those whose lines changed are
													marked outdated. This snapshot ({short(comparison.baseSha)}…{short(comparison.headSha)}) keeps its own comments,
													findings and viewed files.
												</>
											),
											actions: (
												<button className="btn small primary" onClick={() => void loadLatest()} disabled={!!busy}>
													{comparison.pr ? 'Fetch and review update' : 'Review update'}
												</button>
											),
										},
										!!comparison.pr &&
											!publishOpen &&
											(!!pendingHere || !!review?.prepared) && {
												key: 'submit',
												text: (
													<>
														{review?.prepared && (
															<>
																<strong>Automatic review prepared</strong> by {review.prepared.reviewer} {ago(review.prepared.at)}:{' '}
																{preparedLine(review.prepared)}. Nothing is on GitHub until you submit it.{' '}
															</>
														)}
														{pendingHere && (
															<>
																Your review on GitHub is <strong>still pending</strong>: {pendingHere.comments} comment
																{pendingHere.comments === 1 ? '' : 's'} only you can see. Submit it to share{' '}
																{pendingHere.comments === 1 ? 'it' : 'them'} with the author.
															</>
														)}
													</>
												),
												actions: (
													<>
														<button className="btn small primary" onClick={() => setPublishOpen(true)}>
															{review?.prepared ? 'Check and submit…' : 'Submit review…'}
														</button>
														{!review?.prepared && (
															<button className="btn small ghost" onClick={() => setPendingReview(null)} aria-label="Dismiss">
																✕
															</button>
														)}
													</>
												),
											},
										!!comparison.pr &&
											suggestedThreads.length > 0 &&
											!!lastFinished &&
											!walkDismissed.has(lastFinished.id) && {
												key: 'replies',
												text: (
													<>
														The latest run suggests{' '}
														<strong>{suggestedThreads.length === 1 ? 'a reply' : `${suggestedThreads.length} replies`}</strong> in threads
														on GitHub. Each waits in its thread until you send or skip it.
													</>
												),
												actions: (
													<>
														<button className="btn small primary" onClick={openWalk}>
															Go through {suggestedThreads.length === 1 ? 'it' : 'them'}…
														</button>
														<button
															className="btn small ghost"
															onClick={() => setWalkDismissed((d) => new Set(d).add(lastFinished.id))}
															aria-label="Not now"
															title="Not now"
														>
															✕
														</button>
													</>
												),
											},
									]}
								/>
							)}
							{view === 'review' && comparison && !comparison.pr && branchPr.error && (
								<div className="banner" role="status">
									<span>
										This is a <strong>branch review</strong>, so it can’t be published. To publish, open the branch’s pull request as a
										review; but{' '}
										{isAuthProblem(branchPr.error)
											? 'this repository needs a GitHub token to list its pull requests.'
											: lookupProblem(branchPr.error)}
									</span>
									{isAuthProblem(branchPr.error) && (
										<button className="btn small primary" onClick={() => openSettings('github')}>
											Connect GitHub
										</button>
									)}
								</div>
							)}
							{view === 'review' && comparison && !comparison.pr && branchPr.data?.prs[0] && (
								<div className="banner" role="status">
									<span>
										This branch has a pull request. Open it as a pull request review to publish comments to GitHub. Your comments carry
										over, and this branch review keeps its own copy.
									</span>
									<BranchPrHint data={branchPr.data} error={null} opening={!!busy} onOpen={openBranchPr} />
								</div>
							)}
							{view === 'review' && comparison && driftOpen && drift?.reviewId === comparison.id && <DriftList drift={drift.value} />}
							{view === 'review' && comparison && overlapOpen && overlap?.reviewId === comparison.id && <OverlapList prs={overlap.value} />}
							{view === 'review' && comparison && since?.reviewId === comparison.id && <SinceRewrittenBanner since={since.value} />}
							{view === 'review' && comparison && sinceOpen && since?.reviewId === comparison.id && (
								<SinceReviewList since={since.value} repoUrl={comparison.pr ? `https://github.com/${comparison.pr.repo}` : null} />
							)}
							{view === 'review' && comparison && backportsHere && backportsOpen && !backportsHere.error && (
								<BackportList backports={backportsHere} repoUrl={comparison.pr ? `https://github.com/${comparison.pr.repo}` : null} />
							)}
							{view === 'review' && comparison && takeover?.reviewId === comparison.id && takeover.value.uncredited?.length ? (
								<TakeoverBanner info={takeover.value} />
							) : null}
							{view === 'review' && notice && (
								<button className="banner notice-banner" onClick={() => setNotice(null)} title="Dismiss">
									{notice} ✕
								</button>
							)}
						</>
					)}
					{appUpdate && (
						<div className={`banner${updateError ? ' error-banner' : ''}`} role={updateError ? 'alert' : 'status'}>
							<span className="selectable">
								{updateProgress !== null
									? `Downloading Review ${appUpdate.version}… ${Math.round(updateProgress * 100)}%`
									: updateError
										? `Could not update: ${updateError}`
										: `Review ${appUpdate.version} is available. You have ${appUpdate.current}.`}
							</span>
							<span className="spacer" />
							{appUpdate.canInstall && (
								<button className="btn small primary" onClick={() => void installUpdate()} disabled={updateProgress !== null}>
									{updateError ? 'Try again' : 'Update'}
								</button>
							)}
							{(!appUpdate.canInstall || updateError) && (
								<a className={`btn small${appUpdate.canInstall ? '' : ' primary'}`} href={appUpdate.url} target="_blank" rel="noreferrer">
									Download from GitHub ↗
								</a>
							)}
							{updateProgress === null && (
								<>
									<button
										className="btn small ghost"
										onClick={() =>
											setWhatsNew({ range: { kind: 'since', from: appUpdate.current, to: appUpdate.version }, afterUpdate: false })
										}
									>
										What’s new
									</button>
									<button
										className="btn small ghost"
										onClick={() => {
											void window.review.skipUpdate(appUpdate.version)
											setAppUpdate(null)
										}}
									>
										Skip this version
									</button>
									<button className="btn small ghost" onClick={() => setAppUpdate(null)} aria-label="Dismiss">
										✕
									</button>
								</>
							)}
						</div>
					)}
					{openError && (
						<div className="banner error-banner" role="alert">
							<span className="selectable">
								<strong>{ERROR_TITLES[openError.error.code] ?? 'Could not open the review'}.</strong> {openError.error.message}
							</span>
							<span className="spacer" />
							{openError.url && (
								<a className="btn small" href={openError.url} target="_blank" rel="noreferrer">
									Open on GitHub ↗
								</a>
							)}
							<button className="btn small ghost" onClick={() => setOpenError(null)} aria-label="Dismiss">
								✕
							</button>
						</div>
					)}

					{page === 'outcomes' ? (
						<main className="body home-body" {...pane('Outcomes')}>
							<Outcomes onOpenNotes={() => openSettings('notes')} />
						</main>
					) : home ? (
						<main className="body home-body" {...pane('Home')}>
							<Home
								inbox={homeInbox}
								notifications={!!github?.notifications.enabled}
								aiReviews={aiReviews}
								onOpen={(pr) => void openFromHome(pr)}
								onMute={(repo, muted) => void muteRepo(repo, muted)}
								onMarkSeen={(pr) => void markCommitsSeen(pr)}
								onRefresh={refreshHome}
								onConnect={() => openSettings('github')}
								onOpenRepo={() => void openRepo()}
								onDeleteClone={(repoId) => void deleteAppClone(repoId)}
								onManageClones={() => openSettings('clones')}
							/>
						</main>
					) : (
						<main className="body">
							{session && browser && (
								<div className="workspace" hidden={view !== 'browse'}>
									<Browser
										key={session.repo.id}
										ref={browserRef}
										repo={repo ?? session.repo}
										state={browser}
										github={github}
										mapping={session.github}
										reviews={session.reviews}
										aiReviews={aiReviews}
										opening={opening !== null}
										onState={updateBrowser}
										onOpen={(t) => void openReview(session.repo.id, { kind: 'target', target: t })}
										onOpenSnapshot={(id) => void chooseSnapshot(id)}
										onConnectGitHub={() => openSettings('github')}
										onRefreshRepo={() => void refreshSession(session.repo.id)}
									/>
									{opening && (
										<div className="opening-overlay" role="status">
											<span className="spinner" aria-hidden /> {busy}
											<button className="btn small" onClick={() => void window.review.cancelOpen()}>
												Cancel
											</button>
										</div>
									)}
								</div>
							)}
							{session && view === 'browse' ? null : switching ? (
								<ReviewLoading
									label={busy ?? 'Loading…'}
									files={filesShown === 'open' ? left.width : null}
									side={sideShown === 'open' ? right.width : null}
									onCancel={opening ? () => void window.review.cancelOpen() : undefined}
								/>
							) : busy && !comparison ? (
								<div className="empty">{busy}</div>
							) : repoError && !session ? (
								<ErrorState error={repoError} onOpen={() => void openRepo()} />
							) : !session ? (
								<div className="empty">
									<h1>Review</h1>
									<p className="muted">Open a local Git repository to review its committed branch changes.</p>
									<button className="btn primary" onClick={() => void openRepo()}>
										Open repository
									</button>
								</div>
							) : compareError ? (
								<ErrorState error={compareError} onOpen={() => void backToBrowser()} openLabel="Back to browser" />
							) : comparison && review ? (
								<>
									{repoError && (
										<button className="notice floating" onClick={() => setRepoError(null)} title="Dismiss">
											{repoError.message} ✕
										</button>
									)}
									{openCommit ? (
										<CommitView
											key={openCommit.comparison.id}
											head={comparison}
											commit={openCommit}
											position={{ index: Math.max(0, commitIndex), total: commitsHere.length }}
											review={review}
											activeDraftId={activeDraftId}
											drafts={draftHandlers}
											leftWidth={left.width}
											filesPanel={filesShown}
											onFilesPanel={setFilesPanel}
											onSplitter={left.start(1)}
											onStep={stepCommit}
											onAllChanges={() => void showCommit(null)}
											onLookup={(r) => {
												void showCommit(null)
												void lookup(r)
											}}
											placeRef={placeRef}
											checks={commitChecks}
											checkDisabled={askDisabled}
											walk={
												walking ? { ai: !!walkAi, finishing, onStop: () => setWalking(false), onFinish: () => void finishWalk() } : null
											}
											runs={commitRuns}
											fixups={{ separate: !!commitList?.separate, onSeparate: (on) => void separateFixups(on) }}
										/>
									) : (
										<>
											<FilesPanel
												state={filesShown}
												label="Changed files"
												count={comparison.files.length}
												width={left.width}
												onSplitter={left.start(1)}
												onState={setFilesPanel}
											>
												{(onMinimise) => (
													<FileTree
														files={comparison.files}
														selected={selected}
														viewed={viewed}
														commented={commented}
														onSelect={selectFile}
														onToggleViewed={(k) => change((r) => ops.setViewed(r, k, !viewed.has(k)))}
														onNextUnreviewed={nextUnreviewed}
														onShown={setShownFiles}
														onMinimise={onMinimise}
													/>
												)}
											</FilesPanel>
											<section className="center" {...pane('Code')}>
												{comparison.files.length === 0 ? (
													<div className="empty">
														<EmptyFigure figure="branches" />
														<h2>No committed changes</h2>
														<p className="muted">{emptyReason(comparison)}</p>
														{repo && repo.uncommitted > 0 && (
															<p className="muted">
																{repo.uncommitted} uncommitted change{repo.uncommitted === 1 ? ' is' : 's are'} excluded. Review only reads
																commits, so commit the work (for example on a feature branch) to review it here.
															</p>
														)}
														<p className="muted">
															<button className="link" onClick={() => void backToBrowser()}>
																Back to browser
															</button>{' '}
															to pick a different base branch or target.
														</p>
													</div>
												) : conclusionOpen ? (
													<Conclusion
														conclusion={conclusion}
														busy={concludingHere?.kind ?? null}
														asked={concludingHere?.asked ?? null}
														error={conclusionError}
														disabled={concludeDisabled}
														askDisabled={askDisabled}
														stale={!!conclusion && !!lastFinished && conclusion.runId !== lastFinished.id}
														late={unreadLate}
														modelPicker={askModelPicker}
														elsewhere={aiElsewhere}
														score={<MergeScore repoId={comparison.repoId} reviewId={comparison.id} refresh={conclusion?.messages[0]?.id} />}
														paths={changedPaths}
														onOpenPath={openPath}
														onWrite={() => void conclude(null)}
														onAsk={conclude}
														onHide={() => setConclusionOpen(false)}
														onFlag={flagAiText}
													/>
												) : outside ? (
													<FileView comparisonId={comparison.id} file={outside} placeRef={placeRef} onLookup={(r) => void lookup(r)} />
												) : file ? (
													<DiffView
														key={`${comparison.id}:${file.key}`}
														comparison={comparison}
														file={file}
														viewed={viewed.has(file.key)}
														comments={fileComments}
														drafts={fileDrafts}
														activeDraftId={activeDraftId}
														reveal={reveal}
														highlight={selectedFinding && selectedFinding.anchor.fileKey === file.key ? selectedFinding.anchor : null}
														threads={fileThreads}
														mine={current?.value?.mine ?? null}
														botChecks={botChecks}
														published={published}
														questions={fileQuestions}
														asking={asking}
														askDisabled={askDisabled}
														askModel={aiSettings?.questionModel?.modelId ?? null}
														askModelPicker={askModelPicker}
														onAskCode={askCode}
														onDeleteQuestion={(id) => void deleteQuestion(id)}
														discussed={discussed}
														onToggleViewed={() => change((r) => ops.setViewed(r, file.key, !viewed.has(file.key)))}
														place={filePlace(file.key)}
														onStartDraft={draftHandlers.start}
														onUpdateDraft={draftHandlers.update}
														onActivateDraft={draftHandlers.activate}
														onSubmitDraft={draftHandlers.submit}
														onDiscardDraft={draftHandlers.discard}
														onEditComment={draftHandlers.edit}
														onDeleteComment={draftHandlers.remove}
														onShowFinding={showFinding}
														findingFor={findingFor}
														onAskFinding={askFinding}
														onDraftReply={
															comparison.pr
																? async (threadId) => {
																		const repoId = session.repo.id
																		const r = await window.review.draftReply(repoId, comparison.id, threadId)
																		if (!r.ok) return { error: r.error.message }
																		const { id, text } = r.value
																		return { text, onSent: (sent) => void window.review.aiReplySent(repoId, id, text, sent) }
																	}
																: undefined
														}
														onReply={comparison.pr ? replyToThread : undefined}
														suggest={suggest}
														onLookup={(r) => void lookup(r)}
														reach={fileReach}
														reachOpen={reachAt?.fileKey === file.key}
														onReach={(at) => setReachAt(at && { fileKey: file.key, ...at })}
														placeRef={placeRef}
													/>
												) : (
													<div className="empty muted">Select a file.</div>
												)}
											</section>
										</>
									)}
									{sideShown === 'min' && (
										<PanelStrip
											side="right"
											label="Side panel"
											onExpand={() => setSidePanel('open')}
											items={[
												{ id: 'comments', label: 'My comments', icon: ICONS.comments, count: review.comments.length },
												{
													id: 'findings',
													label: 'Findings',
													icon: ICONS.findings,
													count: aiRuns[aiRuns.length - 1]?.findings.length ?? 0,
													extra: activeRun ? <BlockMark activity="reasoning" size={12} label="AI review running" /> : undefined,
												},
												{ id: 'description', label: isPrReview ? 'Description' : 'About', icon: ICONS.about },
												...(isPrReview
													? [
															{
																id: 'github',
																label: 'GitHub',
																icon: ICONS.github,
																count: threads.filter((t) => t.resolved !== true).length,
															},
														]
													: []),
												{
													id: 'context',
													label: 'Context',
													icon: ICONS.context,
													count: review.context
														? review.context.files.length + (review.context.images?.length ?? 0) + (review.context.notes.trim() ? 1 : 0)
														: 0,
												},
											].map((it) => ({
												...it,
												onClick: () => {
													setRightTab(it.id as typeof rightTab)
													setSidePanel('open')
												},
											}))}
										/>
									)}
									{sideShown === 'open' && (
										<>
											<Splitter onPointerDown={right.start(-1)} />
											<aside className="side right" {...pane('Review panel')} style={{ width: right.width }}>
												<TabStrip
													active={rightTab}
													end={<MinimiseButton side="right" label="side panel" onClick={() => setSidePanel('min')} />}
												>
													<button
														role="tab"
														aria-selected={rightTab === 'comments'}
														className={rightTab === 'comments' ? 'on' : ''}
														onClick={() => setRightTab('comments')}
													>
														My comments <span className="count">{review.comments.length}</span>
													</button>
													<button
														role="tab"
														aria-selected={rightTab === 'findings'}
														className={rightTab === 'findings' ? 'on' : ''}
														onClick={() => setRightTab('findings')}
													>
														Findings <span className="count">{aiRuns[aiRuns.length - 1]?.findings.length ?? 0}</span>
														{activeRun && <BlockMark activity="reasoning" size={14} label="AI review running" />}
													</button>
													<button
														role="tab"
														aria-selected={rightTab === 'description'}
														className={rightTab === 'description' ? 'on' : ''}
														onClick={() => setRightTab('description')}
														title={
															isPrReview
																? 'The pull request description, as GitHub shows it; edit it here. The AI can explain the change.'
																: 'What this change is for, explained by the AI'
														}
													>
														{isPrReview ? 'Description' : 'About'}
													</button>
													{isPrReview && (
														<button
															role="tab"
															aria-selected={rightTab === 'github'}
															className={rightTab === 'github' ? 'on' : ''}
															onClick={() => setRightTab('github')}
															title="Existing review threads, reviews and conversation on GitHub (read-only)"
														>
															GitHub <span className="count">{threads.filter((t) => t.resolved !== true).length}</span>
															{current?.loading && <span className="spinner small" aria-label="loading" />}
														</button>
													)}
													<button
														role="tab"
														aria-selected={rightTab === 'context'}
														className={rightTab === 'context' ? 'on' : ''}
														onClick={() => setRightTab('context')}
														title="Notes and files you give the AI reviewer"
													>
														Context
														{!!review.context && (
															<span className="count">
																{review.context.files.length + (review.context.images?.length ?? 0) + (review.context.notes.trim() ? 1 : 0)}
															</span>
														)}
													</button>
												</TabStrip>
												{aiError && (
													<button className="notice" onClick={() => setAiError(null)} title="Dismiss">
														{aiError} ✕
													</button>
												)}
												<PanelBoundary resetKey={`${comparison?.id ?? ''}|${rightTab}`}>
													{rightTab === 'context' ? (
														<ContextPanel
															context={review.context ?? null}
															isPr={isPrReview}
															onNotes={(notes) => change((r) => ops.setContextNotes(r, notes))}
															onAddFiles={(f) => change((r) => ops.addContextFiles(r, f))}
															onRemoveFile={(id) => change((r) => ops.removeContextFile(r, id))}
															onAddImages={(i) => change((r) => ops.addContextImages(r, i))}
															onRemoveImage={(id) => change((r) => ops.removeContextImage(r, id))}
														/>
													) : rightTab === 'description' && isPrReview && session && comparison ? (
														<DescriptionPanel
															repoId={session.repo.id}
															reviewId={comparison.id}
															onConnect={() => openSettings('github')}
															explain={explainPanel}
														/>
													) : rightTab === 'description' ? (
														<div className="comments description">{explainPanel}</div>
													) : rightTab === 'github' && isPrReview ? (
														<DiscussionPanel
															discussion={current?.value ?? null}
															loading={!!current?.loading}
															files={files}
															onRefresh={() => session && comparison && loadDiscussion(session.repo.id, comparison.id)}
															onOpen={openThread}
															onConnect={() => openSettings('github')}
															botChecks={botChecks}
															suggest={suggest}
															onReply={replyToThread}
															onWalk={suggestedThreads.length ? openWalk : undefined}
														/>
													) : rightTab === 'comments' || rightTab === 'github' ? (
														<CommentsPanel
															comments={review.comments}
															drafts={review.drafts}
															files={files}
															unsent={isPrReview ? ops.unsentIds(review) : null}
															replied={
																isPrReview
																	? new Set(
																			review.comments
																				.filter((c) => {
																					const t = ownThread(threads, ownIds(c.id))
																					return !!t && hasReply(t)
																				})
																				.map((c) => c.id),
																		)
																	: null
															}
															onOpen={openItem}
														/>
													) : (
														<>
															<NoteSuggestionBanner repoId={session.repo.id} onOpenNotes={() => openSettings('notes')} />
															<FindingsPanel
																runs={aiRuns}
																review={review}
																roots={roots}
																files={files}
																aiProblem={aiProblem}
																elsewhere={aiElsewhere}
																threads={threads}
																selectedFindingId={selectedFinding?.id ?? null}
																onRetryRules={activeRun ? null : (run, rules) => void retryRules(run, rules)}
																onStop={(run) => void window.review.cancelAiReview(run.id)}
																onClear={activeRun ? null : () => void clearFindings()}
																onOpen={openFinding}
																onOpenRef={openRef}
																onAccept={acceptFinding}
																onAsk={askFinding}
																onVerify={verifyFinding}
																onWriteTest={writeFindingTest}
																onCheckFixed={checkFixed}
																loadFixedPatch={(run, g) => window.review.fixedPatch(session.repo.id, comparison.id, run.id, g.finding.id)}
																goneThread={(g) => {
																	// The comment made from it came along as a plain comment, keeping where it was published.
																	const c = g.comment ? review.comments.find((x) => (x.carried?.originId ?? x.id) === g.comment) : undefined
																	return c ? ownThread(threads, ownIds(c.id)) : null
																}}
																onResolveThread={
																	comparison.pr
																		? async (threadId) => {
																				const r = await window.review.replyToThread(session.repo.id, comparison.id, threadId, '', true)
																				if (!r.ok) return r.error.message
																				loadDiscussion(session.repo.id, comparison.id)
																				return null
																			}
																		: undefined
																}
																askModelPicker={askModelPicker}
																onDismiss={(f, reason, note) => {
																	// An added finding not yet on GitHub: its comment and drafts go, so the dismissal counts, and
																	// the comment is kept on the decision for Restore.
																	const kept = takeBackFinding(review, roots, f, findingsById)?.review ?? review
																	if (activeDraftId && !kept.drafts.some((d) => d.id === activeDraftId)) setActiveDraftId(null)
																	change((r) => {
																		const taken = takeBackFinding(r, roots, f, findingsById)
																		return ops.setFindingDecision(taken?.review ?? r, f.id, 'dismissed', {
																			reason,
																			note: note?.trim() || null,
																			comment: taken?.comment ?? null,
																		})
																	})
																	if (selectedFinding?.id === f.id) setSelectedFinding(null)
																}}
																onNote={(f, note) => change((r) => ops.setDismissNote(r, f.id, note))}
																onRestore={(f) => {
																	const res = ops.restoreFinding(review, f, roots)
																	change(() => res.review)
																	if (res.draftId) setActiveDraftId(res.draftId)
																}}
																onOpenNotes={() => openSettings('notes')}
															/>
														</>
													)}
												</PanelBoundary>
											</aside>
										</>
									)}
								</>
							) : (
								<div className="empty">{busy ?? 'Loading…'}</div>
							)}
						</main>
					)}
					{!drawerOpen && !page && !home && view === 'review' && comparison && review && !focusing && (
						<RunDrawerHandle running={!!activeRun} onOpen={toggleDrawer} />
					)}
					{drawerOpen && !page && !home && view === 'review' && comparison && review && (
						<RunDrawer
							runs={aiRuns}
							runId={drawerRun}
							onRunId={setDrawerRun}
							onClose={() => setDrawerOpen(false)}
							onOpen={openAt}
							tab={drawerTab}
							onTab={setDrawerTab}
							extra={focusExit}
							consolePane={
								<Console
									reviewId={comparison.id}
									runs={aiRuns}
									review={review}
									reviewer={reviewerName}
									askModel={askDisabled ? null : (aiSettings?.questionModel?.modelId ?? null)}
									actions={consoleActions}
								/>
							}
						/>
					)}
				</div>
				{walk && suggest && replyToThread && (
					<ReplyWalk
						ids={walk}
						threads={replyThreads}
						suggest={suggest}
						onReply={replyToThread}
						onShow={(t) => {
							setWalk(null)
							openThread(t)
						}}
						onClose={() => setWalk(null)}
					/>
				)}
				{publishOpen && session && comparison?.pr && github && (
					<PublishDialog
						repoId={session.repo.id}
						initialEvent={publishEvent}
						reviewId={comparison.id}
						writeTokenUrl={github.writeTokenUrl}
						onClose={() => {
							setPublishOpen(false)
							setPublishEvent(null)
							loadDiscussion(session.repo.id, comparison.id) // what was just published shows up as discussion
						}}
						onOpenGitHubSettings={() => {
							setPublishOpen(false)
							openSettings('github')
						}}
						beforePublish={persist}
						blocking={review && aiRuns.length ? blockingSummary(review, aiRuns, roots) : null}
						stillReviewing={stillReviewing}
						prepared={review?.prepared ?? null}
						onSubmitted={(s) => {
							// The dialog closes on submit (issue #243): this says it went.
							const said =
								s.event === 'APPROVE'
									? 'Approved on GitHub.'
									: s.event === 'REQUEST_CHANGES'
										? 'Changes requested on GitHub.'
										: 'Your review is on GitHub.'
							setNotice(said)
							announce(said, 'result')
							const r = reviewRef.current
							if (!r?.prepared) return
							const next = { ...r, prepared: null }
							reviewRef.current = next
							change(() => next)
						}}
						onMaskComment={async (id) => {
							const r = reviewRef.current
							if (!r) return
							const at = new Date().toISOString()
							const next = { ...r, comments: r.comments.map((c) => (c.id === id ? { ...c, body: maskLeaks(c.body), updatedAt: at } : c)) }
							reviewRef.current = next
							change(() => next)
							await persist()
						}}
						onPending={setPendingReview}
						canDraft={!!aiSettings?.questionModel}
					/>
				)}
				{symbolPop && <SymbolPopover pop={symbolPop} onPick={jumpTo} onFindUses={(r) => void lookup(r)} onClose={closeSymbolPop} />}
				{reachAt && fileReach && reachAt.fileKey === selected && !outside && (
					<ReachPopover
						name={selected.slice(selected.lastIndexOf('/') + 1)}
						reach={fileReach}
						x={reachAt.x}
						y={reachAt.y}
						onPick={jumpTo}
						onClose={closeReach}
					/>
				)}
				{paletteOpen && session && (
					<QuickOpen
						repo={repo ?? session.repo}
						githubRepo={session.github.selected}
						signedIn={github?.state === 'connected'}
						viewer={github?.login ?? null}
						reviews={session.reviews}
						onConnect={() => openSettings('github')}
						onClose={() => setPaletteOpen(false)}
						onPickPr={(pr) => browserRef.current?.reveal({ kind: 'pr', pr })}
						onPickBranch={(b) => browserRef.current?.reveal({ kind: 'branch', branch: b })}
						onOpenReview={(t) => {
							if (t.kind === 'pr') void window.review.markPrSeen(session.repo.id, t.number)
							void openReview(session.repo.id, { kind: 'target', target: t })
						}}
						onOpenSnapshot={(id) => void chooseSnapshot(id)}
						onFeedback={() => setFeedbackOpen(true)}
						onPlay={() => setMergeOpen(true)}
						onPlayCells={() => setCellsOpen(true)}
						onOpenInEditor={comparison?.pr ? openInEditor : undefined}
					/>
				)}
				{feedbackOpen && <FeedbackDialog onClose={() => setFeedbackOpen(false)} />}
				{askCommits && comparison && (
					<CommitReviewAsk
						commits={commitsHere}
						pr={!!comparison.pr}
						since={askCommits.since}
						onStart={(from) => {
							startWalk(askCommits, from)
							setAskCommits(null)
						}}
						onAllChanges={() => {
							const c = askCommits.choice
							setAskCommits(null)
							void startAi(
								{ kind: 'all' },
								c.kind === 'model' && !!c.passes,
								c.kind === 'model' && !!c.bugsOnly,
								c.kind === 'model' ? (c.persona ?? null) : null,
								askCommits.overBudget,
							)
						}}
						onCancel={() => setAskCommits(null)}
					/>
				)}
				{whatsNew && <WhatsNew range={whatsNew.range} onClose={closeWhatsNew} />}
				{mergeOpen && <Merge onClose={closeMerge} />}
				{cellsOpen && <Cells onClose={closeCells} />}
				{settingsOpen && aiSettings && github && (
					<Settings
						page={settingsOpen.page}
						ai={aiSettings}
						github={github}
						mapping={session?.github ?? null}
						repoId={session?.repo.id ?? null}
						reviewId={comparison?.id ?? null}
						onClose={() => setSettingsOpen(false)}
						onAi={setAiSettings}
						onGitHub={setGithub}
						onChooseRepo={async (repo) => {
							if (!session) return
							const r = await window.review.githubSetRepo(session.repo.id, repo)
							if (r.ok) setSession({ ...session, github: r.value })
						}}
						onDeleteClone={deleteAppClone}
					/>
				)}
			</div>
		</MentionProvider>
	)
}

/** "Stacked on #123" for a PR whose base branch is another open PR's branch, with the whole stack in the tooltip. */
/** What the review compares; for a pull request, its number (linking to GitHub), title and author. */
/**
 * What is under review, on the header bar's first line (issue #395): a pull request's title, number and author; for a
 * branch or a commit range, which have no title, the refs themselves.
 */
function TargetTitle({ comparison: c, author }: { comparison: Comparison; author: string | null }) {
	if (c.target?.kind === 'commits')
		return (
			<span
				className="hfield compare shrink"
				title={`Commits ${c.target.mergeBase ? `from the merge base of ${c.target.from} and ${c.target.to}` : `after ${c.target.from}`} up to ${c.target.to}`}
			>
				<span className="muted">Commits</span>
				<span className="mono ellipsis">{commitsLabel(c.target)}</span>
			</span>
		)
	if (!c.pr) return <TargetRefs comparison={c} />
	return (
		<span className="tb-title">
			<span className="ellipsis target-title" title={c.pr.title}>
				{c.pr.title}
			</span>
			<a
				className={`pr-num pr-link ${c.pr.state}`}
				href={c.pr.url}
				target="_blank"
				rel="noreferrer"
				title={`Open ${c.pr.repo}#${c.pr.number} on GitHub${c.pr.state === 'open' ? '' : ` (${c.pr.state})`}`}
			>
				#{c.pr.number} ↗
			</a>
			{author && (
				<span className="pr-author nowrap" title={`Opened by @${author}`}>
					by @{author}
				</span>
			)}
		</span>
	)
}

/** The branch under review (with its copy button) into its base. */
function TargetRefs({ comparison: c }: { comparison: Comparison }) {
	const title = `Comparing ${short(c.baseSha)}…${short(c.headSha)}\nMerge base ${c.baseSha}\nHead ${c.headSha}\n${c.pr ? `PR base ${c.pr.baseSha}` : `Base tip ${c.baseTipSha}`}`
	return (
		<span className="hfield compare shrink" title={title}>
			{c.headRef || c.pr ? <BranchRef name={c.headRef ?? c.pr!.headLabel} /> : <span className="mono ellipsis">{short(c.headSha)}</span>}
			<span className="muted">→</span>
			<span className="mono small base-ref ellipsis selectable" title={`Into ${refName(c.baseRef)}`}>
				{refName(c.baseRef)}
			</span>
		</span>
	)
}

function emptyReason(c: Comparison): string {
	if (c.target?.kind === 'commits')
		return c.baseSha === c.headSha
			? `${commitsLabel(c.target)} starts and ends at the same commit, so there is nothing to compare.`
			: `The commits in ${commitsLabel(c.target)} make no net file changes.`
	const head = c.headRef ?? `HEAD (${short(c.headSha)})`
	const base = refName(c.baseRef)
	if (c.headSha === c.baseTipSha)
		return `${head} and ${base} point to the same commit (${short(c.headSha)}), so there is nothing to compare.`
	if (c.headSha === c.baseSha)
		return `${head} has no commits of its own; it is behind ${base}. Every commit on ${head} is already in ${base}.`
	return `${head} has commits that ${base} does not, but together they make no net file changes compared with the merge base (${short(c.baseSha)}).`
}

function ErrorState({ error, onOpen, onRetry, openLabel }: { error: AppError; onOpen(): void; onRetry?(): void; openLabel?: string }) {
	return (
		<div className="empty">
			<h2>{ERROR_TITLES[error.code] ?? 'Something went wrong'}</h2>
			<p className="muted selectable">{error.message}</p>
			<div className="row-actions">
				{onRetry && (
					<button className="btn" onClick={onRetry}>
						Retry
					</button>
				)}
				<button className="btn primary" onClick={onOpen}>
					{openLabel ?? 'Open another repository'}
				</button>
			</div>
		</div>
	)
}

/**
 * "main: 2 new commits touch its files" in the target bar (issue #165), opening the list below. Git conflicts only on the
 * same lines, so these are where it can merge cleanly and still not fit. Quiet until you look (issue #357).
 */
function DriftLabel({ drift: d, open, onToggle }: { drift: BaseDrift; open: boolean; onToggle(): void }) {
	if (d.error && d.tip)
		return (
			<span className="agent-share fact fact-drift nowrap" title={d.error}>
				{d.baseRef}: not checked
			</span>
		)
	if (!d.touching || d.behind === null) return null
	return (
		<button
			className={`btn small ghost fact-toggle fact fact-drift${open ? ' on' : ''}`}
			aria-expanded={open}
			onClick={onToggle}
			title={`${d.baseRef} has ${d.behind} new commit${d.behind === 1 ? '' : 's'} since this pull request branched off, and ${d.touching} touch${d.touching === 1 ? 'es' : ''} its files. Git only conflicts on the same lines, so check that it still fits. CI on this pull request may not have run with them.`}
		>
			{d.baseRef}: {d.touching} new commit{d.touching === 1 ? '' : 's'} touch{d.touching === 1 ? 'es' : ''} its files
		</button>
	)
}

/** The base branch's commits that touch the pull request's files: which commits, and which of its files they touch. */
function DriftList({ drift: d }: { drift: BaseDrift }) {
	if ((d.error && d.tip) || !d.touching || d.behind === null) return null
	const more = d.touching - d.commits.length
	return (
		<div className="banner drift-banner" role="region" aria-label={`New commits on ${d.baseRef}`}>
			<div className="drift-head">
				<span>
					<strong>{d.baseRef}</strong> has {d.behind} new commit{d.behind === 1 ? '' : 's'} since this pull request branched off;{' '}
					<strong>
						{d.touching} touch{d.touching === 1 ? 'es' : ''} its files
					</strong>
					. Git only conflicts on the same lines, so check that it still fits. CI on this pull request may not have run with them.
				</span>
			</div>
			<ul className="drift-list small">
				{d.commits.map((c) => (
					<li key={c.sha}>
						<a className="mono" href={d.url ? `${d.url}/commit/${c.sha}` : undefined} target="_blank" rel="noreferrer">
							{c.sha.slice(0, 7)}
						</a>{' '}
						{c.subject}{' '}
						<span className="muted">
							· {c.author}, {c.at.slice(0, 10)} · {c.files.join(', ')}
						</span>
					</li>
				))}
				{more > 0 && <li className="muted">and {more} more</li>}
			</ul>
		</div>
	)
}

/** "Overlaps 3 PRs" in the target bar, opening the list below. Never a finding. */
function OverlapLabel({ prs, open, onToggle }: { prs: Array<OverlapPr>; open: boolean; onToggle(): void }) {
	return (
		<button
			className={`btn small ghost fact-toggle fact fact-overlap${open ? ' on' : ''}`}
			aria-expanded={open}
			onClick={onToggle}
			title="Other open pull requests into the same branch change some of the same files. Click for which ones."
		>
			Overlaps {prs.length} PR{prs.length === 1 ? '' : 's'}
		</button>
	)
}

/** The open pull requests that change the same files: each linking to GitHub, with the files it shares with this one. */
function OverlapList({ prs }: { prs: Array<OverlapPr> }) {
	return (
		<div className="banner drift-banner" role="region" aria-label="Overlapping pull requests">
			<div className="drift-head">
				<span>
					Other open pull requests into the same branch change some of the same files. Lockfiles and generated files aren't counted.
				</span>
			</div>
			<ul className="drift-list overlap-list small">
				{prs.map((p) => (
					<li key={p.number}>
						<a className="link" href={p.url} target="_blank" rel="noreferrer">
							#{p.number} ↗
						</a>{' '}
						{p.title}
						{p.draft ? ' (draft)' : ''}{' '}
						<span className="muted">
							· {p.author ? `@${p.author} · ` : ''}
							{p.files.slice(0, 8).join(', ')}
							{p.files.length > 8 && ` and ${p.files.length - 8} more`}
						</span>
					</li>
				))}
			</ul>
		</div>
	)
}

/** "UI change, no screenshot", with the UI files in the tooltip. A reminder for you, never a finding. */
function UiUnshownLabel({ files }: { files: Array<string> }) {
	const shown = files.slice(0, 12)
	const more = files.length - shown.length
	return (
		<span
			className="agent-share fact fact-ui nowrap"
			title={`${files.length === 1 ? 'This file changes' : `These ${files.length} files change`} the UI, and no image or video in the description or the conversation shows the result. You could ask for a screenshot.\n\n${shown.join('\n')}${more ? `\n…and ${more} more` : ''}`}
		>
			UI change, no screenshot
		</span>
	)
}

/** A pull request that changes what runs on the machine of whoever opens it (issue #443). A fact for you, never posted. */
function MachineLabel({ files }: { files: Array<MachineFile> }) {
	return (
		<span
			className="agent-share fact fact-machine nowrap"
			title={`This pull request adds or changes files that run on your machine when you open or install it, not in the product (${machineKinds(files)}). Read them before Open in editor.\n\n${machineDetail(files)}`}
		>
			Changes what runs on your machine
		</span>
	)
}

/**
 * "Takes over #12" in the target bar, and the original's commit authors this pull request doesn't credit, as GitHub reports
 * their logins (no @, so nothing reads as a mention). A fact for you, never posted. Uncredited authors keep it a banner
 * (issue #357): that is the part you'd act on.
 */
function TakeoverLabel({ info: t }: { info: TakeoverInfo }) {
	const detail = [
		`Takes over #${t.number}${t.title ? `: ${t.title}` : ''}.`,
		t.how === 'commits' ? 'Mentioned in the description, and it carries that pull request’s commits.' : '',
		t.unreadable ? `It couldn’t be read: ${t.unreadable}` : '',
	]
		.filter(Boolean)
		.join(' ')
	return (
		<span className="agent-share fact fact-takeover nowrap">
			Takes over{' '}
			<a className="link" href={t.url} target="_blank" rel="noreferrer" title={`Open on GitHub. ${detail}`}>
				#{t.number} ↗
			</a>
		</span>
	)
}

function TakeoverBanner({ info: t }: { info: TakeoverInfo }) {
	return (
		<div className="banner" role="status">
			<span>
				Takes over{' '}
				<a href={t.url} target="_blank" rel="noreferrer">
					#{t.number}
				</a>
				{t.title ? `: ${t.title}` : ''}
				{t.how === 'commits' ? (
					<span className="muted"> (mentioned in the description, and it carries that pull request's commits)</span>
				) : null}
				{t.unreadable ? <span className="muted">. It couldn’t be read: {t.unreadable}</span> : '.'}{' '}
				<strong>Original authors not credited: {t.uncredited?.join(', ')}.</strong>{' '}
				<span className="muted">Neither a commit here nor a Co-authored-by line names them.</span>
			</span>
		</div>
	)
}

const ROUND_WORD: Partial<Record<AutoReviewRecord['outcome'], string>> = {
	approved: 'approved',
	'changes-requested': 'requested changes',
	commented: 'commented',
	quiet: 'nothing new, so nothing posted',
	failed: 'failed',
	skipped: 'skipped',
}

/** "commented with 2 comments · $0.04", for one round of automatic review. */
function roundLine(r: AutoRound): string {
	const posted = r.posted ? ` with ${r.posted} comment${r.posted === 1 ? '' : 's'}` : ''
	return `${ROUND_WORD[r.outcome] ?? r.outcome}${posted}${r.usd ? ` · $${r.usd.toFixed(2)}` : ''}`
}

/**
 * "Automatic review: round 2 of 3" in the target bar (issue #166), each round's outcome and cost in its tooltip, or that
 * it stopped after its limit. Quiet until you look (issue #357).
 */
function FollowUpLabel({ record: r }: { record: AutoReviewRecord }) {
	const history = (r.history ?? [])
		.map((h, i) => `${i === 0 ? 'Review' : `Round ${i}`} (${h.head.slice(0, 7)}): ${roundLine(h)}`)
		.join('\n')
	return r.stopped ? (
		<span
			className="agent-share fact fact-auto nowrap"
			title={`Automatic review stopped following this pull request after ${r.rounds} round${r.rounds === 1 ? '' : 's'} of new commits. New commits are yours to review; ask for a review again to start over.${history ? `\n\n${history}` : ''}`}
		>
			Automatic review stopped
		</span>
	) : (
		<span
			className="agent-share fact fact-auto nowrap"
			title={`Automatic review is following new commits here.${history ? `\n\n${history}` : ''}`}
		>
			Automatic review: round {r.rounds} of {r.followLimit ?? 3}
		</span>
	)
}
