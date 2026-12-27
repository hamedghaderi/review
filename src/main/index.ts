import { access, mkdir, realpath } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import type { MergeFixInput } from './ai/mergeFix.ts'
import { constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
	app,
	BrowserWindow,
	dialog,
	ipcMain,
	Menu,
	nativeTheme,
	net,
	Notification,
	powerMonitor,
	protocol,
	safeStorage,
	shell,
	type IpcMainInvokeEvent,
} from 'electron'
import { reviewName } from '../shared/findings.ts'
import { storedSounds, type SoundEvent, type SoundPrefs } from '../shared/sounds.ts'
import {
	IPC,
	MAX_STEP_COMMITS,
	type AiRun,
	type AgentSetup,
	type AppUpdate,
	type BudgetView,
	type InboxOpen,
	type Result,
	type ReviewingPrefs,
} from '../shared/types.ts'
import { sdkAdapters } from './ai/adapters.ts'
import { ConnectionService } from './ai/connections.ts'
import { UsageLog } from './ai/usage.ts'
import { checkBudget, hasBudgets, type BudgetCheck } from './ai/budget.ts'
import { AiController } from './ai/controller.ts'
import { CredentialService } from './ai/credentials.ts'
import { McpService } from './ai/mcp.ts'
import { AppFail, env as gitEnv, setAppCloneRoots, setManagedClones } from './git.ts'
import { editorChoice, findEditors, launchEditor, pickEditor } from './editors.ts'
import { watchKey, type HomeInbox } from '../shared/inbox.ts'
import { ghCli } from './ghcli.ts'
import { GitHubService } from './github.ts'
import { AutoReviewer } from './autoReview.ts'
import { InboxWatcher, type RepoEvent, type WatchEvent } from './inboxWatch.ts'
import { GiphyService } from './giphy.ts'
import { ReviewService } from './service.ts'
import { ReviewStore } from './store.ts'
import { parseKeymap, resolveKeymap, toAccelerator, type KeymapOverrides } from '../shared/keymap.ts'
import { APPEARANCES, DEFAULT_THEME, nextScale, parseTheme, THEMES, themeBackground, type ThemeSettings } from '../shared/theme.ts'
import { LINK_SCHEME, linkInArgs, parsePrLink, type PrLink } from '../shared/link.ts'
import { download, extractMacApp, newerRelease, releaseNotes, RELEASES_URL, SWAP_SCRIPT, type Release } from './update.ts'
import { whatsNewOnStart, type NotesRange } from '../shared/releases.ts'
import { MEDIA_SCHEME, ReleaseMedia } from './releaseMedia.ts'
import {
	apiKey,
	bool,
	branchRef,
	browserState,
	compareTarget,
	githubRepo,
	notificationPrefs,
	soundPrefs,
	reviewStyleEdit,
	reviewerNoteEdit,
	notesKey,
	noteSuggestionAction,
	stylePrList,
	reviewedPrQuery,
	githubToken,
	prNumber,
	prDescriptionText,
	prQuery,
	reviewBody,
	reviewEvent,
	comparisonId,
	commitSha,
	repoPath,
	repoPaths,
	symbolName,
	flagInput,
	pyImportRef,
	connectionId,
	connectionPatch,
	modelId,
	modelPrice,
	modelSelection,
	newConnection,
	findingLevels,
	mcpKeys,
	mcpServerInput,
	mcpToolNames,
	reviewerChoice,
	reviewLimits,
	reviewRules,
	reviewTeam,
	str,
	usagePeriod,
	outcomeFilter,
	budgetSettings,
} from './validate.ts'
import { MAX_REWRITE_CHARS } from './ai/rewrite.ts'
import { agentSetup } from './agentServer.ts'

let win: BrowserWindow | null = null
// Focus mode made the window full screen (it wasn't already), so leaving focus mode gives it back.
let fullScreenByFocus = false
const runStatus = new Map<string, AiRun['status']>() // runs seen running, so their end can play a sound
const lateMembers = new Map<string, Array<string>>() // finished runs whose members they didn't wait for are still reviewing
let service: ReviewService
let store: ReviewStore
let ai: AiController
/** Whether a commit after a merge fixed something, and how serious (issue #328), with the model for questions. */
const judgeMergeFix = (repoId: string, input: MergeFixInput) => ai.judgeMergeFix(repoId, input, connections.view().questionModel)
let connections: ConnectionService
let credentials: CredentialService
let mcp: McpService
let github: GitHubService
let watcher: InboxWatcher
let autoReviewer: AutoReviewer
let giphy: GiphyService
let usage: UsageLog
let quitting = false
let recording = false // a new shortcut is being recorded in Settings › Keymap
const IS_MAC = process.platform === 'darwin'
// How old a connection's model list may be before it is re-listed in the background, and when the model picker opens.
const MODELS_MAX_AGE_MS = 5 * 60_000
const PICKER_MODELS_MAX_AGE_MS = 30_000

app.on('before-quit', () => (quitting = true))

// A packaged app gets its icon from the bundle (build/icon.icns, .ico); a development run shows Electron's unless told.
const devIcon = app.isPackaged ? undefined : join(__dirname, '../../build/icons/512x512.png')

const rendererUrl = process.env.ELECTRON_RENDERER_URL
const rendererFile = join(__dirname, '../renderer/index.html')

// Images and videos in Review's release notes reach the window through this scheme only (see ReleaseMedia).
const releaseMedia = new ReleaseMedia()
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } }])

// Pull request links from a browser (review-code://open/owner/repo/pull/n). One instance handles them all: a second
// launch (Windows and Linux pass the link on its command line) hands its link over and quits.
const primary = app.requestSingleInstanceLock()
let pendingLink: PrLink | null = null
if (!primary) app.quit()
else {
	app.on('second-instance', (_e, argv) => {
		const link = linkInArgs(argv)
		if (link) receiveLink(link)
		else if (app.isReady()) focusWindow(() => {})
	})
	// macOS delivers links as events, the first one possibly before the app is ready.
	app.on('open-url', (e, url) => {
		e.preventDefault()
		receiveLink(url)
	})
	receiveLink(linkInArgs(process.argv))
	// Installers register the scheme too; a development build would register the bare Electron binary instead.
	if (app.isPackaged) app.setAsDefaultProtocolClient(LINK_SCHEME)
}

/** Keeps the newest valid link for the window to take; anything else that arrives under the scheme is ignored. */
function receiveLink(raw: string | null): void {
	const link = raw ? parsePrLink(raw) : null
	if (!link) return
	pendingLink = link
	// Before the window exists, the renderer takes the link when it starts.
	if (app.isReady()) focusWindow((w) => w.webContents.send(IPC.linkOpen))
}

function trustedSender(e: IpcMainInvokeEvent): boolean {
	if (!win || e.sender !== win.webContents || !e.senderFrame || e.senderFrame !== win.webContents.mainFrame) return false
	const url = e.senderFrame.url
	if (rendererUrl) return new URL(url).origin === new URL(rendererUrl).origin
	return url.split('#')[0] === pathToFileURL(rendererFile).href
}

function handle<A extends Array<unknown>, T>(channel: string, fn: (...args: A) => Promise<T>): void {
	ipcMain.handle(channel, async (e, ...args): Promise<Result<T>> => {
		if (!trustedSender(e)) return { ok: false, error: { code: 'invalid-input', message: 'Untrusted sender.' } }
		try {
			return { ok: true, value: await fn(...(args as A)) }
		} catch (err) {
			if (err instanceof AppFail) return { ok: false, error: err.toError() }
			console.error(`[${channel}]`, err)
			return { ok: false, error: { code: 'git-failed', message: err instanceof Error ? err.message : String(err) } }
		}
	})
}

// The header Git uses for the app's own clones, kept only in memory and following the GitHub connection.
let cloneAuth: string | null = null
// The folder last picked for a clone; cloning goes only there.
let chosenCloneParent: string | null = null
async function refreshCloneAuth(): Promise<void> {
	cloneAuth = await github.gitAuthHeader()
}

