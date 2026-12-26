import { contextBridge, ipcRenderer } from 'electron'
import {
	IPC,
	type AiRun,
	type RunBeat,
	type AiSettingsView,
	type AppUpdate,
	type GitHubStatus,
	type InboxOpen,
	type McpSettingsView,
	type Review,
	type ReviewApi,
	type ReviewingPrefs,
} from '../shared/types.ts'
import type { SoundId } from '../shared/sounds.ts'
import type { ThemeSettings } from '../shared/theme.ts'
import type { KeymapOverrides } from '../shared/keymap.ts'

const api: ReviewApi = {
	openRepository: () => ipcRenderer.invoke(IPC.openRepository),
	restoreLast: () => ipcRenderer.invoke(IPC.restoreLast),
	refreshRepo: (repoId) => ipcRenderer.invoke(IPC.refreshRepo, repoId),
	loadComparison: (repoId, target) => ipcRenderer.invoke(IPC.loadComparison, repoId, target),
	probeTarget: (repoId, reviewId) => ipcRenderer.invoke(IPC.probeTarget, repoId, reviewId),
	branchPreview: (repoId, head, base) => ipcRenderer.invoke(IPC.branchPreview, repoId, head, base),
	saveBrowserState: (repoId, state) => ipcRenderer.invoke(IPC.saveBrowserState, repoId, state),
	cancelOpen: () => ipcRenderer.invoke(IPC.cancelOpen),
	githubStatus: () => ipcRenderer.invoke(IPC.githubStatus),
	onGitHubStatus: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, s: GitHubStatus): void => handler(s)
		ipcRenderer.on(IPC.githubStatusChanged, listener)
		return () => ipcRenderer.removeListener(IPC.githubStatusChanged, listener)
	},
	githubSetToken: (token, persist) => ipcRenderer.invoke(IPC.githubSetToken, token, persist),
	githubDisconnect: () => ipcRenderer.invoke(IPC.githubDisconnect),
	githubVerify: () => ipcRenderer.invoke(IPC.githubVerify),
	githubUseCli: (enabled) => ipcRenderer.invoke(IPC.githubUseCli, enabled),
	githubSetNotifications: (prefs) => ipcRenderer.invoke(IPC.githubSetNotifications, prefs),
	githubTestNotification: () => ipcRenderer.invoke(IPC.githubTestNotification),
	githubSetAutoReview: (enabled) => ipcRenderer.invoke(IPC.githubSetAutoReview, enabled),
	githubSetAutoReviewCommits: (enabled) => ipcRenderer.invoke(IPC.githubSetAutoReviewCommits, enabled),
	githubSetAutoReviewSubmit: (submit) => ipcRenderer.invoke(IPC.githubSetAutoReviewSubmit, submit),
	markPrSeen: (repoId, n) => ipcRenderer.invoke(IPC.markPrSeen, repoId, n),
	openKnownRepo: (repoId) => ipcRenderer.invoke(IPC.openKnownRepo, repoId),
	closeRepoTab: (repoId) => ipcRenderer.invoke(IPC.closeRepoTab, repoId),
	repoTabs: () => ipcRenderer.invoke(IPC.repoTabs),
	homeInbox: () => ipcRenderer.invoke(IPC.homeInbox),
	refreshHome: () => ipcRenderer.invoke(IPC.refreshHome),
	setRepoMuted: (repo, muted) => ipcRenderer.invoke(IPC.setRepoMuted, repo, muted),
	markCommitsSeen: (repo, n, head) => ipcRenderer.invoke(IPC.markCommitsSeen, repo, n, head),
	chooseCloneFolder: (repo) => ipcRenderer.invoke(IPC.chooseCloneFolder, repo),
	openGitHubClone: (repo, parent) => ipcRenderer.invoke(IPC.openGitHubClone, repo, parent),
	appClones: () => ipcRenderer.invoke(IPC.appClones),
	deleteAppClone: (repoId) => ipcRenderer.invoke(IPC.deleteAppClone, repoId),
	revealAppClone: (repoId) => ipcRenderer.invoke(IPC.revealAppClone, repoId),
	editors: () => ipcRenderer.invoke(IPC.editors),
	setEditor: (id) => ipcRenderer.invoke(IPC.setEditor, id),
	openInEditor: (repoId, reviewId) => ipcRenderer.invoke(IPC.openInEditor, repoId, reviewId),
	addContextImage: (name, bytes) => ipcRenderer.invoke(IPC.addContextImage, name, bytes),
	contextImage: (id, mediaType) => ipcRenderer.invoke(IPC.contextImage, id, mediaType),
	takeLink: () => ipcRenderer.invoke(IPC.takeLink),
	onLinkOpen: (handler) => {
		const listener = (): void => handler()
		ipcRenderer.on(IPC.linkOpen, listener)
		return () => ipcRenderer.removeListener(IPC.linkOpen, listener)
	},
	onPlaySound: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, sound: SoundId): void => handler(sound)
		ipcRenderer.on(IPC.playSound, listener)
		return () => ipcRenderer.removeListener(IPC.playSound, listener)
	},
	onInboxOpen: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, target: InboxOpen): void => handler(target)
		ipcRenderer.on(IPC.inboxOpen, listener)
		return () => ipcRenderer.removeListener(IPC.inboxOpen, listener)
	},
	onReviewChanged: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, review: Review): void => handler(review)
		ipcRenderer.on(IPC.reviewChanged, listener)
		return () => ipcRenderer.removeListener(IPC.reviewChanged, listener)
	},
	onInboxChanged: (handler) => {
		const listener = (): void => handler()
		ipcRenderer.on(IPC.inboxChanged, listener)
		return () => ipcRenderer.removeListener(IPC.inboxChanged, listener)
	},
	githubSetRepo: (repoId, repo) => ipcRenderer.invoke(IPC.githubSetRepo, repoId, repo),
	searchPrs: (repoId, q, slot) => ipcRenderer.invoke(IPC.searchPrs, repoId, q, slot),
	prDetail: (repoId, n) => ipcRenderer.invoke(IPC.prDetail, repoId, n),
	prGraph: (repoId) => ipcRenderer.invoke(IPC.prGraph, repoId),
	myReviews: (repoId) => ipcRenderer.invoke(IPC.myReviews, repoId),
	branchPr: (repoId, head) => ipcRenderer.invoke(IPC.branchPr, repoId, head),
	publishPlan: (repoId, reviewId) => ipcRenderer.invoke(IPC.publishPlan, repoId, reviewId),
	publishComments: (repoId, reviewId, commentIds, outside) =>
		ipcRenderer.invoke(IPC.publishComments, repoId, reviewId, commentIds, outside),
	submitReview: (repoId, reviewId, event, body) => ipcRenderer.invoke(IPC.submitReview, repoId, reviewId, event, body),
	prDiscussion: (repoId, reviewId) => ipcRenderer.invoke(IPC.prDiscussion, repoId, reviewId),
	baseDrift: (repoId, reviewId) => ipcRenderer.invoke(IPC.baseDrift, repoId, reviewId),
	takeoverInfo: (repoId, reviewId) => ipcRenderer.invoke(IPC.takeoverInfo, repoId, reviewId),
	agentShare: (repoId, reviewId) => ipcRenderer.invoke(IPC.agentShare, repoId, reviewId),
	machineFiles: (repoId, reviewId) => ipcRenderer.invoke(IPC.machineFiles, repoId, reviewId),
	overlappingPrs: (repoId, reviewId) => ipcRenderer.invoke(IPC.overlappingPrs, repoId, reviewId),
	sinceReview: (repoId, reviewId, from) => ipcRenderer.invoke(IPC.sinceReview, repoId, reviewId, from),
	backports: (repoId, reviewId) => ipcRenderer.invoke(IPC.backports, repoId, reviewId),
	autoReviewRecord: (repo, number) => ipcRenderer.invoke(IPC.autoReviewRecord, repo, number),
	prDescription: (repoId, reviewId) => ipcRenderer.invoke(IPC.prDescription, repoId, reviewId),
	headChecks: (repoId, reviewId) => ipcRenderer.invoke(IPC.headChecks, repoId, reviewId),
	prDescriptionPreview: (repoId, reviewId, text) => ipcRenderer.invoke(IPC.prDescriptionPreview, repoId, reviewId, text),
	prDescriptionUpdate: (repoId, reviewId, expected, body) => ipcRenderer.invoke(IPC.prDescriptionUpdate, repoId, reviewId, expected, body),
	replyToThread: (repoId, reviewId, threadId, body, resolve) =>
		ipcRenderer.invoke(IPC.replyToThread, repoId, reviewId, threadId, body, resolve),
	fixedThreads: (repoId, reviewId) => ipcRenderer.invoke(IPC.fixedThreads, repoId, reviewId),
	threadReplies: (repoId, reviewId) => ipcRenderer.invoke(IPC.threadReplies, repoId, reviewId),
	skipThreadReply: (repoId, reviewId, threadId, newest) => ipcRenderer.invoke(IPC.skipThreadReply, repoId, reviewId, threadId, newest),
	fixedPatch: (repoId, reviewId, runId, findingId) => ipcRenderer.invoke(IPC.fixedPatch, repoId, reviewId, runId, findingId),
	mentionable: (repoId, reviewId, query) => ipcRenderer.invoke(IPC.mentionable, repoId, reviewId, query),
	loadPatch: (comparisonId, fileKey, force) => ipcRenderer.invoke(IPC.loadPatch, comparisonId, fileKey, force),
	loadFileLines: (comparisonId, fileKey) => ipcRenderer.invoke(IPC.loadFileLines, comparisonId, fileKey),
	loadFileAt: (comparisonId, path, side) => ipcRenderer.invoke(IPC.loadFileAt, comparisonId, path, side),
	filesAtHead: (comparisonId, paths) => ipcRenderer.invoke(IPC.filesAtHead, comparisonId, paths),
	lookupSymbol: (comparisonId, name, side, kind, from, line) =>
		ipcRenderer.invoke(IPC.lookupSymbol, comparisonId, name, side, kind, from, line),
	lookupImport: (comparisonId, side, from, ref) => ipcRenderer.invoke(IPC.lookupImport, comparisonId, side, from, ref),
	loadReach: (comparisonId) => ipcRenderer.invoke(IPC.loadReach, comparisonId),
	saveReview: (review) => ipcRenderer.invoke(IPC.saveReview, review),
	getAiSettings: () => ipcRenderer.invoke(IPC.aiSettings),
	onAiSettingsChanged: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, view: AiSettingsView): void => handler(view)
		ipcRenderer.on(IPC.aiSettingsChanged, listener)
		return () => ipcRenderer.removeListener(IPC.aiSettingsChanged, listener)
	},
	createConnection: (input) => ipcRenderer.invoke(IPC.aiCreateConnection, input),
	updateConnection: (id, patch) => ipcRenderer.invoke(IPC.aiUpdateConnection, id, patch),
	removeConnection: (id) => ipcRenderer.invoke(IPC.aiRemoveConnection, id),
	setCredential: (id, key, persist) => ipcRenderer.invoke(IPC.aiSetCredential, id, key, persist),
	testConnection: (id) => ipcRenderer.invoke(IPC.aiTestConnection, id),
	refreshModels: () => ipcRenderer.invoke(IPC.aiRefreshModels),
	addModel: (id, model) => ipcRenderer.invoke(IPC.aiAddModel, id, model),
	setModelPrice: (id, model, price) => ipcRenderer.invoke(IPC.aiSetModelPrice, id, model, price),
	aiUsage: (by) => ipcRenderer.invoke(IPC.aiUsage, by),
	aiBudget: () => ipcRenderer.invoke(IPC.aiBudget),
	aiOutcomes: (filter) => ipcRenderer.invoke(IPC.aiOutcomes, filter),
	aiFollowMerged: (repoId) => ipcRenderer.invoke(IPC.aiFollowMerged, repoId),
	setBudgets: (budgets) => ipcRenderer.invoke(IPC.aiSetBudgets, budgets),
	removeModel: (id, model) => ipcRenderer.invoke(IPC.aiRemoveModel, id, model),
	probeModel: (id, model) => ipcRenderer.invoke(IPC.aiProbeModel, id, model),
	selectModel: (selection) => ipcRenderer.invoke(IPC.aiSelectModel, selection),
	selectAskModel: (selection) => ipcRenderer.invoke(IPC.aiSelectAskModel, selection),
	selectHelperModel: (selection) => ipcRenderer.invoke(IPC.aiSelectHelperModel, selection),
	selectCheckerModel: (selection) => ipcRenderer.invoke(IPC.aiSelectCheckerModel, selection),
	setReviewLimits: (limits) => ipcRenderer.invoke(IPC.aiSetLimits, limits),
	setFindingLevels: (levels) => ipcRenderer.invoke(IPC.aiSetLevels, levels),
	askFinding: (reviewId, findingId, question) => ipcRenderer.invoke(IPC.aiAsk, reviewId, findingId, question),
	verifyFinding: (reviewId, findingId) => ipcRenderer.invoke(IPC.aiVerify, reviewId, findingId),
	checkFixed: (reviewId, runId, findingId) => ipcRenderer.invoke(IPC.aiCheckFixed, reviewId, runId, findingId),
	writeFindingTest: (reviewId, findingId) => ipcRenderer.invoke(IPC.aiWriteTest, reviewId, findingId),
	askCode: (reviewId, anchor, question, questionId) => ipcRenderer.invoke(IPC.aiAskCode, reviewId, anchor, question, questionId),
	explainChange: (reviewId) => ipcRenderer.invoke(IPC.aiExplainChange, reviewId),
	conclude: (reviewId, question) => ipcRenderer.invoke(IPC.aiConclude, reviewId, question),
	mergeScore: (repoId, reviewId) => ipcRenderer.invoke(IPC.mergeScore, repoId, reviewId),
	draftReply: (repoId, reviewId, threadId) => ipcRenderer.invoke(IPC.aiDraftReply, repoId, reviewId, threadId),
	aiReplySent: (repoId, textId, draft, sent) => ipcRenderer.invoke(IPC.aiReplySent, repoId, textId, draft, sent),
	flagAiText: (reviewId, textId, flag) => ipcRenderer.invoke(IPC.aiFlagText, reviewId, textId, flag),
	checkAiCitations: (reviewId, textId) => ipcRenderer.invoke(IPC.aiCheckCitations, reviewId, textId),
	draftSummary: (reviewId, event) => ipcRenderer.invoke(IPC.aiDraftSummary, reviewId, event),
	rewriteSummary: (reviewId, event, text, partial) => ipcRenderer.invoke(IPC.aiRewriteSummary, reviewId, event, text, partial),
	agentSetup: () => ipcRenderer.invoke(IPC.agentSetup),
	consistencyPlan: (reviewId) => ipcRenderer.invoke(IPC.aiConsistencyPlan, reviewId),
	checkConsistency: (reviewId) => ipcRenderer.invoke(IPC.aiCheckConsistency, reviewId),
	reviewStyle: () => ipcRenderer.invoke(IPC.reviewStyle),
	buildReviewStyle: () => ipcRenderer.invoke(IPC.buildReviewStyle),
	setReviewStyle: (next) => ipcRenderer.invoke(IPC.setReviewStyle, next),
	settleReviewStyle: (accept) => ipcRenderer.invoke(IPC.settleReviewStyle, accept),
	notesRepos: (repoId) => ipcRenderer.invoke(IPC.notesRepos, repoId),
	reviewerNotes: (key) => ipcRenderer.invoke(IPC.reviewerNotes, key),
	saveReviewerNote: (key, edit) => ipcRenderer.invoke(IPC.saveReviewerNote, key, edit),
	deleteReviewerNote: (key, id) => ipcRenderer.invoke(IPC.deleteReviewerNote, key, id),
	moveReviewerNote: (from, id, to) => ipcRenderer.invoke(IPC.moveReviewerNote, from, id, to),
	noteSuggestions: (key) => ipcRenderer.invoke(IPC.noteSuggestions, key),
	noteChecks: (key) => ipcRenderer.invoke(IPC.noteChecks, key),
	settleNoteSuggestion: (key, id, action) => ipcRenderer.invoke(IPC.settleNoteSuggestion, key, id, action),
	onNoteSuggestionsChanged: (handler) => {
		const listener = (_: unknown, key: string): void => handler(key)
		ipcRenderer.on(IPC.noteSuggestionsChanged, listener)
		return () => ipcRenderer.removeListener(IPC.noteSuggestionsChanged, listener)
	},
	stylePrs: () => ipcRenderer.invoke(IPC.stylePrs),
	setStylePrs: (next) => ipcRenderer.invoke(IPC.setStylePrs, next),
	reviewedPrs: (query) => ipcRenderer.invoke(IPC.reviewedPrs, query),
	deleteCodeQuestion: (reviewId, questionId) => ipcRenderer.invoke(IPC.aiDeleteCodeQuestion, reviewId, questionId),
	gifStatus: () => ipcRenderer.invoke(IPC.gifStatus),
	gifSetKey: (key, persist) => ipcRenderer.invoke(IPC.gifSetKey, key, persist),
	gifRemoveKey: () => ipcRenderer.invoke(IPC.gifRemoveKey),
	gifSearch: (query, offset) => ipcRenderer.invoke(IPC.gifSearch, query, offset ?? 0),
	saveTeam: (team) => ipcRenderer.invoke(IPC.aiSaveTeam, team),
	removeTeam: (id) => ipcRenderer.invoke(IPC.aiRemoveTeam, id),
	selectTeam: (id) => ipcRenderer.invoke(IPC.aiSelectTeam, id),
	mcpSettings: () => ipcRenderer.invoke(IPC.mcpSettings),
	onMcpSettingsChanged: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, view: McpSettingsView): void => handler(view)
		ipcRenderer.on(IPC.mcpSettingsChanged, listener)
		return () => ipcRenderer.removeListener(IPC.mcpSettingsChanged, listener)
	},
	mcpSave: (id, input) => ipcRenderer.invoke(IPC.mcpSave, id, input),
	mcpRemove: (id) => ipcRenderer.invoke(IPC.mcpRemove, id),
	mcpTest: (id, repoId) => ipcRenderer.invoke(IPC.mcpTest, id, repoId),
	mcpSetTools: (id, allowed) => ipcRenderer.invoke(IPC.mcpSetTools, id, allowed),
	mcpClaudeCandidates: (repoId) => ipcRenderer.invoke(IPC.mcpClaudeCandidates, repoId),
	mcpImportClaude: (repoId, keys) => ipcRenderer.invoke(IPC.mcpImportClaude, repoId, keys),
	startAiReview: (reviewId, scope, reviewer, overBudget) => ipcRenderer.invoke(IPC.aiStart, reviewId, scope, reviewer, overBudget === true),
	incrementalOffer: (reviewId, reviewer) => ipcRenderer.invoke(IPC.aiIncremental, reviewId, reviewer),
	estimateRun: (reviewId, reviewer, scope) => ipcRenderer.invoke(IPC.aiEstimate, reviewId, reviewer, scope),
	cancelAiReview: (runId) => ipcRenderer.invoke(IPC.aiCancel, runId),
	retryAiRules: (reviewId, runId, rules) => ipcRenderer.invoke(IPC.aiRetryRules, reviewId, runId, rules),
	clearFindings: (reviewId) => ipcRenderer.invoke(IPC.aiClearFindings, reviewId),
	onAiRunUpdate: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, run: AiRun, name: string): void => handler(run, name)
		ipcRenderer.on(IPC.aiRunUpdate, listener)
		return () => ipcRenderer.removeListener(IPC.aiRunUpdate, listener)
	},
	onAiRunBeat: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, runId: string, beat: RunBeat): void => handler(runId, beat)
		ipcRenderer.on(IPC.aiRunBeat, listener)
		return () => ipcRenderer.removeListener(IPC.aiRunBeat, listener)
	},
	updateStatus: () => ipcRenderer.invoke(IPC.updateStatus),
	onUpdateAvailable: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, update: AppUpdate): void => handler(update)
		ipcRenderer.on(IPC.updateAvailable, listener)
		return () => ipcRenderer.removeListener(IPC.updateAvailable, listener)
	},
	skipUpdate: (version) => ipcRenderer.invoke(IPC.skipUpdate, version),
	systemInfo: () => ipcRenderer.invoke(IPC.systemInfo),
	theme: () => ipcRenderer.invoke(IPC.theme),
	setTheme: (next) => ipcRenderer.invoke(IPC.setTheme, next),
	onThemeChanged: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, next: ThemeSettings): void => handler(next)
		ipcRenderer.on(IPC.themeChanged, listener)
		return () => ipcRenderer.removeListener(IPC.themeChanged, listener)
	},
	onFeedbackOpen: (handler) => {
		const listener = (): void => handler()
		ipcRenderer.on(IPC.feedbackOpen, listener)
		return () => ipcRenderer.removeListener(IPC.feedbackOpen, listener)
	},
	onMergeOpen: (handler) => {
		const listener = (): void => handler()
		ipcRenderer.on(IPC.mergeOpen, listener)
		return () => ipcRenderer.removeListener(IPC.mergeOpen, listener)
	},
	onCellsOpen: (handler) => {
		const listener = (): void => handler()
		ipcRenderer.on(IPC.cellsOpen, listener)
		return () => ipcRenderer.removeListener(IPC.cellsOpen, listener)
	},
	onWhatsNewOpen: (handler) => {
		const listener = (): void => handler()
		ipcRenderer.on(IPC.whatsNewOpen, listener)
		return () => ipcRenderer.removeListener(IPC.whatsNewOpen, listener)
	},
	whatsNewStatus: () => ipcRenderer.invoke(IPC.whatsNewStatus),
	whatsNewSeen: () => ipcRenderer.invoke(IPC.whatsNewSeen),
	releaseNotes: () => ipcRenderer.invoke(IPC.releaseNotes),
	sounds: () => ipcRenderer.invoke(IPC.sounds),
	setSounds: (next) => ipcRenderer.invoke(IPC.setSounds, next),
	keymap: () => ipcRenderer.invoke(IPC.keymap),
	setKeymap: (next) => ipcRenderer.invoke(IPC.setKeymap, next),
	onKeymapChanged: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, next: KeymapOverrides): void => handler(next)
		ipcRenderer.on(IPC.keymapChanged, listener)
		return () => ipcRenderer.removeListener(IPC.keymapChanged, listener)
	},
	keymapRecording: (on) => ipcRenderer.invoke(IPC.keymapRecording, on),
	focusFullScreen: (on) => ipcRenderer.invoke(IPC.focusFullScreen, on),
	onFocusFullScreenLeft: (handler) => {
		const listener = (): void => handler()
		ipcRenderer.on(IPC.focusFullScreenLeft, listener)
		return () => ipcRenderer.removeListener(IPC.focusFullScreenLeft, listener)
	},
	reviewing: () => ipcRenderer.invoke(IPC.reviewing),
	setReviewing: (next) => ipcRenderer.invoke(IPC.setReviewing, next),
	onReviewingChanged: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, next: ReviewingPrefs): void => handler(next)
		ipcRenderer.on(IPC.reviewingChanged, listener)
		return () => ipcRenderer.removeListener(IPC.reviewingChanged, listener)
	},
	commitList: (reviewId) => ipcRenderer.invoke(IPC.commitList, reviewId),
	separateFixups: (reviewId, separate) => ipcRenderer.invoke(IPC.separateFixups, reviewId, separate),
	openCommit: (reviewId, sha) => ipcRenderer.invoke(IPC.openCommit, reviewId, sha),
	commitFileMap: (reviewId, commitId, fileKey) => ipcRenderer.invoke(IPC.commitFileMap, reviewId, commitId, fileKey),
	checkCommit: (reviewId, sha, overBudget) => ipcRenderer.invoke(IPC.checkCommit, reviewId, sha, overBudget),
	startCommitReview: (reviewId, sha, reviewer, overBudget) =>
		ipcRenderer.invoke(IPC.startCommitReview, reviewId, sha, reviewer, overBudget),
	commitRuns: (reviewId) => ipcRenderer.invoke(IPC.commitRuns, reviewId),
	finishCommitReview: (reviewId) => ipcRenderer.invoke(IPC.finishCommitReview, reviewId),
	reviewedUpTo: (reviewId, tips) => ipcRenderer.invoke(IPC.reviewedUpTo, reviewId, tips),
	estimateCommitChecks: (reviewId, shas) => ipcRenderer.invoke(IPC.estimateCommitChecks, reviewId, shas),
	onSidebarToggle: (handler) => {
		const listener = (): void => handler()
		ipcRenderer.on(IPC.sidebarToggle, listener)
		return () => ipcRenderer.removeListener(IPC.sidebarToggle, listener)
	},
	installUpdate: () => ipcRenderer.invoke(IPC.installUpdate),
	onUpdateProgress: (handler) => {
		const listener = (_e: Electron.IpcRendererEvent, fraction: number): void => handler(fraction)
		ipcRenderer.on(IPC.updateProgress, listener)
		return () => ipcRenderer.removeListener(IPC.updateProgress, listener)
	},
	onFlushRequest: (handler) => {
		const listener = (): void => {
			void handler().finally(() => ipcRenderer.send(IPC.flushDone))
		}
		ipcRenderer.on(IPC.flushRequest, listener)
		return () => ipcRenderer.removeListener(IPC.flushRequest, listener)
	},
}

contextBridge.exposeInMainWorld('review', api)