function registerIpc(): void {
	handle(IPC.openRepository, async () => {
		const r = await dialog.showOpenDialog(win!, { title: 'Open repository', properties: ['openDirectory'] })
		if (r.canceled || !r.filePaths[0]) return null
		return service.open(r.filePaths[0])
	})
	handle(IPC.restoreLast, () => service.restoreLast())
	handle(IPC.refreshRepo, (repoId: unknown) => service.refresh(str(repoId, 'repository')))
	handle(IPC.loadComparison, (repoId: unknown, target: unknown) => service.loadComparison(str(repoId, 'repository'), compareTarget(target)))
	handle(IPC.probeTarget, (repoId: unknown, reviewId: unknown) => service.probeTarget(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.branchPreview, (repoId: unknown, head: unknown, base: unknown) =>
		service.branchPreview(str(repoId, 'repository'), branchRef(head), branchRef(base, 'base branch')),
	)
	handle(IPC.saveBrowserState, (repoId: unknown, state: unknown) =>
		service.saveBrowserState(str(repoId, 'repository'), browserState(state)),
	)
	handle(IPC.cancelOpen, async () => service.cancelOpen())

	// GitHub. The token goes in once and is never returned; every handler answers with the secret-free status.
	handle(IPC.githubStatus, async () => github.status())
	handle(IPC.githubSetToken, async (token: unknown, persist: unknown) => {
		await github.setToken(githubToken(token), bool(persist, 'persist'))
		return github.status()
	})
	handle(IPC.githubDisconnect, async () => {
		await github.disconnect()
		return github.status()
	})
	handle(IPC.githubVerify, async () => {
		await github.verify()
		return github.status()
	})
	handle(IPC.githubUseCli, async (enabled: unknown) => {
		await github.useCli(bool(enabled, 'enabled'))
		return github.status()
	})
	handle(IPC.githubSetNotifications, async (prefs: unknown) => {
		await github.setNotifications(notificationPrefs(prefs))
		void watcher.check()
		return github.status()
	})
	handle(IPC.githubSetAutoReview, async (enabled: unknown) => {
		await github.setAutoReview(bool(enabled, 'automatic review'))
		void watcher.check()
		return github.status()
	})
	handle(IPC.githubSetAutoReviewCommits, async (enabled: unknown) => {
		await github.setAutoReviewCommits(bool(enabled, 'automatic review of new commits'))
		return github.status()
	})
	handle(IPC.githubSetAutoReviewSubmit, async (submit: unknown) => {
		await github.setAutoReviewSubmit(bool(submit, 'automatic review submit setting'))
		return github.status()
	})
	handle(IPC.githubTestNotification, async () => {
		await present(
			new Notification({
				title: 'Review requested: example#123',
				body: 'This is what a review-request notification looks like\nby the Review app',
				silent: playSound('request'),
			}),
			null,
		)
		return github.status()
	})
	handle(IPC.updateStatus, async () => pendingUpdate())
	handle(IPC.systemInfo, async () => systemInfo())
	handle(IPC.theme, async () => currentTheme())
	handle(IPC.setTheme, async (raw: unknown) => setTheme(parseTheme(raw)))
	handle(IPC.sounds, async () => currentSounds())
	handle(IPC.setSounds, async (raw: unknown) => {
		const next = soundPrefs(raw)
		await store.update((d) => void (d.sounds = next))
		return next
	})
	handle(IPC.reviewing, async () => currentReviewing())
	handle(IPC.setReviewing, async (raw: unknown) => {
		const o = raw as { stepCommits?: unknown; offerWalk?: unknown; autoConclusion?: unknown } | null
		const on = bool(o?.stepCommits, 'step through commits')
		const offer = o?.offerWalk === undefined ? false : bool(o.offerWalk, 'offer a walkthrough')
		const conclude = o?.autoConclusion === undefined ? true : bool(o.autoConclusion, 'write the conclusion')
		await store.update((d) => {
			if (on) d.stepCommits = true
			else delete d.stepCommits
			if (offer) d.offerWalk = true
			else delete d.offerWalk
			if (conclude) delete d.autoConclusion
			else d.autoConclusion = false
		})
		const next = currentReviewing()
		for (const w of BrowserWindow.getAllWindows()) w.webContents.send(IPC.reviewingChanged, next)
		return next
	})
	handle(IPC.commitList, (rid: unknown) => service.commitList(comparisonId(rid)))
	handle(IPC.separateFixups, (rid: unknown, separate: unknown) =>
		service.separateFixupCommits(comparisonId(rid), bool(separate, 'separate')),
	)
	handle(IPC.openCommit, (rid: unknown, sha: unknown) => service.openCommit(comparisonId(rid), commitSha(sha)))
	handle(IPC.commitFileMap, (rid: unknown, cid: unknown, key: unknown) =>
		service.commitFileMap(comparisonId(rid), comparisonId(cid), str(key, 'file')),
	)
	handle(IPC.checkCommit, async (rid: unknown, sha: unknown, overBudget: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		return service.checkCommit(comparisonId(rid), commitSha(sha), selection, overBudget === true)
	})
	handle(IPC.estimateCommitChecks, async (rid: unknown, shas: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		if (!Array.isArray(shas) || shas.length > MAX_STEP_COMMITS) throw new AppFail('invalid-input', 'Invalid commits.')
		return service.estimateCommitChecks(comparisonId(rid), shas.map(commitSha), selection)
	})
	handle(IPC.keymap, async () => store.read().keymap ?? {})
	handle(IPC.setKeymap, async (raw: unknown) => setKeymap(parseKeymap(raw, IS_MAC)))
	handle(IPC.keymapRecording, async (on: unknown) => {
		recording = on === true
		setMenu()
		return recording
	})
	handle(IPC.focusFullScreen, async (on: unknown) => {
		const w = win
		if (!w || w.isDestroyed()) return false
		if (on === true) {
			if (!w.isFullScreen()) {
				fullScreenByFocus = true
				w.setFullScreen(true)
			}
		} else if (fullScreenByFocus) {
			fullScreenByFocus = false // first, so the leave event below doesn't end focus mode a second time
			w.setFullScreen(false)
		}
		return true
	})
	handle(IPC.installUpdate, async () => {
		await installUpdate()
		return true
	})
	handle(IPC.whatsNewStatus, async () => whatsNew)
	handle(IPC.whatsNewSeen, async () => {
		whatsNew = null
		if (runningVersion) await store.update((d) => void (d.seenVersion = runningVersion!))
	})
	// Read once per run; a failed read is tried again next time.
	handle(IPC.releaseNotes, async () => {
		notes ??= releaseNotes()
			.then((list) => list.map((n) => ({ ...n, html: releaseMedia.rewrite(n.html) })))
			.catch((e: unknown) => {
				notes = null
				throw e
			})
		return notes
	})
	handle(IPC.skipUpdate, async (version: unknown) => {
		const v = str(version, 'version', 64)
		await store.update((d) => void (d.skippedVersion = v))
		return true
	})
	handle(IPC.markPrSeen, (repoId: unknown, n: unknown) => service.markPrSeen(str(repoId, 'repository'), prNumber(n)))
	handle(IPC.openKnownRepo, (repoId: unknown) => service.openKnown(str(repoId, 'repository')))
	handle(IPC.closeRepoTab, (repoId: unknown) => service.closeTab(str(repoId, 'repository')))
	handle(IPC.repoTabs, async () => service.tabs())
	handle(IPC.chooseCloneFolder, async (repo: unknown) => {
		const name = githubRepo(repo)
		const r = await dialog.showOpenDialog(win!, {
			title: `Clone ${name}`,
			message: `Choose a folder. The clone goes in a new “${name.split('/')[1]}” folder inside it.`,
			buttonLabel: 'Clone here',
			defaultPath: store.read().cloneParent ?? app.getPath('home'),
			properties: ['openDirectory', 'createDirectory'],
		})
		if (r.canceled || !r.filePaths[0]) return null
		chosenCloneParent = await realpath(r.filePaths[0])
		return chosenCloneParent
	})
	handle(IPC.openGitHubClone, async (repo: unknown, parent: unknown) => {
		const name = githubRepo(repo)
		// Only ever where you just chose in the folder picker.
		if (typeof parent !== 'string' || parent !== chosenCloneParent)
			throw new AppFail('invalid-input', 'Choose the folder to clone into first.')
		await refreshCloneAuth()
		return service.openGitHubClone(name, parent)
	})
	handle(IPC.appClones, () => service.appClones())
	handle(IPC.deleteAppClone, async (repoId: unknown) => {
		const id = str(repoId, 'repository')
		const { root, repo, missing } = await service.appCloneOf(id)
		const forget = 'The app also forgets this repository and its reviews, including comments you have not published.'
		const { response } = await dialog.showMessageBox(win!, {
			type: 'warning',
			buttons: [missing ? 'Forget it' : 'Move to Trash', 'Cancel'],
			defaultId: 1,
			cancelId: 1,
			message: `Delete the app's clone of ${repo}?`,
			detail: missing ? `${root} is already gone. ${forget}` : `${root} moves to the Trash. ${forget}`,
		})
		if (response !== 0) return { deleted: false, tabs: service.tabs() }
		return { deleted: true, tabs: await service.deleteAppClone(id, (p) => shell.trashItem(p)) }
	})
	handle(IPC.revealAppClone, async (repoId: unknown) => {
		shell.showItemInFolder((await service.appCloneOf(str(repoId, 'repository'))).root)
		return true
	})
	// Looked for on each call: cheap, and an editor installed while Review runs shows up without a restart.
	const installedEditors = () =>
		findEditors(process.platform, homedir(), gitEnv.PATH ?? '', (p) =>
			access(p).then(
				() => true,
				() => false,
			),
		)
	handle(IPC.editors, async () => editorChoice(await installedEditors(), store.read().editor))
	handle(IPC.setEditor, async (raw: unknown) => {
		const found = await installedEditors()
		const id = str(raw, 'editor')
		if (!found.some((e) => e.id === id)) throw new AppFail('invalid-input', 'That editor is not installed.')
		await store.update((d) => void (d.editor = id))
		return editorChoice(found, id)
	})
	handle(IPC.openInEditor, async (repoId: unknown, reviewId: unknown) => {
		const found = await installedEditors()
		let editor = pickEditor(found, store.read().editor)
		if (!editor) throw new AppFail('not-found', 'No supported editor was found. Settings › Editor lists the ones Review knows.')
		// With several installed and none chosen (or the chosen one gone), the click asks once and remembers.
		if (found.length > 1 && !found.some((e) => e.id === store.read().editor)) {
			const { response } = await dialog.showMessageBox(win!, {
				type: 'question',
				buttons: [...found.map((e) => e.label), 'Cancel'],
				cancelId: found.length,
				message: 'Open pull requests in which editor?',
				detail: 'Review remembers your choice. You can change it in Settings › Editor.',
			})
			if (response === found.length) return false
			editor = found[response]
			await store.update((d) => void (d.editor = editor!.id))
		}
		await launchEditor(editor, await service.prWorktree(str(repoId, 'repository'), comparisonId(reviewId)), process.platform)
		return true
	})
	handle(IPC.homeInbox, async () => service.homeInbox())
	handle(IPC.refreshHome, async () => {
		await watcher.check()
		return service.homeInbox()
	})
	handle(IPC.markCommitsSeen, (repo: unknown, n: unknown, head: unknown) => markCommitsSeen(githubRepo(repo), prNumber(n), commitSha(head)))
	handle(IPC.setRepoMuted, async (repo: unknown, muted: unknown) => {
		const home = await service.setRepoMuted(githubRepo(repo), bool(muted, 'muted'))
		void watcher.check() // the badge follows
		return home
	})
	handle(IPC.takeLink, async () => {
		const link = pendingLink
		pendingLink = null
		return link ? { ...link, repoId: service.knownGitHubRepos().get(link.repo.toLowerCase()) ?? null } : null
	})
	handle(IPC.addContextImage, (name: unknown, bytes: unknown) => {
		if (!(bytes instanceof Uint8Array)) throw new AppFail('invalid-input', 'Invalid image.')
		return service.addContextImage(typeof name === 'string' ? name : 'image', bytes)
	})
	handle(IPC.contextImage, (id: unknown, mediaType: unknown) => service.contextImage(str(id, 'image id', 64), mediaType))
	handle(IPC.githubSetRepo, (repoId: unknown, repo: unknown) => service.setGitHubRepo(str(repoId, 'repository'), githubRepo(repo)))
	handle(IPC.searchPrs, (repoId: unknown, q: unknown, slot: unknown) =>
		service.searchPrs(str(repoId, 'repository'), prQuery(q), slot === 'palette' ? 'palette' : 'list'),
	)
	handle(IPC.prDetail, (repoId: unknown, n: unknown) => service.prDetail(str(repoId, 'repository'), prNumber(n)))
	handle(IPC.prGraph, (repoId: unknown) => service.prGraph(str(repoId, 'repository')))
	handle(IPC.myReviews, (repoId: unknown) => service.myReviews(str(repoId, 'repository')))

	handle(IPC.branchPr, (repoId: unknown, head: unknown) => service.branchPr(str(repoId, 'repository'), branchRef(head)))

	handle(IPC.prDiscussion, (repoId: unknown, reviewId: unknown) => service.prDiscussion(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.baseDrift, (repoId: unknown, reviewId: unknown) => service.baseDrift(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.takeoverInfo, (repoId: unknown, reviewId: unknown) => service.takeoverInfo(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.agentShare, (repoId: unknown, reviewId: unknown) => service.agentShare(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.machineFiles, (repoId: unknown, reviewId: unknown) => service.machineFiles(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.overlappingPrs, (repoId: unknown, reviewId: unknown) =>
		service.overlappingPrs(str(repoId, 'repository'), comparisonId(reviewId)),
	)
	handle(IPC.backports, (repoId: unknown, reviewId: unknown) => service.backports(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.sinceReview, (repoId: unknown, reviewId: unknown, from: unknown) =>
		service.sinceReview(str(repoId, 'repository'), comparisonId(reviewId), str(from, 'commit')),
	)
	// What automatic review did on a pull request, for the review's banner (its follow-up rounds, issue #166).
	handle(IPC.autoReviewRecord, async (repo: unknown, number: unknown) => {
		const n = Number(number)
		if (!Number.isInteger(n) || n < 1) throw new AppFail('invalid-input', 'Invalid pull request number.')
		return store.read().autoReviews?.[watchKey({ repo: str(repo, 'repository'), number: n })] ?? null
	})
	handle(IPC.prDescription, (repoId: unknown, reviewId: unknown) =>
		service.prDescription(str(repoId, 'repository'), comparisonId(reviewId)),
	)
	handle(IPC.headChecks, (repoId: unknown, reviewId: unknown) => service.headChecks(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.mergeScore, (repoId: unknown, reviewId: unknown) => service.mergeScore(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.prDescriptionPreview, (repoId: unknown, reviewId: unknown, text: unknown) =>
		service.previewDescription(str(repoId, 'repository'), comparisonId(reviewId), prDescriptionText(text)),
	)
	handle(IPC.prDescriptionUpdate, (repoId: unknown, reviewId: unknown, expected: unknown, body: unknown) =>
		service.updateDescription(
			str(repoId, 'repository'),
			comparisonId(reviewId),
			prDescriptionText(expected, 'previous description'),
			prDescriptionText(body),
		),
	)

	// Publishing to GitHub. Only explicit user actions reach these; automatic review (off by default) publishes from the main process.
	handle(IPC.publishPlan, (repoId: unknown, reviewId: unknown) => service.publishPlan(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.publishComments, (repoId: unknown, reviewId: unknown, commentIds: unknown, outside: unknown) => {
		if (!Array.isArray(commentIds) || commentIds.length > 500) throw new AppFail('invalid-input', 'Invalid comment ids.')
		return service.publishComments(
			str(repoId, 'repository'),
			comparisonId(reviewId),
			commentIds.map((id) => str(id, 'comment id', 128)),
			outside === 'file' ? 'file' : 'skip',
		)
	})
	handle(IPC.submitReview, (repoId: unknown, reviewId: unknown, event: unknown, body: unknown) =>
		service.submitReview(str(repoId, 'repository'), comparisonId(reviewId), reviewEvent(event), reviewBody(body)),
	)
	handle(IPC.mentionable, (repoId: unknown, reviewId: unknown, query: unknown) =>
		service.mentionable(str(repoId, 'repository'), comparisonId(reviewId), typeof query === 'string' ? query.slice(0, 39) : ''),
	)
	handle(IPC.fixedThreads, (repoId: unknown, reviewId: unknown) => service.fixedThreads(str(repoId, 'repository'), comparisonId(reviewId)))
	handle(IPC.threadReplies, (repoId: unknown, reviewId: unknown) =>
		service.threadReplies(str(repoId, 'repository'), comparisonId(reviewId)),
	)
	handle(IPC.skipThreadReply, (repoId: unknown, reviewId: unknown, threadId: unknown, newest: unknown) =>
		service.skipThreadReply(str(repoId, 'repository'), comparisonId(reviewId), str(threadId, 'thread'), str(newest, 'comment')),
	)
	handle(IPC.fixedPatch, (repoId: unknown, reviewId: unknown, runId: unknown, findingId: unknown) =>
		service.fixedPatch(str(repoId, 'repository'), comparisonId(reviewId), str(runId, 'run id', 64), str(findingId, 'finding id', 64)),
	)
	handle(IPC.replyToThread, (repoId: unknown, reviewId: unknown, threadId: unknown, body: unknown, resolve: unknown) =>
		service.replyToThread(
			str(repoId, 'repository'),
			comparisonId(reviewId),
			str(threadId, 'thread id', 128),
			reviewBody(body),
			bool(resolve, 'resolve'),
		),
	)
	handle(IPC.loadPatch, (cid: unknown, key: unknown, force: unknown) =>
		service.loadPatch(comparisonId(cid), str(key, 'file'), bool(force, 'force')),
	)
	handle(IPC.loadFileLines, (cid: unknown, key: unknown) => service.loadFileLines(comparisonId(cid), str(key, 'file')))
	handle(IPC.loadFileAt, (cid: unknown, path: unknown, side: unknown) =>
		service.loadFileAt(comparisonId(cid), repoPath(path), side === 'old' ? 'old' : 'new'),
	)
	handle(IPC.filesAtHead, (cid: unknown, paths: unknown) => service.filesAtHead(comparisonId(cid), repoPaths(paths)))
	handle(IPC.lookupSymbol, (cid: unknown, name: unknown, side: unknown, kind: unknown, from: unknown, line: unknown) =>
		service.lookupSymbol(comparisonId(cid), symbolName(name), side === 'old' ? 'old' : 'new', kind === 'uses' ? 'uses' : 'definition', {
			path: from == null ? null : repoPath(from),
			line: Number.isSafeInteger(line) && (line as number) > 0 ? (line as number) : null,
		}),
	)
	handle(IPC.lookupImport, (cid: unknown, side: unknown, from: unknown, ref: unknown) =>
		service.lookupImport(comparisonId(cid), side === 'old' ? 'old' : 'new', from === null ? null : repoPath(from), pyImportRef(ref)),
	)
	handle(IPC.loadReach, (cid: unknown) => service.loadReach(comparisonId(cid)))
	handle(IPC.saveReview, (review: unknown) => service.saveReview(review))
	handle(IPC.aiStart, (reviewId: unknown, scope: unknown, reviewer: unknown, overBudget: unknown) => {
		const choice = reviewerChoice(reviewer)
		connections.checkChoice(choice)
		return service.startAi(comparisonId(reviewId), scope, choice, overBudget === true)
	})
	handle(IPC.startCommitReview, (reviewId: unknown, sha: unknown, reviewer: unknown, overBudget: unknown) => {
		const choice = reviewerChoice(reviewer)
		connections.checkChoice(choice)
		return service.startCommitReview(comparisonId(reviewId), commitSha(sha), choice, overBudget === true)
	})
	handle(IPC.commitRuns, async (reviewId: unknown) => service.commitRuns(comparisonId(reviewId)))
	handle(IPC.finishCommitReview, (reviewId: unknown) =>
		answered(service.finishCommitReview(comparisonId(reviewId)), 'The commit-by-commit review'),
	)
	handle(IPC.reviewedUpTo, (reviewId: unknown, tips: unknown) => {
		if (!Array.isArray(tips) || tips.length > 50) throw new AppFail('invalid-input', 'Invalid commits.')
		return service.reviewedUpTo(comparisonId(reviewId), tips.map(commitSha))
	})
	handle(IPC.aiEstimate, async (reviewId: unknown, reviewer: unknown, scope: unknown) =>
		service.estimateAi(comparisonId(reviewId), reviewerChoice(reviewer), scope),
	)
	handle(IPC.aiIncremental, async (reviewId: unknown, reviewer: unknown) =>
		service.incrementalOffer(comparisonId(reviewId), reviewerChoice(reviewer)),
	)
	handle(IPC.aiCancel, async (runId: unknown) => ai.cancel(str(runId, 'run id', 64)))
	handle(IPC.gifStatus, async () => giphy.status())
	handle(IPC.gifSetKey, (key: unknown, persist: unknown) => giphy.setKey(str(key, 'GIPHY API key', 200), bool(persist, 'remember setting')))
	handle(IPC.gifRemoveKey, () => giphy.removeKey())
	handle(IPC.gifSearch, (query: unknown, offset: unknown) =>
		giphy.find(typeof query === 'string' ? query.slice(0, 200) : '', typeof offset === 'number' ? offset : -1),
	)
	// Questions go to the model picked for them; a finding without one goes to the model that raised it.
	handle(IPC.aiAsk, (reviewId: unknown, findingId: unknown, question: unknown) =>
		answered(
			service.askFinding(
				comparisonId(reviewId),
				str(findingId, 'finding id', 64),
				str(question, 'question', 4000),
				connections.pickedAskModel(),
			),
			'The answer about a finding',
		),
	)
	handle(IPC.aiVerify, (reviewId: unknown, findingId: unknown) =>
		service.verifyFinding(comparisonId(reviewId), str(findingId, 'finding id', 64), connections.pickedAskModel()),
	)
	handle(IPC.aiCheckFixed, (reviewId: unknown, runId: unknown, findingId: unknown) =>
		service.checkFixed(comparisonId(reviewId), str(runId, 'run id', 64), str(findingId, 'finding id', 64), connections.pickedAskModel()),
	)
	handle(IPC.aiWriteTest, (reviewId: unknown, findingId: unknown) =>
		service.writeTest(comparisonId(reviewId), str(findingId, 'finding id', 64), connections.pickedAskModel()),
	)
	handle(IPC.aiAskCode, async (reviewId: unknown, anchor: unknown, question: unknown, questionId: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first.')
		return answered(
			service.askCode(
				comparisonId(reviewId),
				anchor,
				str(question, 'question', 4000),
				questionId === null ? null : str(questionId, 'question id', 64),
				selection,
			),
			'The answer about the code you selected',
		)
	})
	handle(IPC.aiExplainChange, async (reviewId: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		return answered(service.explainChange(comparisonId(reviewId), selection), 'What this change is for')
	})
	handle(IPC.aiConclude, async (reviewId: unknown, question: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		const q = question === null ? null : str(question, 'question', 4000)
		const rid = comparisonId(reviewId)
		// The conclusion written after a run: the run's notification, held until now, says both at once.
		if (q === null && awaitConclusion(rid)) {
			let written = false
			try {
				const c = await service.conclude(rid, null, selection)
				written = !c.messages[0]?.error
				return c
			} finally {
				releaseRun(rid, written ? 'ready' : 'failed')
			}
		}
		return answered(service.conclude(rid, q, selection), q === null ? 'The conclusion on this change' : 'The answer about the conclusion')
	})
	handle(IPC.aiDraftReply, async (repoId: unknown, reviewId: unknown, threadId: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		return answered(
			service.draftReply(str(repoId, 'repository'), comparisonId(reviewId), str(threadId, 'thread id', 128), selection),
			'Your drafted reply',
		)
	})
	handle(IPC.aiReplySent, (repoId: unknown, textId: unknown, draft: unknown, sent: unknown) =>
		service.replySent(str(repoId, 'repository'), str(textId, 'draft id', 128), str(draft, 'draft', 100_000), str(sent, 'reply', 100_000)),
	)
	handle(IPC.aiFlagText, (reviewId: unknown, textId: unknown, flag: unknown) =>
		service.flagAiText(comparisonId(reviewId), str(textId, 'text id', 128), flagInput(flag)),
	)
	handle(IPC.aiCheckCitations, (reviewId: unknown, textId: unknown) =>
		service.checkAiCitations(comparisonId(reviewId), str(textId, 'text id', 128)),
	)
	handle(IPC.aiDraftSummary, async (reviewId: unknown, event: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		return answered(service.draftSummary(comparisonId(reviewId), reviewEvent(event), selection), 'Your drafted review summary')
	})
	handle(IPC.aiRewriteSummary, async (reviewId: unknown, event: unknown, text: unknown, partial: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		const body = str(text, 'text', MAX_REWRITE_CHARS)
		if (!body.trim()) throw new AppFail('invalid-input', 'There is no text to rewrite.')
		return answered(
			service.rewriteSummary(comparisonId(reviewId), reviewEvent(event), body, bool(partial, 'partial'), selection),
			'Your rewritten review summary',
		)
	})
	handle(IPC.aiConsistencyPlan, async (reviewId: unknown) => service.consistencyPlan(comparisonId(reviewId)))
	handle(IPC.aiCheckConsistency, async (reviewId: unknown) => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		return answered(service.checkConsistency(comparisonId(reviewId), selection), 'Verdict consistency check')
	})
	// Review's own binary in Node mode runs the agent server, which reads this app's data folder (issue #200).
	handle(IPC.agentSetup, async (): Promise<AgentSetup> =>
		agentSetup({
			platform: process.platform,
			env: process.env,
			execPath: process.execPath,
			appPath: app.getAppPath(),
			userData: app.getPath('userData'),
			home: homedir(),
			exists: existsSync,
			packaged: app.isPackaged,
		}),
	)
	handle(IPC.reviewStyle, async () => service.reviewStyle())
	handle(IPC.buildReviewStyle, async () => {
		const selection = connections.view().questionModel
		if (!selection) throw new AppFail('ai-unavailable', 'Choose a model for questions first, in Settings › AI.')
		return service.buildReviewStyle(selection)
	})
	handle(IPC.setReviewStyle, async (raw: unknown) => service.setReviewStyle(reviewStyleEdit(raw)))
	handle(IPC.settleReviewStyle, async (accept: unknown) => service.settleReviewStyle(bool(accept, 'accept')))
	handle(IPC.notesRepos, async (repoId: unknown) => service.notesRepos(repoId === null ? null : str(repoId, 'repository')))
	handle(IPC.reviewerNotes, async (key: unknown) => service.reviewerNotes(notesKey(key)))
	handle(IPC.saveReviewerNote, async (key: unknown, raw: unknown) => service.saveReviewerNote(notesKey(key), reviewerNoteEdit(raw)))
	handle(IPC.deleteReviewerNote, async (key: unknown, id: unknown) => service.deleteReviewerNote(notesKey(key), str(id, 'note id', 128)))
	handle(IPC.moveReviewerNote, async (from: unknown, id: unknown, to: unknown) =>
		service.moveReviewerNote(notesKey(from), str(id, 'note id', 128), notesKey(to)),
	)
	handle(IPC.noteSuggestions, async (key: unknown) => service.noteSuggestions(notesKey(key)))
	handle(IPC.noteChecks, async (key: unknown) => service.noteChecks(notesKey(key)))
	handle(IPC.settleNoteSuggestion, async (key: unknown, id: unknown, action: unknown) =>
		service.settleNoteSuggestion(notesKey(key), str(id, 'suggestion id', 128), noteSuggestionAction(action)),
	)
	handle(IPC.stylePrs, async () => service.stylePrs())
	handle(IPC.setStylePrs, async (raw: unknown) => service.setStylePrs(stylePrList(raw)))
	handle(IPC.reviewedPrs, async (query: unknown) => service.reviewedPrs(reviewedPrQuery(query)))
	handle(IPC.aiDeleteCodeQuestion, (reviewId: unknown, questionId: unknown) =>
		service.deleteCodeQuestion(comparisonId(reviewId), str(questionId, 'question id', 64)),
	)
	handle(IPC.aiRetryRules, (reviewId: unknown, runId: unknown, rules: unknown) =>
		service.retryAiRules(comparisonId(reviewId), str(runId, 'run id', 64), reviewRules(rules)),
	)
	handle(IPC.aiClearFindings, (reviewId: unknown) => service.clearFindings(comparisonId(reviewId)))

	// Provider settings. Every handler returns the refreshed, secret-free settings view.
	const view = async <A extends Array<unknown>>(fn: (...a: A) => Promise<unknown>, ...a: A) => {
		await fn(...a)
		return connections.view()
	}
	handle(IPC.aiSettings, async () => connections.view())
	// Not awaited: a new or changed CLI connection shows as testing while its CLI is asked for its models.
	handle(IPC.aiCreateConnection, (input: unknown) =>
		view(async () => {
			await connections.create(newConnection(input))
			void connections.refreshModels(MODELS_MAX_AGE_MS)
		}),
	)
	handle(IPC.aiUpdateConnection, (id: unknown, patch: unknown) =>
		view(async () => {
			await connections.update(connectionId(id), connectionPatch(patch))
			void connections.refreshModels(MODELS_MAX_AGE_MS)
		}),
	)
	handle(IPC.aiRemoveConnection, (id: unknown) => view(() => connections.remove(connectionId(id))))
	handle(IPC.aiSetCredential, (id: unknown, key: unknown, persist: unknown) =>
		view(() => connections.setCredential(connectionId(id), apiKey(key), bool(persist, 'persist'))),
	)
	handle(IPC.aiTestConnection, (id: unknown) => view(() => connections.test(connectionId(id))))
	handle(IPC.aiRefreshModels, () => view(() => connections.refreshModels(PICKER_MODELS_MAX_AGE_MS)))
	handle(IPC.aiAddModel, (id: unknown, m: unknown) => view(() => connections.addModel(connectionId(id), modelId(m))))
	handle(IPC.aiRemoveModel, (id: unknown, m: unknown) => view(() => connections.removeModel(connectionId(id), modelId(m))))
	handle(IPC.aiProbeModel, (id: unknown, m: unknown) => view(() => connections.probeModel(connectionId(id), modelId(m))))
	handle(IPC.aiSetModelPrice, (id: unknown, m: unknown, price: unknown) =>
		view(() => connections.setModelPrice(connectionId(id), modelId(m), modelPrice(price))),
	)
	handle(IPC.aiUsage, async (by: unknown) => usage.summary(usagePeriod(by)))
	handle(IPC.aiBudget, async () => budgetView())
	handle(IPC.aiOutcomes, async (filter: unknown) => service.outcomes(outcomeFilter(filter)))
	handle(IPC.aiFollowMerged, (repoId: unknown) =>
		service.followMerged(repoId === null ? null : str(repoId, 'repository', 512), new Date(), judgeMergeFix),
	)
	handle(IPC.aiSetBudgets, async (b: unknown) => {
		await connections.setBudgets(budgetSettings(b))
		// A higher cap can let paused automatic reviews go ahead.
		autoReviewer.resumePaused()
		return budgetView()
	})
	handle(IPC.aiSelectModel, (sel: unknown) => view(() => connections.select(modelSelection(sel))))
	handle(IPC.aiSelectAskModel, (sel: unknown) => view(() => connections.selectAskModel(modelSelection(sel))))
	handle(IPC.aiSelectHelperModel, (sel: unknown) => view(() => connections.selectHelperModel(sel === null ? null : modelSelection(sel))))
	handle(IPC.aiSelectCheckerModel, (sel: unknown) => view(() => connections.selectCheckerModel(sel === null ? null : modelSelection(sel))))
	handle(IPC.aiSetLimits, (limits: unknown) => view(() => connections.setLimits(reviewLimits(limits))))
	handle(IPC.aiSetLevels, (levels: unknown) => view(() => connections.setLevels(findingLevels(levels))))
	handle(IPC.aiSaveTeam, (team: unknown) => view(() => connections.saveTeam(reviewTeam(team))))
	handle(IPC.aiRemoveTeam, (id: unknown) => view(() => connections.removeTeam(connectionId(id))))
	handle(IPC.aiSelectTeam, (id: unknown) => view(() => connections.selectTeam(connectionId(id))))

	// MCP servers for the reviewers. Every handler returns the refreshed view, which never holds secret values.
	const mcpView = async (fn: () => Promise<unknown>) => {
		await fn()
		return mcp.view()
	}
	const repoRoot = (repoId: unknown) => (repoId === null ? null : service.repoRoot(str(repoId, 'repository')))
	handle(IPC.mcpSettings, async () => mcp.view())
	handle(IPC.mcpSave, (id: unknown, input: unknown) =>
		mcpView(() => mcp.save(id === null ? null : str(id, 'server id', 64), mcpServerInput(input))),
	)
	handle(IPC.mcpRemove, (id: unknown) => mcpView(() => mcp.remove(str(id, 'server id', 64))))
	handle(IPC.mcpTest, (id: unknown, repoId: unknown) => mcpView(() => mcp.test(str(id, 'server id', 64), repoRoot(repoId))))
	handle(IPC.mcpSetTools, (id: unknown, allowed: unknown) => mcpView(() => mcp.setTools(str(id, 'server id', 64), mcpToolNames(allowed))))
	handle(IPC.mcpClaudeCandidates, (repoId: unknown) => mcp.claudeCandidates(repoRoot(repoId)))
	handle(IPC.mcpImportClaude, (repoId: unknown, keys: unknown) => mcpView(() => mcp.importClaude(repoRoot(repoId), mcpKeys(keys))))
}

function createWindow(): void {
	win = new BrowserWindow({
		width: 1440,
		height: 900,
		minWidth: 900,
		minHeight: 560,
		title: 'Review',
		icon: devIcon, // Windows and Linux; macOS uses the dock icon
		show: false,
		backgroundColor: themeBackground(currentTheme(), nativeTheme.shouldUseDarkColors),
		webPreferences: {
			preload: join(__dirname, '../preload/index.js'),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			webSecurity: true,
			spellcheck: false,
		},
	})
	win.once('ready-to-show', () => win?.show())
	// Left the full screen focus mode made some other way (the green button, View › Toggle Full Screen): focus mode ends.
	win.on('leave-full-screen', () => {
		if (!fullScreenByFocus) return
		fullScreenByFocus = false
		win?.webContents.send(IPC.focusFullScreenLeft)
	})
	win.webContents.on('did-finish-load', () => win?.webContents.setZoomFactor(currentTheme().uiScale / 100))
	// Ctrl+scroll and pinch zoom step the interface size too.
	win.webContents.on('zoom-changed', (_e, dir) => void zoom(dir === 'in' ? 1 : -1))

	// Never navigate away from the app or open windows; external http(s) links go to the system browser.
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:\/\//.test(url)) void shell.openExternal(url)
		return { action: 'deny' }
	})
	win.webContents.on('will-navigate', (e) => e.preventDefault())

	// Let the renderer save pending edits before the window goes away.
	let flushed = false
	let flushing = false
	win.on('close', (e) => {
		if (flushed || !win) return
		e.preventDefault()
		if (flushing) return
		flushing = true
		const w = win
		const done = (): void => {
			clearTimeout(timer)
			ipcMain.removeListener(IPC.flushDone, onDone)
			flushed = true
			void ai
				.flush()
				.then(() => Promise.all([store.flush(), connections.flush(), credentials.flush(), github.flush(), usage.flush()]))
				.finally(() => (quitting ? app.quit() : w.close()))
		}
		const onDone = (ev: Electron.IpcMainEvent): void => {
			if (ev.sender === w.webContents) done()
		}
		const timer = setTimeout(done, 3000)
		ipcMain.on(IPC.flushDone, onDone)
		w.webContents.send(IPC.flushRequest)
	})
	win.on('closed', () => (win = null))

	if (rendererUrl) void win.loadURL(rendererUrl)
	else void win.loadFile(rendererFile)
}

app.whenReady().then(async () => {
	if (!primary) return
	if (devIcon && process.platform === 'darwin') app.dock?.setIcon(devIcon)
	const dir = app.getPath('userData')
	store = ReviewStore.in(dir)
	await store.load()
	protocol.handle(MEDIA_SCHEME, (request) => releaseMedia.respond(request, net.fetch as typeof fetch))
	if (runningVersion) {
		// Nothing opened yet means a fresh install: no notes to catch up on, and this version counts as seen.
		const d = store.read()
		const fresh = d.lastRepoId === null && !Object.keys(d.repos).length
		whatsNew = whatsNewOnStart(d.seenVersion ?? null, runningVersion, fresh)
		if (fresh && !d.seenVersion) await store.update((x) => void (x.seenVersion = runningVersion!))
	}
	nativeTheme.themeSource = currentTheme().appearance
	credentials = new CredentialService(dir, safeStorage)
	await credentials.load()
	giphy = new GiphyService(credentials)
	github = new GitHubService(credentials, { cli: ghCli, dir })
	await github.load()
	let connected = false
	github.onChange((s) => {
		if (win && !win.isDestroyed()) win.webContents.send(IPC.githubStatusChanged, s)
		// Check review requests as soon as GitHub connects, not only at the next interval.
		if (s.state === 'connected' && !connected) {
			void watcher?.check()
			void service?.sweepWorktrees().catch(() => undefined) // worktrees of merged or closed pull requests
		}
		connected = s.state === 'connected'
	})
	void github.verify()
	setManagedClones(() => cloneAuth)
	setAppCloneRoots(Object.keys(store.read().appClones ?? {}))
	github.onChange(() => void refreshCloneAuth())
	void refreshCloneAuth()
	service = new ReviewService(store, github)
	watcher = new InboxWatcher({
		github,
		store,
		known: () => service.knownGitHubRepos(),
		notify: (events) => {
			if (github.notifications.enabled) showNotifications(events)
			// Automatic review works in a clone, so only repositories opened in the app take part.
			autoReviewer.take(events.filter((e): e is RepoEvent => e.repoId !== null))
		},
		badge: (n) => app.setBadgeCount(n),
		changed: () => {
			service.forgetMyReviews()
			if (win && !win.isDestroyed()) win.webContents.send(IPC.inboxChanged)
		},
	})
	watcher.start()
	// Timers do not run while the Mac sleeps, so check as soon as it wakes or unlocks, and when you come back to the app.
	powerMonitor.on('resume', () => void watcher.check())
	powerMonitor.on('unlock-screen', () => void watcher.check())
	app.on('browser-window-focus', () => watcher.checkIfOlder(30_000))
	// The fixture provider is offered in development builds only.
	connections = new ConnectionService(dir, credentials, sdkAdapters, { showDevelopment: !app.isPackaged })
	await connections.load()
	ai = new AiController(
		store,
		(selection) => connections.runConfig(selection),
		(run) => {
			if (win && !win.isDestroyed()) win.webContents.send(IPC.aiRunUpdate, run, runName(run))
			const before = runStatus.get(run.id)
			if (run.status === 'running') runStatus.set(run.id, run.status)
			else runStatus.delete(run.id)
			// Automatic reviews say so when they are submitted; a run you cancelled needs no sound.
			if (before === 'running' && run.status !== 'running' && run.status !== 'cancelled' && !run.auto) runFinished(run)
			const late =
				run.status === 'running' ? [] : (run.team?.members ?? []).filter((m) => m.late && m.status === 'running').map((m) => m.role)
			const wasLate = lateMembers.get(run.id)
			if (late.length) lateMembers.set(run.id, late)
			else lateMembers.delete(run.id)
			if (wasLate?.length && !late.length && !run.auto) lateFinished(run, wasLate)
			// Your run's findings go into the code as comments, whether or not its review is on screen; the window merges them
			// in through reviewChanged. An automatic review adds its own.
			const finished = before === 'running' && (run.status === 'completed' || run.status === 'partial')
			const levels = connections.view().levels.autoAdd
			if (!run.auto && levels.length && (finished || (wasLate?.length && !late.length)))
				void service
					.addAutoFindings(run.repoId, run.reviewId, run.id, levels, false, { late: !finished })
					.then((ids) => ids.length && reviewChanged(run.repoId, run.reviewId))
					.catch((e) => console.warn('Findings could not be added as comments:', e))
			// Threads you started from findings this run found gone are double-checked, so the review can offer to resolve them.
			if (before === 'running' && (run.status === 'completed' || run.status === 'partial') && run.history?.gone.length)
				void service
					.checkFixedThreads(run.repoId, run.reviewId, run.id, connections.view().questionModel)
					.catch((e) => console.warn('Fixed threads could not be checked:', e))
			// Your edits to its findings come after a run, so this is when there may be enough new ones to update your style.
			if (before === 'running' && run.status === 'completed') void service.refreshReviewStyle(connections.view().questionModel)
		},
		{
			onBeat: (runId, beat) => {
				if (win && !win.isDestroyed()) win.webContents.send(IPC.aiRunBeat, runId, beat)
			},
		},
	)
	connections.onRemoved((id) => ai.cancelForConnection(id))
	connections.onChange((v) => {
		if (win && !win.isDestroyed()) win.webContents.send(IPC.aiSettingsChanged, v)
	})
	// Pick up models added on the provider since the last "Test connection" (e.g. in a gateway's dashboard).
	void connections.refreshModels(MODELS_MAX_AGE_MS)
	app.on('browser-window-focus', () => void connections.refreshModels(MODELS_MAX_AGE_MS))
	await ai.recoverInterrupted()
	ai.attachTeams((id) => connections.team(id))
	ai.attachHelper(() => connections.view().helperModel)
	ai.attachChecker(() => connections.view().checkerModel)
	ai.attachLevels(() => connections.view().levels.enabled)
	usage = new UsageLog(dir)
	await usage.load()
	ai.attachUsage(usage)
	ai.attachModels({
		info: (sel) => connections.modelInfo(sel),
		limits: () => connections.view().limits,
		label: (id) => connections.view().connections.find((c) => c.id === id)?.label ?? 'a removed connection',
	})
	ai.attachBudget({ check: budgetCheck, active: () => hasBudgets(connections.budgets()) })
	service.attachAi(ai)
	service.attachAuthorAsks(() => connections.view().questionModel)
	service.attachNotePatterns(
		() => connections.view().questionModel,
		(key) => {
			if (win && !win.isDestroyed()) win.webContents.send(IPC.noteSuggestionsChanged, key)
		},
	)
	mcp = new McpService(dir, credentials)
	await mcp.load()
	mcp.onChange((v) => {
		if (win && !win.isDestroyed()) win.webContents.send(IPC.mcpSettingsChanged, v)
	})
	service.attachMcp(mcp)
	autoReviewer = new AutoReviewer({
		store,
		enabled: () => github.autoReview,
		commits: () => github.autoReviewCommits && github.autoReviewSubmit, // a prepared review is not followed up
		viewer: () => github.status().login,
		reviewer: () => {
			const v = connections.view()
			if (!v.reviewer) throw new AppFail('ai-unavailable', v.selectionIssue ?? 'Choose a model or team for AI reviews first.')
			connections.checkChoice(v.reviewer)
			const r = v.reviewer
			const label = r.kind === 'team' ? (v.teams.find((t) => t.id === r.teamId)?.name ?? 'a review team') : r.selection.modelId
			return { choice: r, label }
		},
		levels: () => connections.view().levels.autoAdd,
		busy: (reviewId) => ai.busy(reviewId),
		runsFor: (repoId, reviewId) => ai.runsFor(repoId, reviewId),
		whenDone: (runId) => ai.whenDone(runId),
		open: (repoId, pr, signal) => service.openInBackground(repoId, pr, signal),
		start: (reviewId, choice, label) => service.startAutoAi(reviewId, choice, label),
		startIncremental: (reviewId, choice, label) => service.startAutoIncremental(reviewId, choice, label),
		postReplies: (repoId, reviewId, runId) => service.postAutoReplies(repoId, reviewId, runId),
		budgetReached: () => {
			// Only when you set a budget; a reviewer that can't be resolved is left to the review to report, as before.
			if (!hasBudgets(connections.budgets())) return null
			const r = connections.view().reviewer
			if (!r) return null
			let ids: Array<string>
			try {
				ids = r.kind === 'model' ? [r.selection.connectionId] : connections.team(r.teamId).members.map((m) => m.connectionId)
			} catch {
				return null
			}
			const labels = connections.view().connections
			const over = budgetCheck([...new Set(ids)].map((id) => ({ id, label: labels.find((c) => c.id === id)?.label ?? id }))).over
			return over.length ? over.join(' ') : null
		},
		addFindings: (repoId, reviewId, runId, levels, prepared) => service.addAutoFindings(repoId, reviewId, runId, levels, prepared),
		submits: () => github.autoReviewSubmit,
		prepare: (repoId, reviewId, prepared) =>
			store.update((d) => {
				const r = d.repos[repoId]?.reviews[reviewId]
				if (r) r.prepared = prepared
			}),
		plan: (repoId, reviewId) => service.publishPlan(repoId, reviewId),
		publish: (repoId, reviewId, commentIds, outside) => service.publishComments(repoId, reviewId, commentIds, outside),
		submit: (repoId, reviewId, event, body) => service.submitReview(repoId, reviewId, event, body),
		checks: (repoId, reviewId) => service.headChecks(repoId, reviewId),
		discussion: (repoId, reviewId) => service.prDiscussion(repoId, reviewId),
		judgeReplies: (repoId, reviewId, threads, author) =>
			service.judgeAuthorReplies(repoId, reviewId, threads, author, connections.view().questionModel),
		reviewChanged,
		finished: (e, record) => {
			// The app acted as you, so this is shown even with review-request notifications off.
			void present(
				new Notification({
					title: `Automatic review: ${e.pr.repo.split('/')[1]}#${e.pr.number}`,
					body: record.message,
					silent: playSound('autoReview'),
				}),
				{ repoId: e.repoId, repo: e.pr.repo, number: e.pr.number },
			)
		},
	})
	// Merged pull requests are followed once a day, so the merge score's track record fills without anyone asking (issue #328).
	const followDaily = () => {
		if (github.status().state === 'connected') void service.followMerged(null, new Date(), judgeMergeFix).catch(() => {})
	}
	setTimeout(followDaily, 10 * 60_000).unref()
	setInterval(followDaily, 24 * 60 * 60_000).unref()
	// Reviews a budget paused go ahead once a new day or month frees it.
	autoReviewer.resumePaused()
	setInterval(() => autoReviewer.resumePaused(), 15 * 60_000).unref()
	registerIpc()
	setMenu()
	createWindow()
	app.on('activate', () => {
		if (!win) createWindow()
	})
	if (runningVersion) {
		void checkForUpdate()
		setInterval(() => void checkForUpdate(), 12 * 60 * 60_000)
	}
})

// Development runs skip the update check; `REVIEW_UPDATE_FROM=0.1.0 npm run dev` pretends to be that version to try it.
const runningVersion = app.isPackaged ? app.getVersion() : (process.env.REVIEW_UPDATE_FROM ?? null)
let newest: Release | null = null
let whatsNew: NotesRange | null = null // the notes to show once this run, until you've seen them
let notes: Promise<Awaited<ReturnType<typeof releaseNotes>>> | null = null
let announcedVersion: string | null = null
let installing: Promise<void> | null = null

function pendingUpdate(): AppUpdate | null {
	if (!newest || newest.version === store.read().skippedVersion) return null
	const canInstall = !!newest.asset && (process.platform !== 'linux' || !!process.env.APPIMAGE)
	return { version: newest.version, current: runningVersion!, url: RELEASES_URL, canInstall }
}

/**
 * There is no auto-update (the app isn't Developer ID signed), so a newer GitHub release is announced: a banner in the
 * window, and a notification once per version per run that brings the window forward. A skipped version stays quiet.
 */
async function checkForUpdate(): Promise<void> {
	newest = (await newerRelease(runningVersion!, process.platform, process.arch)) ?? newest
	const update = pendingUpdate()
	if (!update) return
	if (win && !win.isDestroyed()) win.webContents.send(IPC.updateAvailable, update)
	const version = update.version
	if (version === announcedVersion || !Notification.isSupported()) return
	announcedVersion = version
	const n = new Notification({ title: `Review ${version} is available`, body: `You have ${runningVersion}. Click to update.` })
	shown.add(n)
	n.on('click', () => {
		shown.delete(n)
		focusWindow(() => {})
	})
	n.on('close', () => shown.delete(n))
	n.show()
}

/**
 * Downloads this system's installer and hands over to it. On a Mac Review replaces itself and reopens (or, when it can't,
 * opens the disk image to drag across); Windows runs the setup, then the app quits so it can be replaced. A Linux
 * AppImage replaces itself and restarts.
 */
function installUpdate(): Promise<void> {
	installing ??= (async () => {
		const asset = newest?.asset
		if (!asset) throw new Error('This release has no installer for your system. Download it from GitHub.')
		const progress = (fraction: number): void => {
			if (win && !win.isDestroyed()) win.webContents.send(IPC.updateProgress, fraction)
		}
		if (process.platform === 'linux') {
			const target = process.env.APPIMAGE
			if (!target) throw new Error('Only the AppImage can update itself. Download the new version from GitHub.')
			await download(asset, target, progress)
			app.relaunch({ execPath: target })
			app.quit()
			return
		}
		const dir = join(app.getPath('temp'), 'review-update')
		await mkdir(dir, { recursive: true })
		const file = join(dir, asset.name)
		await download(asset, file, progress)
		// Mac: put the new app in place ourselves, so there's no disk image to drag and no Gatekeeper warning. Needs a
		// checksum to trust the download, and a folder we can write (not translocated, not read-only); otherwise open the image.
		const bundle = resolve(process.execPath, '../../..')
		const canSwap =
			process.platform === 'darwin' &&
			app.isPackaged &&
			!!asset.sha256 &&
			bundle.endsWith('.app') &&
			(await access(dirname(bundle), constants.W_OK).then(
				() => true,
				() => false,
			))
		if (canSwap) {
			const next = await extractMacApp(file, dir, newest!.version, 'com.hamedghaderi.review')
			spawn('/bin/sh', ['-c', SWAP_SCRIPT, 'sh', String(process.pid), bundle, next, dir], { detached: true, stdio: 'ignore' }).unref()
			app.quit()
			return
		}
		const error = await shell.openPath(file)
		if (error) throw new Error(`The installer was downloaded to ${file} but could not be opened: ${error}`)
		app.quit()
	})().finally(() => (installing = null))
	return installing
}

app.on('web-contents-created', (_e, contents) => {
	contents.on('will-attach-webview', (e) => e.preventDefault())
})

app.on('window-all-closed', () => {
	if (process.platform !== 'darwin') app.quit()
})

// Electron drops a notification's click handler once the object is garbage collected, so shown ones are kept here.
const shown = new Set<Notification>()

const EVENT_TITLE: Record<WatchEvent['kind'], string> = {
	requested: 'Review requested',
	're-requested': 'Review requested again',
	ready: 'Ready for review',
	updated: 'New commits since your review',
}

/** The budgets for a run on these connections; with none set, nothing is read and nothing limits the run. */
function budgetCheck(used: Array<{ id: string; label: string }>, ignoreCaps = false): BudgetCheck {
	const b = connections.budgets()
	return hasBudgets(b) ? checkBudget(b, usage.spent(), used, ignoreCaps) : { over: [], limit: null }
}

/** Budgets, what was spent against them, the caps reached and the automatic reviews waiting for them. */
function budgetView(): BudgetView {
	const spent = usage.spent()
	const all = connections.view().connections.map((c) => ({ id: c.id, label: c.label }))
	const paused = Object.values(store.read().autoReviews ?? {})
		.filter((r) => r.outcome === 'paused' && r.waiting)
		.map((r) => ({ label: `${r.waiting!.pr.repo}#${r.waiting!.pr.number}`, at: r.at }))
	return { budgets: connections.budgets(), ...spent, over: checkBudget(connections.budgets(), spent, all).over, paused }
}

/** Marks new commits as seen (from the app or a notification's button), then updates the badge and open lists. */
async function markCommitsSeen(repo: string, number: number, head: string): Promise<HomeInbox> {
	const home = await service.markCommitsSeen(repo, number, head)
	void watcher.check()
	if (win && !win.isDestroyed()) win.webContents.send(IPC.inboxChanged)
	return home
}

function showNotifications(events: Array<WatchEvent>): void {
	// One sound for the lot: a review request outranks new commits.
	const silent = playSound(events.every((e) => e.kind === 'updated') ? 'commits' : 'request')
	// A burst (e.g. after the app was closed for a while) becomes one summary instead of a stack of banners.
	const batches =
		events.length > 3
			? [
					{
						title: events.every((e) => e.kind === 'updated')
							? `${events.length} reviewed pull requests have new commits`
							: events.some((e) => e.kind === 'updated')
								? `${events.length} review updates`
								: `${events.length} review requests`,
						body: events
							.slice(0, 3)
							.map((e) => `${e.pr.repo.split('/')[1]}#${e.pr.number} ${e.pr.title}`)
							.join('\n'),
						target: null,
						seen: null,
					},
				]
			: events.map((e) => ({
					title: `${EVENT_TITLE[e.kind]}: ${e.pr.repo.split('/')[1]}#${e.pr.number}`,
					body: `${e.pr.title}${e.pr.author ? `\nby ${e.pr.author}` : ''}`,
					target: { repoId: e.repoId, repo: e.pr.repo, number: e.pr.number } satisfies InboxOpen,
					// New commits you don't need to look at (e.g. the base branch merged in) can be marked seen from the banner.
					seen: e.kind === 'updated' && e.pr.head ? { repo: e.pr.repo, number: e.pr.number, head: e.pr.head } : null,
				}))
	for (const b of batches) {
		const seen = b.seen
		const n = new Notification({
			title: b.title,
			body: b.body,
			silent,
			...(seen ? { actions: [{ type: 'button', text: 'Mark as seen' }] } : {}),
		})
		if (seen)
			n.on('action', () => {
				shown.delete(n)
				markCommitsSeen(seen.repo, seen.number, seen.head).catch((e) =>
					console.warn('[inbox] could not mark commits seen:', e instanceof Error ? e.message : e),
				)
			})
		void present(n, b.target)
	}
}

/**
 * Plays `event`'s sound in the window and returns whether its notification should be silent. With no window open to
 * play it, the system's notification sound stands in, unless the event's sound is off.
 */
function playSound(event: SoundEvent): boolean {
	const choice = currentSounds()[event]
	if (choice === 'off') return true
	if (!win || win.isDestroyed()) return false
	win.webContents.send(IPC.playSound, choice)
	return true
}

function currentReviewing(): ReviewingPrefs {
	const d = store.read()
	return { stepCommits: d.stepCommits === true, offerWalk: d.offerWalk === true, autoConclusion: d.autoConclusion !== false }
}

/** Each event's sound; until you pick one, the defaults (or all off, if "Play a sound" was off in the old setting). */
function currentSounds(): SoundPrefs {
	return store.read().sounds ?? storedSounds(undefined, !github.soundsWereOff)
}

/** The AI finished something you started: its sound, and a notification when you are looking at another app. */
function aiDone(event: 'runFinished' | 'answer', title: string, body: string): void {
	const silent = playSound(event)
	if (win && !win.isDestroyed() && win.isFocused()) return
	void present(new Notification({ title, body, silent }), null)
}

/** Resolves with `p`; once it does, says the answer is ready. A request that fails says nothing. */
function answered<T>(p: Promise<T>, what: string): Promise<T> {
	return p.then((v) => {
		aiDone('answer', 'AI answer ready', what)
		return v
	})
}

/**
 * Settings › Reviewing › Write the conclusion after each AI review: a finished run's sound and notification wait for the
 * conclusion the window writes next, and come once, after it. When the window starts none in time (the review isn't
 * on screen, another run is still going…), the run's notification comes on its own.
 */
const heldRuns = new Map<string, { run: AiRun; timer: NodeJS.Timeout | null }>() // by review id
const CONCLUSION_START_WAIT_MS = 10_000

function runFinished(run: AiRun): void {
	if (run.status !== 'failed' && store.read().autoConclusion !== false && connections.view().questionModel) {
		const earlier = heldRuns.get(run.reviewId)
		if (earlier?.timer) clearTimeout(earlier.timer)
		const timer = setTimeout(() => releaseRun(run.reviewId, null), CONCLUSION_START_WAIT_MS)
		heldRuns.set(run.reviewId, { run, timer })
		return
	}
	notifyRun(run, null)
}

/** The conclusion for a held run has started: its notification now waits for it, however long it takes. */
function awaitConclusion(reviewId: string): boolean {
	const h = heldRuns.get(reviewId)
	if (!h) return false
	if (h.timer) clearTimeout(h.timer)
	h.timer = null
	return true
}

function releaseRun(reviewId: string, conclusion: 'ready' | 'failed' | null): void {
	const h = heldRuns.get(reviewId)
	if (!h) return
	heldRuns.delete(reviewId)
	if (h.timer) clearTimeout(h.timer)
	notifyRun(h.run, conclusion)
}

/** "app#12", or the branch, for a run's notification. */
/** Sends the stored review to the window, which merges in the comments it doesn't have. */
function reviewChanged(repoId: string, reviewId: string): void {
	const r = store.read().repos[repoId]?.reviews[reviewId]
	if (r && win && !win.isDestroyed()) win.webContents.send(IPC.reviewChanged, r)
}

function runName(run: AiRun): string {
	return reviewName(store.read().repos[run.repoId]?.reviews[run.reviewId])
}

/** The members a finished run didn't wait for are done: what they added, unless they were stopped. */
function lateFinished(run: AiRun, roles: Array<string>): void {
	const members = (run.team?.members ?? []).filter((m) => roles.includes(m.role))
	if (members.every((m) => m.status === 'cancelled')) return
	const n = run.findings.filter((f) => f.late && !f.mergedInto && !f.heldBack).length
	const who = roles.join(' and ')
	const body = members.every((m) => m.status === 'failed')
		? `${who} failed: ${members.find((m) => m.error)?.error ?? 'no answer'}`
		: n
			? `${who} added ${n} finding${n === 1 ? '' : 's'}`
			: `${who} found nothing more`
	aiDone('runFinished', `${who} finished: ${runName(run)}`, body)
}

function notifyRun(run: AiRun, conclusion: 'ready' | 'failed' | null): void {
	const name = runName(run)
	if (run.status === 'failed') return aiDone('runFinished', `AI review failed: ${name}`, run.errors[0] ?? 'The run stopped with an error.')
	const n = run.findings.filter((f) => !f.mergedInto && !f.heldBack).length
	const found = n ? `${n} finding${n === 1 ? '' : 's'}` : 'No findings'
	const then = conclusion === 'ready' ? ' · conclusion ready' : conclusion === 'failed' ? ' · the conclusion could not be written' : ''
	aiDone('runFinished', `AI review finished: ${name}`, found + then)
}

/**
 * Shows a notification and records whether the system allowed it, so Settings can say when notifications are blocked
 * instead of review requests going missing silently. Resolves once it is shown or refused (or after 5 s).
 */
function present(n: Notification, target: InboxOpen | null): Promise<void> {
	if (!Notification.isSupported()) {
		github.setNotificationProblem('This system does not support desktop notifications.')
		return Promise.resolve()
	}
	shown.add(n)
	n.on('click', () => {
		shown.delete(n)
		focusWindow((w) => target && w.webContents.send(IPC.inboxOpen, target))
	})
	n.on('close', () => shown.delete(n))
	return new Promise((resolve) => {
		const t = setTimeout(resolve, 5000)
		n.once('show', () => {
			clearTimeout(t)
			github.setNotificationProblem(null)
			resolve()
		})
		n.once('failed', (_e, error) => {
			clearTimeout(t)
			shown.delete(n)
			github.setNotificationProblem(
				process.platform === 'darwin'
					? `macOS is blocking notifications from this app. Allow them in System Settings → Notifications → ${app.isPackaged ? app.getName() : 'Electron'}. (${error})`
					: `The notification could not be shown: ${error}`,
			)
			resolve()
		})
		n.show()
	})
}

/** Brings the window forward (re-creating it if it was closed) and then runs `then` once its page is loaded. */
/** Electron's standard menus, with "Send Feedback…" under Help in place of Electron's own links, and the sidebar under View. */
function setMenu(): void {
	const feedback = (): void => focusWindow((w) => w.webContents.send(IPC.feedbackOpen))
	const sidebar = (): void => focusWindow((w) => w.webContents.send(IPC.sidebarToggle))
	// The menu's shortcuts come from the keymap: the first binding is shown, the others work hidden. None while one is
	// being recorded, so the press reaches the page.
	const keys = resolveKeymap(store.read().keymap ?? {}, IS_MAC)
	const item = (id: string, opts: Electron.MenuItemConstructorOptions): Array<Electron.MenuItemConstructorOptions> => {
		const accels = recording ? [] : keys[id].map((b) => toAccelerator(b, IS_MAC)).filter((a): a is string => !!a)
		return [
			{ ...opts, ...(accels[0] ? { accelerator: accels[0] } : {}) },
			...accels.slice(1).map((accelerator) => ({ ...opts, accelerator, visible: false, acceleratorWorksWhenHidden: true })),
		]
	}
	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
			{ role: 'fileMenu' },
			{ role: 'editMenu' },
			{
				label: 'View',
				submenu: [
					{ role: 'reload' },
					{ role: 'forceReload' },
					{ role: 'toggleDevTools' },
					{ type: 'separator' },
					...item('sidebar', { label: 'Toggle Sidebar', click: sidebar }),
					{ type: 'separator' },
					// Zoom is the interface size in Settings · Appearance, so it is remembered and both show the same.
					...item('zoomReset', { label: 'Actual Size', click: () => void zoom(0) }),
					...item('zoomIn', { label: 'Zoom In', click: () => void zoom(1) }),
					...item('zoomOut', { label: 'Zoom Out', click: () => void zoom(-1) }),
					{ type: 'separator' },
					{ role: 'togglefullscreen' },
					{ type: 'separator' },
					{ label: 'Theme', submenu: themeMenu() },
				],
			},
			{ role: 'windowMenu' },
			{
				role: 'help',
				submenu: [
					{ label: 'What’s New…', click: () => focusWindow((w) => w.webContents.send(IPC.whatsNewOpen)) },
					{ label: 'Send Feedback…', click: feedback },
					{ type: 'separator' },
					{ label: 'Play Merge…', click: () => focusWindow((w) => w.webContents.send(IPC.mergeOpen)) },
					{ label: 'Play Cells…', click: () => focusWindow((w) => w.webContents.send(IPC.cellsOpen)) },
				],
			},
		]),
	)
}

/** Saves your shortcut changes, puts the menu's on the menu, and tells the renderer. */
async function setKeymap(next: KeymapOverrides): Promise<KeymapOverrides> {
	await store.update((d) => {
		if (Object.keys(next).length) d.keymap = next
		else delete d.keymap
	})
	setMenu()
	for (const w of BrowserWindow.getAllWindows()) w.webContents.send(IPC.keymapChanged, next)
	return next
}

function currentTheme(): ThemeSettings {
	return store.read().theme ?? DEFAULT_THEME
}

/** Saves the choice, applies light or dark to every window, and tells the renderer to switch colours. */
async function setTheme(next: ThemeSettings): Promise<ThemeSettings> {
	await store.update((d) => void (d.theme = next))
	nativeTheme.themeSource = next.appearance
	setMenu() // the radio items follow
	if (win && !win.isDestroyed()) {
		win.setBackgroundColor(themeBackground(next, nativeTheme.shouldUseDarkColors))
		win.webContents.setZoomFactor(next.uiScale / 100)
		win.webContents.send(IPC.themeChanged, next)
	}
	return next
}

/** View › Zoom: one step of the interface size (0: back to 100%). */
function zoom(dir: -1 | 0 | 1): Promise<ThemeSettings> {
	const t = currentTheme()
	return setTheme({ ...t, uiScale: dir === 0 ? DEFAULT_THEME.uiScale : nextScale(t.uiScale, dir) })
}

/** View › Theme: light or dark, then the colour themes, each a radio group showing the current choice. */
function themeMenu(): Array<Electron.MenuItemConstructorOptions> {
	const t = currentTheme()
	return [
		...APPEARANCES.map((a) => ({
			label: a.label,
			type: 'radio' as const,
			checked: t.appearance === a.id,
			click: () => void setTheme({ ...currentTheme(), appearance: a.id }),
		})),
		{ type: 'separator' },
		...THEMES.map((x) => ({
			label: x.label,
			type: 'radio' as const,
			checked: t.theme === x.id,
			click: () => void setTheme({ ...currentTheme(), theme: x.id }),
		})),
	]
}

/** The operating system and its version, for a feedback report: "macOS 15.1 (arm64)". */
function systemInfo(): string {
	const name = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform as string] ?? process.platform
	return `${name} ${process.getSystemVersion()} (${process.arch})`
}

function focusWindow(then: (w: BrowserWindow) => void): void {
	if (!win || win.isDestroyed()) {
		createWindow()
		win!.webContents.once('did-finish-load', () => win && then(win))
	} else {
		if (win.isMinimized()) win.restore()
		then(win)
	}
	win!.show()
	win!.focus()
}
