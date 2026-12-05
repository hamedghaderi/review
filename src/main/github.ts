import { buildSearch, FILTER_NEEDS_LOGIN, parsePrQuery, parsePrRef } from '../shared/prQuery.ts'
import { watchKey, type WatchedPr } from '../shared/inbox.ts'
import type {
	AppError,
	CiAnnotation,
	CredentialState,
	CredentialStorageInfo,
	GitHubStatus,
	MentionUser,
	NotificationPrefs,
	PrAutoMerge,
	PrDescription,
	PrDetail,
	PrGraph,
	PrGraphNode,
	PrPage,
	PrQuery,
	PrState,
	PrReviewer,
	PrReviewState,
	PrSummary,
	ReviewEvent,
	ReviewVerdict,
	ReviewedPr,
} from '../shared/types.ts'
import { MAX_STYLE_PRS } from '../shared/types.ts'
import {
	ACTIVITY_QUERY,
	fromGraphql,
	fromRest,
	THREAD_PAGES,
	type Activity,
	type GqlActivity,
	type RestIssueComment,
	type RestReview,
	type RestReviewComment,
} from './activity.ts'
import { AppFail, isSha } from './git.ts'
import type { CliTokenSource } from './ghcli.ts'
import { JsonStore } from './store.ts'
import { join } from 'node:path'

export const API_BASE = 'https://api.github.com'
const TOKEN_ID = 'github'
const PAGE_SIZE = 50
const INBOX_SIZE = 50 // per part of the Inbox (requested, reviewed)
const SEARCH_CAP = 1000 // GitHub search never returns more than 1,000 results per query
const TIMEOUT_MS = 20_000
const WITH_HTML = 'application/vnd.github.full+json' // REST bodies as written plus GitHub's HTML (`body_html`)
// Fine-grained tokens (metadata:read is implied). Browsing needs read; publishing reviews needs write. Actions read
// lets the AI review read why a CI job failed.
export const TOKEN_URL =
	'https://github.com/settings/personal-access-tokens/new?name=Review+app&description=Read+pull+requests+in+the+Review+desktop+app&pull_requests=read&actions=read'
export const WRITE_TOKEN_URL =
	'https://github.com/settings/personal-access-tokens/new?name=Review+app+(publish)&description=Read+pull+requests+and+publish+reviews+from+the+Review+desktop+app&pull_requests=write&actions=read'

/** The subset of CredentialService used here, so the token shares the app's encrypted credential store. */
export interface TokenStore {
	save(id: string, secret: string, endpoint: string, persist: boolean): Promise<unknown>
	read(id: string, endpoint: string): Promise<{ state: string; secret?: string; reason?: string }>
	peek(id: string, endpoint: string): string
	remove(id: string): Promise<unknown>
	storageInfo(): CredentialStorageInfo
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

export const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/

/**
 * GitHub REST/GraphQL access for pull requests. The token is read from the credential store for each request and
 * never leaves the main process. The token authorises API calls only; Git fetches use Git's own credentials.
 */
export class GitHubService {
	private store: TokenStore
	private fetch: Fetch
	private base: string
	private login: string | null = null
	private state: GitHubStatus['state'] = 'anonymous'
	private message: string | null = null
	private rate: GitHubStatus['rate'] = null
	private etags = new Map<string, { etag: string; body: unknown }>()
	private pages = new Map<string, PrPage>()
	private graphs = new Map<string, { at: number; graph: Promise<PrGraph | null> }>()
	private prFiles = new Map<string, { updatedAt: string; paths: Array<string> }>() // "owner/repo#12"
	private listeners = new Set<(s: GitHubStatus) => void>()
	private verifying: Promise<void> | null = null
	private cli: CliTokenSource | null
	private cliInfo: { login: string | null } | null = null
	private cliToken: { value: string; at: number } | null = null
	private scopes: Array<string> | null = null
	private prefs: JsonStore<GitHubPrefs> | null
	private useCliMemory = false
	private notifyMemory: NotificationPrefs = { enabled: true }
	private autoReviewMemory = false
	private autoReviewCommitsMemory = false
	private autoReviewSubmitMemory = false
	private notifyProblem: string | null = null

	constructor(store: TokenStore, options: { fetch?: Fetch; base?: string; cli?: CliTokenSource; dir?: string } = {}) {
		this.store = store
		this.fetch = options.fetch ?? ((url, init) => fetch(url, init))
		this.base = options.base ?? API_BASE
		this.cli = options.cli ?? null
		const empty = (): GitHubPrefs => ({
			version: 1,
			useCli: false,
			notifications: { enabled: true },
			soundOff: false,
			autoReview: false,
			autoReviewCommits: false,
			autoReviewSubmit: false,
		})
		this.prefs = options.dir
			? new JsonStore(join(options.dir, 'github-settings.json'), empty, (raw) => {
					const r = raw as {
						useCli?: unknown
						notifications?: { enabled?: unknown; sound?: unknown }
						soundOff?: unknown
						autoReview?: unknown
						autoReviewCommits?: unknown
						autoReviewSubmit?: unknown
					} | null
					return {
						...empty(),
						useCli: r?.useCli === true,
						notifications: { enabled: r?.notifications?.enabled !== false },
						soundOff: r?.soundOff === true || r?.notifications?.sound === false,
						autoReview: r?.autoReview === true,
						autoReviewCommits: r?.autoReviewCommits === true,
						// Saved before Prepare existed: automatic review that was on kept submitting, as it did.
						autoReviewSubmit: r?.autoReviewSubmit === undefined ? r?.autoReview === true : r.autoReviewSubmit === true,
					}
				})
			: null
	}

	async load(): Promise<void> {
		await this.prefs?.load()
		if (this.cli) this.cliInfo = await this.cli.detect().catch(() => null)
	}

	flush(): Promise<unknown> {
		return this.prefs?.flush() ?? Promise.resolve()
	}

	private get cliEnabled(): boolean {
		return this.prefs ? this.prefs.read().useCli : this.useCliMemory
	}

	/** Which credential API calls use: a token saved in this app wins over the GitHub CLI login. */
	private source(): 'app' | 'gh' | null {
		const peek = this.store.peek(TOKEN_ID, this.endpoint)
		if (peek === 'saved' || peek === 'session') return 'app'
		return this.cliEnabled && this.cli ? 'gh' : null
	}

	async useCli(enabled: boolean): Promise<void> {
		if (enabled) {
			if (!this.cli) throw new AppFail('github-auth', 'GitHub CLI support is not available.')
			this.cliInfo = await this.cli.detect().catch(() => null)
			if (!this.cliInfo)
				throw new AppFail(
					'github-auth',
					'The GitHub CLI (gh) is not installed or not logged in. Run “gh auth login” in a terminal, then try again.',
				)
		}
		if (this.prefs) await this.prefs.update((d) => void (d.useCli = enabled))
		else this.useCliMemory = enabled
		this.cliToken = null
		this.forget()
		await this.verify()
	}

	get notifications(): NotificationPrefs {
		return this.prefs ? this.prefs.read().notifications : this.notifyMemory
	}

	/** "Play a sound" was turned off here, before sounds became an app setting: the app starts them all off. */
	get soundsWereOff(): boolean {
		return this.prefs?.read().soundOff ?? false
	}

	/** Recorded by the main process after each notification: null once one was shown, else why it was not. */
	setNotificationProblem(problem: string | null): void {
		if (problem === this.notifyProblem) return
		this.notifyProblem = problem
		this.emit()
	}

	async setNotifications(prefs: NotificationPrefs): Promise<void> {
		if (this.prefs) await this.prefs.update((d) => void (d.notifications = prefs))
		else this.notifyMemory = prefs
		this.emit()
	}

	/** Automatic review: new review requests are reviewed by AI and the result is submitted as you. Off unless turned on. */
	get autoReview(): boolean {
		return this.prefs ? this.prefs.read().autoReview : this.autoReviewMemory
	}

	async setAutoReview(enabled: boolean): Promise<void> {
		if (this.prefs) await this.prefs.update((d) => void (d.autoReview = enabled))
		else this.autoReviewMemory = enabled
		this.emit()
	}

	/**
	 * Whether automatic review submits on GitHub as you, or only prepares the review (findings as comments in the app, the
	 * verdict and summary ready) for you to submit. Prepare unless chosen; on before Prepare existed: submit.
	 */
	get autoReviewSubmit(): boolean {
		return this.prefs ? this.prefs.read().autoReviewSubmit : this.autoReviewSubmitMemory
	}

	async setAutoReviewSubmit(submit: boolean): Promise<void> {
		if (this.prefs) await this.prefs.update((d) => void (d.autoReviewSubmit = submit))
		else this.autoReviewSubmitMemory = submit
		this.emit()
	}

	/** With automatic review on, new commits on a pull request it reviewed are reviewed too. Off unless turned on. */
	get autoReviewCommits(): boolean {
		return this.prefs ? this.prefs.read().autoReviewCommits : this.autoReviewCommitsMemory
	}

	async setAutoReviewCommits(enabled: boolean): Promise<void> {
		if (this.prefs) await this.prefs.update((d) => void (d.autoReviewCommits = enabled))
		else this.autoReviewCommitsMemory = enabled
		this.emit()
	}

	private get endpoint(): string {
		return `github ${this.base}`
	}

	onChange(fn: (s: GitHubStatus) => void): () => void {
		this.listeners.add(fn)
		return () => this.listeners.delete(fn)
	}

	private emit(): void {
		const s = this.status()
		for (const l of this.listeners) l(s)
	}

	status(): GitHubStatus {
		const peek = this.store.peek(TOKEN_ID, this.endpoint)
		const credential = (peek === 'endpoint-changed' ? 'none' : peek) as CredentialState
		const source = this.source()
		const hasToken = source !== null
		return {
			state: hasToken ? this.state : 'anonymous',
			login: hasToken ? this.login : null,
			message: hasToken ? this.message : null,
			credential,
			source,
			scopes: hasToken ? this.scopes : null,
			cli: this.cli ? { available: !!this.cliInfo, login: this.cliInfo?.login ?? null, enabled: this.cliEnabled } : null,
			storage: this.store.storageInfo(),
			rate: this.rate,
			tokenUrl: TOKEN_URL,
			writeTokenUrl: WRITE_TOKEN_URL,
			notifications: this.notifications,
			notificationProblem: this.notifyProblem,
			autoReview: this.autoReview,
			autoReviewCommits: this.autoReviewCommits,
			autoReviewSubmit: this.autoReviewSubmit,
		}
	}

	/** Checks a saved token once at startup (or when asked). Never blocks local browsing. */
	verify(): Promise<void> {
		this.verifying ??= (async () => {
			if (!(await this.token())) {
				this.state = 'anonymous'
				return
			}
			this.state = 'checking'
			this.emit()
			try {
				const res = await this.request(`${this.base}/user`, { method: 'GET' })
				const me = (await res.json()) as { login: string }
				this.login = me.login
				// Classic and OAuth tokens (including gh's) list their scopes; fine-grained tokens send no header.
				const sc = res.headers.get('x-oauth-scopes')
				this.scopes =
					sc === null
						? null
						: sc
								.split(',')
								.map((x) => x.trim())
								.filter(Boolean)
				this.state = 'connected'
				this.message = null
			} catch (e) {
				const err = e instanceof AppFail ? e : new AppFail('github-failed', String(e))
				this.state = err.code === 'offline' ? 'offline' : 'failed'
				this.message = err.message
			}
		})().finally(() => {
			this.verifying = null
			this.emit()
		})
		return this.verifying
	}

	async setToken(token: string, persist: boolean): Promise<void> {
		await this.store.save(TOKEN_ID, token, this.endpoint, persist).catch((e: Error) => {
			throw new AppFail('store-failed', e.message)
		})
		this.forget()
		await this.verify()
	}

	async disconnect(): Promise<void> {
		await this.store.remove(TOKEN_ID)
		this.forget()
		this.state = 'anonymous'
		this.emit()
	}

	private forget(): void {
		this.login = null
		this.scopes = null
		this.message = null
		this.etags.clear()
		this.pages.clear()
		this.graphs.clear()
	}

	/** The header Git sends to github.com for the app's own clones; null without a token. Never stored anywhere. */
	async gitAuthHeader(): Promise<string | null> {
		const t = await this.token().catch(() => null)
		return t ? `Authorization: Basic ${Buffer.from(`x-access-token:${t}`).toString('base64')}` : null
	}

	private async token(): Promise<string | null> {
		const src = this.source()
		if (src === 'app') {
			const r = await this.store.read(TOKEN_ID, this.endpoint)
			return (r.state === 'saved' || r.state === 'session') && r.secret ? r.secret : null
		}
		if (src !== 'gh') return null
		// Asked for again every few minutes, so `gh auth login`/`logout` and token refreshes are picked up.
		if (this.cliToken && Date.now() - this.cliToken.at < 5 * 60_000) return this.cliToken.value
		const t = await this.cli!.token().catch(() => null)
		if (!t)
			throw new AppFail('github-auth', 'The GitHub CLI is no longer logged in. Run “gh auth login”, or turn off “Use GitHub CLI login”.')
		this.cliToken = { value: t, at: Date.now() }
		return t
	}

	// ─── Pull requests ────────────────────────────────────────────────────────

	async search(repo: string, q: PrQuery, signal?: AbortSignal): Promise<PrPage> {
		checkRepo(repo)
		const key = `${repo.toLowerCase()}|${q.filter}|${q.text.trim()}|${q.cursor ?? ''}`
		try {
			const page = await this.searchFresh(repo, q, signal)
			if (this.pages.size > 100) this.pages.delete(this.pages.keys().next().value!)
			this.pages.set(key, page)
			return page
		} catch (e) {
			const cached = this.pages.get(key)
			if (cached && e instanceof AppFail && e.code !== 'cancelled' && e.code !== 'invalid-input')
				return { ...cached, stale: true, error: e.toError() }
			throw e
		}
	}

	private async searchFresh(repo: string, q: PrQuery, signal?: AbortSignal): Promise<PrPage> {
		const parsed = parsePrQuery(q.text)
		const now = new Date().toISOString()
		const page = (items: Array<PrSummary>, notice: string | null): PrPage => ({
			items,
			total: items.length,
			next: null,
			incomplete: false,
			capped: false,
			exact: true,
			notice,
			fetchedAt: now,
			stale: false,
			error: null,
		})
		if (parsed.kind === 'url' && parsed.repo.toLowerCase() !== repo.toLowerCase())
			return page([], `That link is a pull request in ${parsed.repo}, not ${repo}. Choose that repository to browse it.`)
		if (parsed.kind === 'number' || parsed.kind === 'url') {
			try {
				return page([await this.detail(repo, parsed.number, signal)], null)
			} catch (e) {
				if (e instanceof AppFail && e.code === 'github-not-found') return page([], `${repo} has no pull request #${parsed.number}.`)
				throw e
			}
		}
		const token = await this.token()
		if (FILTER_NEEDS_LOGIN.has(q.filter) && !token)
			throw new AppFail('github-auth', 'Connect a GitHub account to see pull requests that are yours or that request your review.')
		if (q.filter === 'inbox') return { ...(await this.searchInbox(repo, parsed, q.cursor, signal)), fetchedAt: now }
		const search = `${buildSearch(repo, q.filter, parsed)} sort:updated-desc`
		const notice =
			parsed.kind === 'search' && parsed.dropped.length ? `Ignored ${parsed.dropped.join(', ')}: searches stay within ${repo}.` : null
		const result = token ? await this.searchGraphql(search, q, signal) : await this.searchRest(search, q, signal)
		return { ...result, notice: [notice, result.notice].filter(Boolean).join(' ') || null, fetchedAt: now }
	}

	private async searchGraphql(search: string, q: PrQuery, signal?: AbortSignal): Promise<Omit<PrPage, 'fetchedAt'>> {
		// Cursor format "g:<endCursor>#<results so far>"; the count lets the 1,000-result cap be applied.
		const m = q.cursor ? /^g:(.+)#(\d+)$/.exec(q.cursor) : null
		if (q.cursor && !m) throw new AppFail('invalid-input', 'Invalid page cursor.')
		const after = m?.[1] ?? null
		const data = await this.graphql<GqlSearch>(SEARCH_QUERY, { q: search, first: PAGE_SIZE, after }, signal)
		const viewer = data.viewer?.login ?? this.login
		const items = data.search.nodes.filter((n): n is GqlPr => !!n && typeof n.number === 'number').map((n) => fromGql(n, viewer))
		if (q.filter === 'review-requested') for (const i of items) i.reviewRequested = 'you' // includes team requests
		const shown = Number(m?.[2] ?? 0) + items.length
		const capped = data.search.issueCount > SEARCH_CAP
		const more = data.search.pageInfo.hasNextPage && shown < SEARCH_CAP
		return {
			items,
			total: data.search.issueCount,
			next: more && data.search.pageInfo.endCursor ? `g:${data.search.pageInfo.endCursor}#${shown}` : null,
			incomplete: false,
			capped,
			exact: false,
			notice: null,
			stale: false,
			error: null,
		}
	}

	/**
	 * The Inbox: open PRs requesting your review (directly or through a team), plus open PRs you reviewed, newest first.
	 * GitHub search cannot OR two qualifiers, so these are two searches. Statuses are added by the service, which knows
	 * which PRs you have looked at.
	 */
	private async searchInbox(
		repo: string,
		parsed: Extract<ReturnType<typeof parsePrQuery>, { kind: 'search' | 'empty' }>,
		cursor: string | null,
		signal?: AbortSignal,
	): Promise<Omit<PrPage, 'fetchedAt'>> {
		if (cursor) throw new AppFail('invalid-input', 'The Inbox has one page.')
		const run = (qualifiers: string) =>
			this.graphql<GqlSearch>(
				SEARCH_QUERY,
				{ q: `${buildSearch(repo, 'inbox', parsed, qualifiers)} sort:updated-desc`, first: INBOX_SIZE, after: null },
				signal,
			)
		const [requested, reviewed] = await Promise.all([run('is:open review-requested:@me'), run('is:open reviewed-by:@me -author:@me')])
		const viewer = requested.viewer?.login ?? this.login
		const items = new Map<number, PrSummary>()
		for (const n of requested.search.nodes) if (n) items.set(n.number, { ...fromGql(n, viewer), reviewRequested: 'you' })
		for (const n of reviewed.search.nodes) if (n && !items.has(n.number)) items.set(n.number, fromGql(n, viewer))
		const cut = [requested, reviewed].filter((d) => d.search.issueCount > INBOX_SIZE).length > 0
		return {
			items: [...items.values()],
			total: items.size,
			next: null,
			incomplete: false,
			capped: false,
			exact: false,
			notice: cut ? `Only the ${INBOX_SIZE} most recently updated requested and reviewed pull requests are listed.` : null,
			stale: false,
			error: null,
		}
	}

	/**
	 * Every open pull request on GitHub that requests your review, plus the ones you reviewed (across repositories),
	 * for notifications. A pull request in both lists counts as requested. Null without a token.
	 */
	async watchRequests(signal?: AbortSignal): Promise<{ viewer: string | null; prs: Array<WatchedPr> } | null> {
		if (!(await this.token())) return null
		const run = (q: string) =>
			this.graphql<GqlSearch>(SEARCH_QUERY, { q: `${q} archived:false sort:updated-desc`, first: 100, after: null }, signal)
		const [requested, reviewed] = await Promise.all([
			run('is:pr is:open review-requested:@me'),
			run('is:pr is:open reviewed-by:@me -author:@me'),
		])
		const viewer = requested.viewer?.login ?? this.login
		const watched = (n: GqlPr | null, isRequested: boolean): WatchedPr | null => {
			if (!n?.repository) return null
			const s = fromGql(n, viewer)
			const mine = viewer ? s.review?.reviewers.find((r) => r.login.toLowerCase() === viewer.toLowerCase()) : undefined
			return {
				repo: n.repository.nameWithOwner,
				number: n.number,
				title: n.title,
				url: n.url,
				author: s.author,
				draft: n.isDraft,
				reviewed: !!mine,
				requested: isRequested,
				head: n.headRefOid ?? null,
				base: n.baseRefName,
				reviewedCommit: viewer ? reviewedCommit(n, viewer) : null,
				stale: !!mine?.behind,
				verdict: mine?.verdict ?? null,
				updatedAt: n.updatedAt,
			}
		}
		const prs = new Map<string, WatchedPr>()
		for (const n of requested.search.nodes) {
			const w = watched(n, true)
			if (w) prs.set(watchKey(w), w)
		}
		for (const n of reviewed.search.nodes) {
			const w = watched(n, false)
			if (w && !prs.has(watchKey(w))) prs.set(watchKey(w), w)
		}
		return { viewer, prs: [...prs.values()] }
	}

	/**
	 * A pull request's own changes at `head`: the diff from where it branches off `base`, as GitHub shows the pull
	 * request, in a form two heads can be compared by (see ownChangesKey). Null when GitHub leaves part of it out.
	 */
	async ownChanges(repo: string, base: string, head: string, signal?: AbortSignal): Promise<string | null> {
		checkRepo(repo)
		if (!isSha(head)) throw new AppFail('invalid-input', 'Invalid commit id.')
		const ref = encodeURIComponent(base).replace(/%2F/g, '/')
		const c = await this.get<{ files?: Array<CompareFile> }>(`/repos/${repo}/compare/${ref}...${head}`, signal)
		return ownChangesKey(c.files ?? [])
	}

	private async searchRest(search: string, q: PrQuery, signal?: AbortSignal): Promise<Omit<PrPage, 'fetchedAt'>> {
		const pageNo = q.cursor?.startsWith('p:') ? Number(q.cursor.slice(2)) : 1
		if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > SEARCH_CAP / PAGE_SIZE) throw new AppFail('invalid-input', 'Invalid page.')
		const qs = new URLSearchParams({ q: search, per_page: String(PAGE_SIZE), page: String(pageNo) })
		const data = await this.get<RestSearch>(`/search/issues?${qs}`, signal)
		const items = data.items.filter((i) => i.pull_request).map(fromRestIssue)
		const shown = (pageNo - 1) * PAGE_SIZE + items.length
		return {
			items,
			total: data.total_count,
			next: shown < Math.min(data.total_count, SEARCH_CAP) && items.length === PAGE_SIZE ? `p:${pageNo + 1}` : null,
			incomplete: data.incomplete_results,
			capped: data.total_count > SEARCH_CAP,
			exact: false,
			notice: 'Without a GitHub token, search results do not include branch names or review requests. Select a pull request to see them.',
			stale: false,
			error: null,
		}
	}

	/**
	 * Every open pull request's head and base branch, newest first, so stacks can be connected even when a parent is not
	 * in the current search results. Cached for two minutes (concurrent callers share one read). Null without a token:
	 * anonymous reads would cost one REST request per 100 PRs from a 60-per-hour budget.
	 */
	openPrGraph(repo: string, signal?: AbortSignal): Promise<PrGraph | null> {
		checkRepo(repo)
		const key = repo.toLowerCase()
		const hit = this.graphs.get(key)
		if (hit && Date.now() - hit.at < GRAPH_TTL_MS) return hit.graph
		const graph = this.readPrGraph(repo, signal)
		this.graphs.set(key, { at: Date.now(), graph })
		// Failures and "no token" are not cached, so a retry or a newly connected token reads again.
		const drop = (): void => void (this.graphs.get(key)?.graph === graph && this.graphs.delete(key))
		graph.then((g) => g ?? drop(), drop)
		return graph
	}

	private async readPrGraph(repo: string, signal?: AbortSignal): Promise<PrGraph | null> {
		if (!(await this.token())) return null
		const [owner, name] = repo.split('/')
		const nodes: Array<PrGraphNode> = []
		let after: string | null = null
		for (let page = 0; page < GRAPH_MAX_PAGES; page++) {
			const data: GqlGraph = await this.graphql<GqlGraph>(GRAPH_QUERY, { owner, name, after }, signal)
			const prs = data.repository?.pullRequests
			if (!prs) throw new AppFail('github-not-found', `${repo} was not found, or the token cannot read it.`)
			for (const n of prs.nodes) {
				if (!n) continue
				nodes.push({
					number: n.number,
					title: n.title,
					url: n.url,
					draft: n.isDraft,
					author: n.author?.login ?? null,
					headRef: n.headRefName,
					baseRef: n.baseRefName,
					crossRepo: n.isCrossRepository,
					updatedAt: n.updatedAt,
					collects: false,
				})
			}
			if (!prs.pageInfo.hasNextPage) return this.withCollectors(owner, name, nodes, false, signal)
			after = prs.pageInfo.endCursor
		}
		return this.withCollectors(owner, name, nodes, true, signal)
	}

	/**
	 * Marks the PRs whose head branch has already had a PR merged into it. A stack and an integration branch look the
	 * same while open; only the integration branch takes merges before it merges itself. One query, only when some
	 * open PR is based on another's head.
	 */
	private async withCollectors(
		owner: string,
		name: string,
		nodes: Array<PrGraphNode>,
		truncated: boolean,
		signal?: AbortSignal,
	): Promise<PrGraph> {
		const bases = new Set(nodes.map((n) => n.baseRef))
		const heads = [...new Set(nodes.filter((n) => !n.crossRepo && bases.has(n.headRef)).map((n) => n.headRef))].slice(0, COLLECTOR_MAX)
		if (heads.length) {
			const vars = heads.map((_, i) => `$b${i}: String!`).join(', ')
			const fields = heads.map((_, i) => `b${i}: pullRequests(baseRefName: $b${i}, states: MERGED, first: 1) { totalCount }`).join('\n')
			const query = `query($owner: String!, $name: String!, ${vars}) {\n  rateLimit { remaining limit resetAt }\n  repository(owner: $owner, name: $name) {\n${fields}\n  }\n}`
			const data = await this.graphql<{ repository: Record<string, { totalCount: number }> | null }>(
				query,
				{ owner, name, ...Object.fromEntries(heads.map((h, i) => [`b${i}`, h])) },
				signal,
			)
			const collecting = new Set(heads.filter((_, i) => (data.repository?.[`b${i}`]?.totalCount ?? 0) > 0))
			for (const n of nodes) n.collects = !n.crossRepo && collecting.has(n.headRef)
		}
		return { nodes, truncated, fetchedAt: new Date().toISOString() }
	}

	/**
	 * The changed file paths of these pull requests (issue #304), by number. Each PR is read again only when its
	 * `updatedAt` moves. A PR GitHub can't return is left out.
	 * shortcut: only a PR's first 100 files are read; page `files` if overlaps in huge PRs go missing.
	 */
	async prFilePaths(
		repo: string,
		prs: ReadonlyArray<{ number: number; updatedAt: string }>,
		signal?: AbortSignal,
	): Promise<Map<number, Array<string>>> {
		checkRepo(repo)
		const key = (n: number): string => `${repo.toLowerCase()}#${n}`
		const stale = prs.filter((p) => this.prFiles.get(key(p.number))?.updatedAt !== p.updatedAt)
		const [owner, name] = repo.split('/')
		for (let i = 0; i < stale.length; i += PR_FILES_BATCH) {
			const batch = stale.slice(i, i + PR_FILES_BATCH)
			const vars = batch.map((_, j) => `$n${j}: Int!`).join(', ')
			const fields = batch.map((_, j) => `p${j}: pullRequest(number: $n${j}) { files(first: 100) { nodes { path } } }`).join('\n')
			const query = `query($owner: String!, $name: String!, ${vars}) {\n  rateLimit { remaining limit resetAt }\n  repository(owner: $owner, name: $name) {\n${fields}\n  }\n}`
			const data = await this.graphql<{
				repository: Record<string, { files: { nodes: Array<{ path: string } | null> } | null } | null> | null
			}>(
				query,
				{ owner, name, ...Object.fromEntries(batch.map((p, j) => [`n${j}`, p.number])) },
				signal,
				{ ignore: () => true }, // one PR closed since the graph was read must not hide the rest
			)
			batch.forEach((p, j) => {
				const files = data.repository?.[`p${j}`]?.files
				if (files) this.prFiles.set(key(p.number), { updatedAt: p.updatedAt, paths: files.nodes.flatMap((f) => (f ? [f.path] : [])) })
			})
		}
		const out = new Map<number, Array<string>>()
		for (const p of prs) {
			const hit = this.prFiles.get(key(p.number))
			if (hit?.updatedAt === p.updatedAt) out.set(p.number, hit.paths)
		}
		return out
	}

	/** Pull requests in `repo` whose head is `owner:branch`, in any state. */
	async pullsForHead(repo: string, head: string): Promise<Array<PrDetail>> {
		checkRepo(repo)
		const qs = new URLSearchParams({ head, state: 'all', sort: 'updated', direction: 'desc', per_page: '10' })
		const list = await this.get<Array<RestPull>>(`/repos/${repo}/pulls?${qs}`)
		return list.map((p) => fromRestPull(p, this.login))
	}

	/** The commit a branch points at now, as GitHub reports it. */
	async branchHead(repo: string, branch: string, signal?: AbortSignal): Promise<string> {
		checkRepo(repo)
		const b = await this.get<{ commit: { sha: string } }>(`/repos/${repo}/branches/${encodeURIComponent(branch)}`, signal)
		return b.commit.sha
	}

	async defaultBranch(repo: string, signal?: AbortSignal): Promise<string> {
		checkRepo(repo)
		const r = await this.get<{ default_branch: string }>(`/repos/${repo}`, signal)
		return r.default_branch
	}

	/** Which merge buttons the repository allows; null for each one GitHub doesn't say (it shows them only to some). */
	async mergeMethods(
		repo: string,
		signal?: AbortSignal,
	): Promise<{ merge: boolean | null; squash: boolean | null; rebase: boolean | null }> {
		checkRepo(repo)
		const r = await this.get<{ allow_merge_commit?: boolean; allow_squash_merge?: boolean; allow_rebase_merge?: boolean }>(
			`/repos/${repo}`,
			signal,
		)
		return { merge: r.allow_merge_commit ?? null, squash: r.allow_squash_merge ?? null, rebase: r.allow_rebase_merge ?? null }
	}

	/**
	 * The pull request a commit came in with: the one merged into `branch` first, else any merged one. Null when GitHub
	 * knows none (pushed directly, or the history was rewritten after).
	 */
	async pullOfCommit(
		repo: string,
		sha: string,
		branch: string,
		signal?: AbortSignal,
	): Promise<{ number: number; title: string; url: string } | null> {
		checkRepo(repo)
		if (!/^[0-9a-f]{40}$/.test(sha)) throw new AppFail('invalid-input', 'Invalid commit id.')
		const all = await this.get<Array<{ number: number; title: string; html_url: string; merged_at: string | null; base: { ref: string } }>>(
			`/repos/${repo}/commits/${sha}/pulls`,
			signal,
		)
		const merged = all.filter((p) => p.merged_at)
		const p = merged.find((x) => x.base.ref === branch) ?? merged[0]
		return p ? { number: p.number, title: p.title, url: p.html_url } : null
	}

	async detail(repo: string, number: number, signal?: AbortSignal): Promise<PrDetail> {
		checkRepo(repo)
		if (!Number.isInteger(number) || number < 1) throw new AppFail('invalid-input', 'Invalid pull request number.')
		const p = await this.get<RestPull>(`/repos/${repo}/pulls/${number}`, signal)
		return fromRestPull(p, this.login)
	}

	/**
	 * Who approved, requested changes or commented. With a token this includes GitHub's review decision; without one
	 * it comes from the REST review list, which has no decision. One request; read-only.
	 */
	async prReviews(repo: string, number: number, head: string, author: string | null, signal?: AbortSignal): Promise<PrReviewState> {
		checkRepo(repo)
		if (await this.token()) {
			const [owner, name] = repo.split('/')
			const d = await this.graphql<{
				repository: { pullRequest: (Parameters<typeof gqlReviewState>[0] & { author: { login: string } | null }) | null } | null
			}>(PR_REVIEWS_QUERY, { owner, name, number }, signal)
			const pr = d.repository?.pullRequest
			if (!pr) throw new AppFail('github-not-found', `${repo} has no pull request #${number}.`)
			return gqlReviewState(pr, pr.author?.login ?? author)
		}
		const raw: Array<{ user: { login: string } | null; state: string; submitted_at: string | null; commit_id: string | null }> = []
		for (let page = 1; page <= 3; page++) {
			const batch = await this.get<typeof raw>(`/repos/${repo}/pulls/${number}/reviews?per_page=100&page=${page}`, signal)
			raw.push(...batch)
			if (batch.length < 100) break
		}
		return summarizeReviews(
			raw.map((r) => ({ login: r.user?.login ?? null, state: r.state, at: r.submitted_at, commit: r.commit_id })),
			head,
			author,
			null,
		)
	}

	/**
	 * CI results GitHub reports for one commit: check runs (GitHub Actions and other apps) and commit statuses. Read-only;
	 * works without a token for public repositories.
	 */
	async checks(repo: string, sha: string, signal?: AbortSignal): Promise<CommitChecks> {
		checkRepo(repo)
		if (!/^[0-9a-f]{40}$/.test(sha)) throw new AppFail('invalid-input', 'Invalid commit.')
		const [runs, status] = await Promise.all([
			this.get<{
				total_count: number
				check_runs: Array<{
					id: number
					name: string
					status: string
					conclusion: string | null
					completed_at: string | null
					app: { name: string } | null
					output?: { annotations_count?: number } | null
				}>
			}>(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`, signal),
			this.get<{ statuses: Array<{ context: string; state: string; description: string | null }> }>(
				`/repos/${repo}/commits/${sha}/status?per_page=100`,
				signal,
			),
		])
		return {
			sha,
			runs: runs.check_runs.map((r) => ({
				id: r.id,
				annotations: r.output?.annotations_count ?? 0,
				name: r.name,
				app: r.app?.name ?? null,
				result: r.status === 'completed' ? (r.conclusion ?? 'neutral') : r.status,
				completedAt: r.completed_at ?? null,
			})),
			runsOmitted: Math.max(0, runs.total_count - runs.check_runs.length),
			statuses: status.statuses.map((x) => ({ name: x.context, result: x.state, description: x.description })),
		}
	}

	/** Line messages one check run attached to files (first 100). */
	async annotations(repo: string, runId: number, signal?: AbortSignal): Promise<Array<Omit<CiAnnotation, 'check'>>> {
		checkRepo(repo)
		if (!Number.isSafeInteger(runId) || runId <= 0) throw new AppFail('invalid-input', 'Invalid check run.')
		const list = await this.get<
			Array<{ path: string; start_line: number; end_line: number; annotation_level: string; title: string | null; message: string }>
		>(`/repos/${repo}/check-runs/${runId}/annotations?per_page=100`, signal)
		return list.map((a) => ({
			path: a.path,
			startLine: a.start_line,
			endLine: Math.max(a.start_line, a.end_line ?? a.start_line),
			level: a.annotation_level === 'failure' || a.annotation_level === 'warning' ? a.annotation_level : 'notice',
			title: a.title || null,
			message: a.message ?? '',
		}))
	}

	/**
	 * The plain-text log of one GitHub Actions job (a check run's id is its job's id). GitHub answers with a redirect to
	 * short-lived storage; the token is not sent there. Needs a token with Actions read access, even on public repos.
	 */
	async jobLog(repo: string, jobId: number, signal?: AbortSignal): Promise<string> {
		checkRepo(repo)
		if (!Number.isSafeInteger(jobId) || jobId <= 0) throw new AppFail('invalid-input', 'Invalid job.')
		const res = await this.request(`${this.base}/repos/${repo}/actions/jobs/${jobId}/logs`, { method: 'GET' }, signal)
		return await res.text()
	}

	/**
	 * Review comments and review summaries you wrote: on the pull requests you picked for your review style, or else on
	 * the 30 most recently updated pull requests you reviewed. Pending (unsubmitted) reviews are left out. Null without
	 * a token.
	 */
	async myReviewComments(
		picked: ReadonlyArray<{ repo: string; number: number }>,
		signal?: AbortSignal,
	): Promise<Array<{ body: string; createdAt: string | null }> | null> {
		if (!(await this.token())) return null
		const login = await this.viewerLogin(signal)
		const prs = picked.length ? await this.picked(picked, login, signal) : await this.searchReviewed('', login, signal)
		return prs.flatMap(myComments)
	}

	/**
	 * Pull requests you reviewed (not your own), most recently updated first, to pick the ones your review style is
	 * learned from. `query` narrows them with GitHub search words; a pull request link or "owner/name#123" looks up that
	 * one pull request, reviewed by you or not, so older ones can be picked too.
	 */
	async reviewedPrs(query: string, signal?: AbortSignal): Promise<Array<ReviewedPr>> {
		if (!(await this.token())) throw new AppFail('github-failed', 'Connect GitHub first, in Settings › GitHub.')
		const login = await this.viewerLogin(signal)
		const ref = parsePrRef(query)
		const prs = ref ? await this.picked([ref], login, signal) : await this.searchReviewed(query, login, signal)
		return prs.map((p) => ({
			repo: p.repository.nameWithOwner,
			number: p.number,
			title: p.title,
			url: p.url,
			updatedAt: p.updatedAt,
			comments: myComments(p).length,
		}))
	}

	private async viewerLogin(signal?: AbortSignal): Promise<string> {
		return this.login ?? (await this.graphql<{ viewer: { login: string } }>('query { viewer { login } }', {}, signal)).viewer.login
	}

	private async searchReviewed(words: string, login: string, signal?: AbortSignal): Promise<Array<GqlStylePr>> {
		const q = `is:pr reviewed-by:@me -author:@me archived:false ${words.replace(/\s+/g, ' ').trim().slice(0, 200)} sort:updated-desc`
		const data = await this.graphql<{ search: { nodes: Array<GqlStylePr | Record<string, never> | null> } }>(
			REVIEWED_PRS_QUERY,
			{ q, login },
			signal,
		)
		return data.search.nodes.filter((n): n is GqlStylePr => !!n && 'number' in n)
	}

	/** The pull requests in `prs`, in one request; ones that are gone or out of the token's reach are left out. */
	private async picked(
		prs: ReadonlyArray<{ repo: string; number: number }>,
		login: string,
		signal?: AbortSignal,
	): Promise<Array<GqlStylePr>> {
		const vars: Record<string, unknown> = { login }
		const decl: Array<string> = ['$login: String!']
		const parts = prs.slice(0, MAX_STYLE_PRS).map((p, i) => {
			checkRepo(p.repo)
			const [owner, name] = p.repo.split('/')
			Object.assign(vars, { [`o${i}`]: owner, [`n${i}`]: name, [`p${i}`]: p.number })
			decl.push(`$o${i}: String!`, `$n${i}: String!`, `$p${i}: Int!`)
			return `r${i}: repository(owner: $o${i}, name: $n${i}) { pullRequest(number: $p${i}) { ...StylePr } }`
		})
		const query = `query(${decl.join(', ')}) {\n  rateLimit { remaining limit resetAt }\n  ${parts.join('\n  ')}\n}\n${STYLE_PR_FRAGMENT}`
		// A pull request that can't be read comes back as an error on its own path; the others still count.
		const data = await this.graphql<Record<string, { pullRequest: GqlStylePr | null } | null>>(query, vars, signal, { ignore: () => true })
		return prs
			.slice(0, MAX_STYLE_PRS)
			.map((_, i) => data[`r${i}`]?.pullRequest ?? null)
			.filter((p): p is GqlStylePr => !!p)
	}

	// ─── Stacks ───────────────────────────────────────────────────────────────

	/**
	 * The merged pull request this one was stacked on, when GitHub retargeted it to its current base after that PR merged
	 * (or someone changed the base by hand): the last base change that ended at the current base names the previous
	 * base branch, and a merged pull request from that branch is the one. Null without a token or such a change. Read-only.
	 */
	async mergedStackParent(
		repo: string,
		number: number,
		signal?: AbortSignal,
	): Promise<{ number: number; branch: string; headSha: string; mergeCommit: string } | null> {
		checkRepo(repo)
		if (!(await this.token())) return null
		const [owner, name] = repo.split('/')
		const d = await this.graphql<{
			repository: {
				pullRequest: {
					baseRefName: string
					timelineItems: { nodes: Array<{ previousRefName?: string; currentRefName?: string; createdAt?: string } | null> }
				} | null
			} | null
		}>(BASE_CHANGES_QUERY, { owner, name, number }, signal)
		const pr = d.repository?.pullRequest
		const change = [...(pr?.timelineItems.nodes ?? [])]
			.reverse()
			.find((e) => e?.previousRefName && e.currentRefName === pr?.baseRefName && e.previousRefName !== pr?.baseRefName)
		if (!change?.previousRefName || !change.createdAt) return null
		const p = await this.graphql<{
			repository: {
				pullRequests: {
					nodes: Array<{
						number: number
						headRefOid: string
						mergedAt: string | null
						mergeCommit: { oid: string } | null
						headRepository: { nameWithOwner: string } | null
					} | null>
				}
			} | null
		}>(MERGED_FROM_BRANCH_QUERY, { owner, name, branch: change.previousRefName }, signal)
		// GitHub retargets when the merged branch is deleted, so the merge comes first; a minute's slack covers clock skew.
		const before = Date.parse(change.createdAt) + 60_000
		const parent = (p.repository?.pullRequests.nodes ?? [])
			.filter((n) => n?.mergeCommit && n.mergedAt && Date.parse(n.mergedAt) <= before)
			.filter((n) => n!.headRepository?.nameWithOwner.toLowerCase() === repo.toLowerCase())
			.sort((a, b) => b!.mergedAt!.localeCompare(a!.mergedAt!))[0]
		if (!parent || !isSha(parent.headRefOid) || !isSha(parent.mergeCommit!.oid)) return null
		return { number: parent.number, branch: change.previousRefName, headSha: parent.headRefOid, mergeCommit: parent.mergeCommit!.oid }
	}

	// ─── Description ──────────────────────────────────────────────────────────

	/**
	 * A pull request's description: the Markdown, GitHub's rendering of it, and whether you may edit it. One GraphQL
	 * query with a token; without one, the REST pull request in its HTML form (public repositories only).
	 */
	/** The newest commit on `branch` committed by `until` (an ISO time), or null when there is none. Read-only. */
	async branchTipAt(repo: string, branch: string, until: string, signal?: AbortSignal): Promise<string | null> {
		checkRepo(repo)
		const qs = new URLSearchParams({ sha: branch, until, per_page: '1' })
		const list = await this.get<Array<{ sha: string }>>(`/repos/${repo}/commits?${qs}`, signal)
		return list[0]?.sha ?? null
	}

	/** A pull request's changed files with their diffs, first page only (100 files). ETag-cached like every GET. */
	async prPatches(repo: string, number: number, signal?: AbortSignal): Promise<Array<CompareFile>> {
		checkRepo(repo)
		return this.get<Array<CompareFile>>(`/repos/${repo}/pulls/${number}/files?per_page=100`, signal)
	}

	async description(repo: string, number: number, signal?: AbortSignal): Promise<PrDescription> {
		checkRepo(repo)
		const fetchedAt = new Date().toISOString()
		if (await this.token()) {
			const pr = await this.descriptionNode(repo, number, signal)
			return {
				body: lf(pr.body),
				html: pr.bodyHTML,
				canEdit: pr.viewerCanUpdate,
				editIssue: pr.viewerCanUpdate ? null : 'Only the author and people with write access to the repository can edit the description.',
				updatedAt: pr.updatedAt,
				url: pr.url,
				fetchedAt,
			}
		}
		const res = await this.request(
			`${this.base}/repos/${repo}/pulls/${number}`,
			{ method: 'GET', headers: { accept: 'application/vnd.github.full+json' } },
			signal,
		)
		const p = (await res.json()) as { body: string | null; body_html?: string | null; updated_at: string | null; html_url: string }
		return {
			body: lf(p.body ?? ''),
			html: p.body_html ?? '',
			canEdit: false,
			editIssue: 'Connect GitHub to edit the description.',
			updatedAt: p.updated_at,
			url: p.html_url,
			fetchedAt,
		}
	}

	/** Markdown rendered the way GitHub renders it in this repository (issue links, mentions), for previewing an edit. */
	async renderMarkdown(repo: string, text: string, signal?: AbortSignal): Promise<string> {
		checkRepo(repo)
		const res = await this.request(
			`${this.base}/markdown`,
			{
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'text/html' },
				body: JSON.stringify({ text, mode: 'gfm', context: repo }),
			},
			signal,
		)
		return res.text()
	}

	/**
	 * Replaces the description, unless it changed on GitHub since `expected` was read: then nothing is written, so
	 * someone else's edit is never overwritten without you seeing it.
	 */
	async updateDescription(repo: string, number: number, expected: string, body: string): Promise<PrDescription> {
		checkRepo(repo)
		if (!(await this.token()))
			throw new AppFail('github-auth', 'Connect GitHub (a token, or your GitHub CLI login) to edit the description.')
		const now = await this.descriptionNode(repo, number)
		if (lf(now.body) !== lf(expected))
			throw new AppFail(
				'pr-changed',
				'The description was changed on GitHub since you started editing. Reload it to see the new text; your edit is kept.',
			)
		if (!now.viewerCanUpdate)
			throw new AppFail('github-forbidden', 'Only the author and people with write access to the repository can edit the description.')
		const d = await this.graphql<{ updatePullRequest: { pullRequest: DescriptionNode } }>(
			UPDATE_DESCRIPTION_MUTATION,
			{ input: { pullRequestId: now.id, body } },
			undefined,
			{ write: true },
		)
		const pr = d.updatePullRequest.pullRequest
		return {
			body: lf(pr.body),
			html: pr.bodyHTML,
			canEdit: pr.viewerCanUpdate,
			editIssue: null,
			updatedAt: pr.updatedAt,
			url: pr.url,
			fetchedAt: new Date().toISOString(),
		}
	}

	private async descriptionNode(repo: string, number: number, signal?: AbortSignal): Promise<DescriptionNode> {
		const [owner, name] = repo.split('/')
		const d = await this.graphql<{ repository: { pullRequest: DescriptionNode | null } | null }>(
			DESCRIPTION_QUERY,
			{ owner, name, number },
			signal,
		)
		const pr = d.repository?.pullRequest
		if (!pr) throw new AppFail('github-not-found', `${repo} has no pull request #${number}, or the token has no access to it.`)
		return pr
	}

	// ─── HTTP ─────────────────────────────────────────────────────────────────

	private async request(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
		const token = await this.token()
		const headers: Record<string, string> = {
			accept: 'application/vnd.github+json',
			'x-github-api-version': '2022-11-28',
			'user-agent': 'Review-desktop',
			...(init.headers as Record<string, string>),
		}
		if (token) headers.authorization = `Bearer ${token}`
		const timeout = AbortSignal.timeout(TIMEOUT_MS)
		let res: Response
		try {
			res = await this.fetch(url, { ...init, headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'follow' })
		} catch (e) {
			if (signal?.aborted) throw new AppFail('cancelled', 'Cancelled.')
			if (timeout.aborted) throw new AppFail('offline', 'GitHub did not respond within 20 seconds.')
			throw new AppFail('offline', `Could not reach GitHub (${e instanceof Error ? (e.cause as Error)?.message || e.message : e}).`)
		}
		const remaining = res.headers.get('x-ratelimit-remaining')
		const limit = res.headers.get('x-ratelimit-limit')
		const reset = res.headers.get('x-ratelimit-reset')
		if (remaining && limit && reset)
			this.rate = { remaining: Number(remaining), limit: Number(limit), resetAt: new Date(Number(reset) * 1000).toISOString() }
		if (res.status === 401) this.cliToken = null // re-read from gh next time
		if (!res.ok && res.status !== 304) throw await httpError(res, !!token, this.source())
		return res
	}

	/** `accept`: another media type, e.g. full+json to get `body_html` next to `body`. Cached apart from the default. */
	private async get<T>(path: string, signal?: AbortSignal, accept?: string): Promise<T> {
		const url = `${this.base}${path}`
		const key = accept ? `${accept} ${url}` : url
		const cached = this.etags.get(key)
		const headers: Record<string, string> = { ...(accept ? { accept } : {}), ...(cached ? { 'if-none-match': cached.etag } : {}) }
		const res = await this.request(url, { method: 'GET', headers }, signal)
		if (res.status === 304 && cached) return cached.body as T
		const body = (await res.json()) as T
		const etag = res.headers.get('etag')
		if (etag) {
			if (this.etags.size > 500) this.etags.delete(this.etags.keys().next().value!)
			this.etags.set(key, { etag, body })
		}
		return body
	}

	private async graphql<T>(
		query: string,
		variables: Record<string, unknown>,
		signal?: AbortSignal,
		options: {
			write?: boolean
			ignore?: (path: Array<string | number>) => boolean
			ignored?: Array<GqlError> // collects the errors `ignore` let through, for callers that judge them one by one
		} = {},
	): Promise<T> {
		if (options.write) await this.paceWrites()
		const res = await this.request(
			`${this.base}/graphql`,
			{ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) },
			signal,
		)
		const body = (await res.json()) as {
			data?: T & { rateLimit?: { remaining: number; limit: number; resetAt: string } }
			errors?: Array<GqlError>
		}
		if (body.data?.rateLimit) this.rate = body.data.rateLimit
		const skip = (e: GqlError): boolean => !!(body.data && e.path && options.ignore?.(e.path))
		options.ignored?.push(...(body.errors ?? []).filter(skip))
		const err = body.errors?.find((e) => !skip(e))
		if (err) {
			const fail = gqlFail(err, !!options.write)
			if (fail.code !== 'github-failed' || options.write || !body.data) throw fail
		}
		if (!body.data) throw new AppFail('github-failed', 'GitHub returned an empty response.')
		return body.data
	}

	// GitHub asks integrations to space out requests that create content, or it applies secondary rate limits.
	private lastWrite = 0
	private async paceWrites(): Promise<void> {
		const wait = this.lastWrite + WRITE_SPACING_MS - Date.now()
		if (wait > 0) await new Promise((r) => setTimeout(r, wait))
		this.lastWrite = Date.now()
	}

	// ─── Publishing reviews ──────────────────────────────────────────────────

	/**
	 * The pull request's node id and head, the viewer's pending review (at most one per user and PR, visible only to
	 * them) with its comments, and the current state of previously published reviews. Read-only.
	 */
	async reviewState(repo: string, number: number, knownReviewIds: Array<string>): Promise<ReviewState> {
		checkRepo(repo)
		if (!(await this.token())) throw new AppFail('github-auth', 'Connect GitHub (a token, or your GitHub CLI login) to publish reviews.')
		const [owner, name] = repo.split('/')
		const d = await this.graphql<GqlReviewState>(
			REVIEW_STATE_QUERY,
			{ owner, name, number, ids: knownReviewIds },
			undefined,
			{ ignore: (path) => path[0] === 'nodes' }, // deleted reviews come back as null with a NOT_FOUND error
		)
		const pr = d.repository?.pullRequest
		if (!pr) throw new AppFail('github-not-found', `${repo} has no pull request #${number}, or the token has no access to it.`)
		const pending = pr.reviews.nodes.find((r) => r.viewerDidAuthor) ?? null
		return {
			viewer: d.viewer.login,
			prId: pr.id,
			url: pr.url,
			headSha: pr.headRefOid,
			autoMerge: pr.isInMergeQueue ? 'merge-queue' : pr.autoMergeRequest ? 'auto-merge' : null,
			pending: pending && {
				id: pending.id,
				url: pending.url,
				commit: pending.commit?.oid ?? '',
				comments: pending.comments.nodes.map((c) => ({
					id: c.id,
					url: c.url,
					body: c.body,
					path: c.path,
					line: c.line ?? c.originalLine ?? null,
				})),
			},
			known: d.nodes
				.filter((n): n is NonNullable<typeof n> => !!n && typeof n.id === 'string')
				.map((n) => ({ id: n.id, state: n.state, url: n.url, submittedAt: n.submittedAt })),
		}
	}

	/**
	 * Issues behind a pull request: the ones it closes (GitHub's closing references, which need a token) and the ones
	 * `mentioned` in its description, with their latest comments. Read-only. A mentioned number that is a pull request,
	 * or that the token can't see, is left out; the closing references are skipped without a token.
	 */
	async linkedIssues(
		repo: string,
		number: number,
		mentioned: Array<{ repo: string; number: number }>,
		signal?: AbortSignal,
	): Promise<Array<LinkedIssue>> {
		checkRepo(repo)
		const refs = mentioned.filter((r) => REPO_RE.test(r.repo) && Number.isInteger(r.number) && r.number > 0).slice(0, MAX_MENTIONED)
		if (!(await this.token())) {
			const out: Array<LinkedIssue> = []
			for (const r of refs) {
				try {
					const i = await this.get<RestIssueDetail>(`/repos/${r.repo}/issues/${r.number}`, signal)
					if (i.pull_request) continue
					const comments = i.comments
						? await this.get<Array<RestIssueComment>>(`/repos/${r.repo}/issues/${r.number}/comments?per_page=100`, signal)
						: []
					out.push({
						repo: r.repo,
						number: r.number,
						title: i.title,
						url: i.html_url,
						state: i.state.toUpperCase(),
						body: i.body ?? '',
						author: i.user?.login ?? null,
						association: i.author_association ?? null,
						closes: false,
						commentsTotal: i.comments,
						comments: comments.slice(-ISSUE_COMMENTS).map((c) => ({
							author: c.user?.login ?? null,
							association: c.author_association,
							body: c.body ?? '',
							createdAt: c.created_at,
						})),
					})
				} catch (e) {
					if (signal?.aborted) throw e
				}
			}
			return out
		}
		const [owner, name] = repo.split('/')
		// Mentioned references are aliased into the same query; one that is missing or a pull request comes back null.
		const aliases = refs
			.map((r, i) => {
				const [o, n] = r.repo.split('/')
				return `m${i}: repository(owner: ${JSON.stringify(o)}, name: ${JSON.stringify(n)}) { issueOrPullRequest(number: ${r.number}) { ... on Issue { ...LinkedIssue } } }`
			})
			.join('\n')
		type Node = GqlLinkedIssue | Record<string, never> | null
		const d = await this.graphql<
			{ repository: { pullRequest: { closingIssuesReferences: { nodes: Array<GqlLinkedIssue | null> } } | null } | null } & Record<
				string,
				{ issueOrPullRequest: Node } | null | unknown
			>
		>(
			`query($owner: String!, $name: String!, $number: Int!) {
	repository(owner: $owner, name: $name) { pullRequest(number: $number) { closingIssuesReferences(first: ${MAX_CLOSING}) { nodes { ...LinkedIssue } } } }
	${aliases}
}
fragment LinkedIssue on Issue {
	number title url state body author { login } authorAssociation
	repository { nameWithOwner }
	comments(last: ${ISSUE_COMMENTS}) { totalCount nodes { author { login } authorAssociation body createdAt } }
}`,
			{ owner, name, number },
			signal,
			{ ignore: (path) => typeof path[0] === 'string' && /^m\d+$/.test(path[0]) },
		)
		const toIssue = (n: GqlLinkedIssue, closes: boolean): LinkedIssue => ({
			repo: n.repository.nameWithOwner,
			number: n.number,
			title: n.title,
			url: n.url,
			state: n.state,
			body: n.body ?? '',
			author: n.author?.login ?? null,
			association: n.authorAssociation ?? null,
			closes,
			commentsTotal: n.comments.totalCount,
			comments: n.comments.nodes.map((c) => ({
				author: c.author?.login ?? null,
				association: c.authorAssociation ?? null,
				body: c.body ?? '',
				createdAt: c.createdAt,
			})),
		})
		const out = (d.repository?.pullRequest?.closingIssuesReferences.nodes ?? [])
			.filter((n): n is GqlLinkedIssue => !!n)
			.map((n) => toIssue(n, true))
		refs.forEach((_, i) => {
			const n = (d[`m${i}`] as { issueOrPullRequest: Node } | null | undefined)?.issueOrPullRequest
			if (isIssue(n) && !out.some((x) => x.repo.toLowerCase() === n.repository.nameWithOwner.toLowerCase() && x.number === n.number))
				out.push(toIssue(n, false))
		})
		return out
	}

	/**
	 * A pull request's commits as GitHub lists them (at most 250, oldest first): each author's GitHub login when GitHub
	 * linked one (null otherwise, never guessed from a name), the email in the commit, and the message. Read-only.
	 */
	async prCommits(repo: string, number: number, signal?: AbortSignal): Promise<Array<PrCommit>> {
		checkRepo(repo)
		const out: Array<PrCommit> = []
		for (let page = 1; page <= 3; page++) {
			const batch = await this.get<Array<RestPrCommit>>(`/repos/${repo}/pulls/${number}/commits?per_page=100&page=${page}`, signal)
			for (const c of batch)
				out.push({
					sha: c.sha,
					login: c.author?.login ?? null,
					bot: c.author?.type === 'Bot',
					email: c.commit.author?.email ?? null,
					message: c.commit.message ?? '',
				})
			if (batch.length < 100) break
		}
		return out
	}

	/** Whether `number` in `repo` is an issue rather than a pull request. Read-only; throws when it can't be read. */
	async isIssue(repo: string, number: number, signal?: AbortSignal): Promise<boolean> {
		checkRepo(repo)
		const i = await this.get<RestIssueDetail>(`/repos/${repo}/issues/${number}`, signal)
		return !i.pull_request
	}

	/**
	 * Who GitHub lets you @mention in `repo` (collaborators, org members and people who took part), matching `query` on
	 * login or name: the same list github.com suggests from. Read-only; empty without a token, which GitHub requires.
	 */
	async mentionable(repo: string, query: string, signal?: AbortSignal): Promise<Array<MentionUser>> {
		checkRepo(repo)
		if (!(await this.token())) return []
		const [owner, name] = repo.split('/')
		const d = await this.graphql<{
			repository: { mentionableUsers: { nodes: Array<{ login: string; name: string | null } | null> } } | null
		}>(MENTIONABLE_QUERY, { owner, name, q: query.trim() || null }, signal)
		return (d.repository?.mentionableUsers.nodes ?? []).flatMap((u) =>
			u && LOGIN_RE.test(u.login) ? [{ login: u.login, name: u.name?.trim().slice(0, 100) || null }] : [],
		)
	}

	/**
	 * The PR's existing review threads, reviews and conversation. Read-only. With a token this is GraphQL, the only
	 * API that reports resolved and outdated threads; without one it falls back to REST and says resolved state is
	 * unknown.
	 */
	async activity(repo: string, number: number, signal?: AbortSignal): Promise<Activity> {
		checkRepo(repo)
		if (!(await this.token())) {
			const pr = await this.detail(repo, number, signal)
			const comments: Array<RestReviewComment> = []
			let page = 1
			for (; page <= 5; page++) {
				const batch = await this.get<Array<RestReviewComment>>(
					`/repos/${repo}/pulls/${number}/comments?per_page=100&page=${page}`,
					signal,
					WITH_HTML,
				)
				comments.push(...batch)
				if (batch.length < 100) break
			}
			const [reviews, issue] = await Promise.all([
				this.get<Array<RestReview>>(`/repos/${repo}/pulls/${number}/reviews?per_page=100`, signal, WITH_HTML),
				this.get<Array<RestIssueComment>>(`/repos/${repo}/issues/${number}/comments?per_page=100`, signal, WITH_HTML),
			])
			return fromRest(pr, comments, page > 5, reviews, issue, this.login)
		}
		const [owner, name] = repo.split('/')
		type Pr = NonNullable<NonNullable<GqlActivity['repository']>['pullRequest']>
		const pages: Array<Pr> = []
		let viewer = this.login
		let after: string | null = null
		for (let i = 0; i < THREAD_PAGES; i++) {
			const d: GqlActivity = await this.graphql<GqlActivity>(ACTIVITY_QUERY, { owner, name, number, after, first: i === 0 }, signal)
			const pr: Pr | null | undefined = d.repository?.pullRequest
			if (!pr) throw new AppFail('github-not-found', `${repo} has no pull request #${number}, or the token has no access to it.`)
			viewer = d.viewer?.login ?? viewer
			pages.push(pr)
			if (!pr.reviewThreads.pageInfo.hasNextPage) break
			after = pr.reviewThreads.pageInfo.endCursor
		}
		return fromGraphql(pages, viewer)
	}

	/**
	 * Creates the viewer's empty pending review on `commit`, or a submitted review when `event` is set. Comments are
	 * added afterwards with `reviewWrites`: `DraftPullRequestReviewThread` (the inline form) has no `subjectType`, so it
	 * cannot carry file-level comments.
	 */
	async addReview(
		prId: string,
		commit: string,
		submit: { event: ReviewEvent; body: string } | null = null,
	): Promise<{ review: { id: string; url: string } }> {
		const d = await this.graphql<{ addPullRequestReview: { pullRequestReview: { id: string; url: string } } }>(
			ADD_REVIEW_MUTATION,
			{ input: { pullRequestId: prId, commitOID: commit, ...(submit ?? {}) } },
			undefined,
			{ write: true },
		)
		return { review: d.addPullRequestReview.pullRequestReview }
	}

	/**
	 * Several new threads, replies in threads (issue #373) and comment edits in one request (issue #242): each is its own mutation in one document, which
	 * GitHub runs one after another, so a batch costs one paced write instead of one per comment. Each write succeeds or
	 * fails on its own; the results are in the order given. A failure of the whole request throws.
	 */
	async reviewWrites(writes: ReadonlyArray<ReviewWrite>): Promise<Array<{ id: string; url: string } | AppFail>> {
		if (!writes.length) return []
		const vars = writes.map(
			(w, i) =>
				`$i${i}: ${w.kind === 'thread' ? 'AddPullRequestReviewThreadInput' : w.kind === 'reply' ? 'AddPullRequestReviewThreadReplyInput' : 'UpdatePullRequestReviewCommentInput'}!`,
		)
		const fields = writes.map((w, i) =>
			w.kind === 'thread'
				? `w${i}: addPullRequestReviewThread(input: $i${i}) { thread { comments(first: 1) { nodes { id url } } } }`
				: w.kind === 'reply'
					? `w${i}: addPullRequestReviewThreadReply(input: $i${i}) { comment { id url } }`
					: `w${i}: updatePullRequestReviewComment(input: $i${i}) { pullRequestReviewComment { id url } }`,
		)
		const variables = Object.fromEntries(
			writes.map((w, i) => [
				`i${i}`,
				w.kind === 'thread'
					? { pullRequestReviewId: w.reviewId, ...w.thread }
					: w.kind === 'reply'
						? { pullRequestReviewId: w.reviewId, pullRequestReviewThreadId: w.threadId, body: w.body }
						: { pullRequestReviewCommentId: w.commentId, body: w.body },
			]),
		)
		const ignored: Array<GqlError> = []
		const d = await this.graphql<Record<string, GqlWriteResult | null>>(
			`mutation(${vars.join(', ')}) {\n  ${fields.join('\n  ')}\n}`,
			variables,
			undefined,
			{ write: true, ignore: (path) => /^w\d+$/.test(String(path[0])), ignored },
		)
		return writes.map((w, i) => {
			const err = ignored.find((e) => e.path?.[0] === `w${i}`)
			if (err) return gqlFail(err, true)
			const r = d[`w${i}`]
			const c = w.kind === 'thread' ? r?.thread?.comments.nodes[0] : w.kind === 'reply' ? r?.comment : r?.pullRequestReviewComment
			return c ?? new AppFail('github-failed', 'GitHub did not create the comment.')
		})
	}

	/**
	 * Replies to a review thread of this pull request and/or resolves it. Posted straight away, like GitHub's own Reply
	 * (GitHub keeps it pending if you have a pending review). The thread is checked to belong to the PR first.
	 */
	async replyToThread(repo: string, number: number, threadId: string, body: string, resolve: boolean): Promise<void> {
		checkRepo(repo)
		if (!(await this.token())) throw new AppFail('github-auth', 'Connect GitHub (a token, or your GitHub CLI login) to reply.')
		const d = await this.graphql<{ node: { pullRequest?: { number: number; repository: { nameWithOwner: string } } } | null }>(
			THREAD_PR_QUERY,
			{ id: threadId },
		)
		const pr = d.node?.pullRequest
		if (!pr || pr.number !== number || pr.repository.nameWithOwner.toLowerCase() !== repo.toLowerCase())
			throw new AppFail('invalid-input', 'That thread is not on this pull request.')
		if (body.trim())
			await this.graphql(REPLY_MUTATION, { input: { pullRequestReviewThreadId: threadId, body } }, undefined, { write: true })
		if (resolve) await this.graphql(RESOLVE_MUTATION, { input: { threadId } }, undefined, { write: true })
	}

	/** Posts `body` as a new comment in the pull request's conversation (issue #398), straight away. */
	async commentOnPr(repo: string, number: number, body: string): Promise<void> {
		checkRepo(repo)
		if (!(await this.token())) throw new AppFail('github-auth', 'Connect GitHub (a token, or your GitHub CLI login) to reply.')
		const pr = await this.descriptionNode(repo, number)
		await this.graphql(ADD_COMMENT_MUTATION, { input: { subjectId: pr.id, body } }, undefined, { write: true })
	}

	async submitReview(reviewId: string, event: ReviewEvent, body: string): Promise<{ id: string; url: string; submittedAt: string | null }> {
		const d = await this.graphql<{
			submitPullRequestReview: { pullRequestReview: { id: string; url: string; submittedAt: string | null } }
		}>(SUBMIT_MUTATION, { input: { pullRequestReviewId: reviewId, event, body: body || null } }, undefined, { write: true })
		return d.submitPullRequestReview.pullRequestReview
	}
}

const WRITE_SPACING_MS = 800

/** An issue behind a pull request, as the reviewer is told about it. */
export interface LinkedIssue {
	repo: string // "owner/name"
	number: number
	title: string
	url: string
	state: string // OPEN, CLOSED
	body: string
	closes: boolean // a closing reference ("Fixes #12"); false: only mentioned in the description
	commentsTotal: number
	comments: Array<{ author: string | null; association?: string | null; body: string; createdAt: string | null }> // the latest ones, oldest first
	author?: string | null // who opened the issue
	association?: string | null // their role on its repository (OWNER, MEMBER, NONE…)
}

const MAX_CLOSING = 5
const MAX_MENTIONED = 5
const ISSUE_COMMENTS = 20

function isIssue(n: unknown): n is GqlLinkedIssue {
	return !!n && typeof (n as GqlLinkedIssue).number === 'number'
}

interface GqlLinkedIssue {
	number: number
	title: string
	url: string
	state: string
	body: string | null
	author?: { login: string } | null
	authorAssociation?: string | null
	repository: { nameWithOwner: string }
	comments: {
		totalCount: number
		nodes: Array<{ author: { login: string } | null; authorAssociation?: string | null; body: string | null; createdAt: string | null }>
	}
}

/** One commit of a pull request, for telling whose work it carries. */
export interface PrCommit {
	sha: string
	login: string | null // the author's GitHub account, as GitHub linked it from the commit's email; null: none
	bot: boolean
	email: string | null
	message: string
}

interface RestPrCommit {
	sha: string
	author?: { login: string; type?: string } | null
	commit: { author?: { email?: string | null } | null; message?: string | null }
}

interface RestIssueDetail {
	title: string
	user?: { login: string } | null
	author_association?: string | null
	html_url: string
	state: string
	body: string | null
	comments: number
	pull_request?: unknown
}

export interface CommitChecks {
	sha: string
	runs: Array<{ id: number; annotations: number; name: string; app: string | null; result: string; completedAt?: string | null }> // result: a conclusion (success, failure…) or queued / in_progress
	runsOmitted: number
	statuses: Array<{ name: string; result: string; description: string | null }> // success, failure, error, pending
}

export interface ThreadInput {
	body: string
	path: string
	subjectType: 'LINE' | 'FILE'
	side?: 'LEFT' | 'RIGHT'
	line?: number
	startLine?: number
	startSide?: 'LEFT' | 'RIGHT'
}

/** A write to the pending review: a new thread on it, or a new body for one of its comments. */
export type ReviewWrite =
	| { kind: 'thread'; reviewId: string; thread: ThreadInput }
	| { kind: 'reply'; reviewId: string; threadId: string; body: string }
	| { kind: 'update'; commentId: string; body: string }

interface GqlWriteResult {
	thread?: { comments: { nodes: Array<{ id: string; url: string }> } } | null
	pullRequestReviewComment?: { id: string; url: string } | null
	comment?: { id: string; url: string } | null
}

export interface ReviewState {
	viewer: string
	prId: string
	url: string
	headSha: string
	autoMerge: PrAutoMerge | null // an approval could merge it without a person
	pending: {
		id: string
		url: string
		commit: string
		comments: Array<{ id: string; url: string; body: string; path: string; line: number | null }>
	} | null
	known: Array<{ id: string; state: string; url: string; submittedAt: string | null }>
}

interface GqlReviewState {
	viewer: { login: string }
	repository: {
		pullRequest: {
			id: string
			url: string
			headRefOid: string
			isInMergeQueue: boolean
			autoMergeRequest: { enabledAt: string | null } | null
			reviews: {
				nodes: Array<{
					id: string
					url: string
					viewerDidAuthor: boolean
					commit: { oid: string } | null
					comments: {
						nodes: Array<{ id: string; url: string; body: string; path: string; line: number | null; originalLine: number | null }>
					}
				}>
			}
		} | null
	} | null
	nodes: Array<{ id: string; state: string; url: string; submittedAt: string | null } | null>
}

// ponytail: reads the first 100 comments of the pending review; paginate if reviews ever get larger than that.
const REVIEW_STATE_QUERY = `query($owner: String!, $name: String!, $number: Int!, $ids: [ID!]!) {
  viewer { login }
  rateLimit { remaining limit resetAt }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id url headRefOid isInMergeQueue autoMergeRequest { enabledAt }
      reviews(states: [PENDING], first: 10) {
        nodes { id url viewerDidAuthor commit { oid } comments(first: 100) { nodes { id url body path line originalLine } } }
      }
    }
  }
  nodes(ids: $ids) { ... on PullRequestReview { id state url submittedAt } }
}`

interface GqlStylePr {
	number: number
	title: string
	url: string
	updatedAt: string | null
	repository: { nameWithOwner: string }
	reviews: {
		nodes: Array<{
			body: string | null
			submittedAt: string | null
			comments: { nodes: Array<{ body: string | null; createdAt: string | null } | null> }
		} | null>
	} | null
}

/** Your review summaries and review comments on one pull request, without empty ones. */
function myComments(pr: GqlStylePr): Array<{ body: string; createdAt: string | null }> {
	const out: Array<{ body: string; createdAt: string | null }> = []
	for (const r of pr.reviews?.nodes ?? []) {
		if (!r) continue
		if (r.body?.trim()) out.push({ body: r.body, createdAt: r.submittedAt })
		for (const c of r.comments.nodes) if (c?.body?.trim()) out.push({ body: c.body, createdAt: c.createdAt })
	}
	return out
}

// Your last 10 reviews on a pull request with 30 comments each is plenty for a style note.
const STYLE_PR_FRAGMENT = `fragment StylePr on PullRequest {
  number title url updatedAt repository { nameWithOwner }
  reviews(author: $login, states: [COMMENTED, APPROVED, CHANGES_REQUESTED, DISMISSED], last: 10) {
    nodes { body submittedAt comments(first: 30) { nodes { body createdAt } } }
  }
}`

const REVIEWED_PRS_QUERY = `query($q: String!, $login: String!) {
  rateLimit { remaining limit resetAt }
  search(query: $q, type: ISSUE, first: 30) { nodes { ...StylePr } }
}
${STYLE_PR_FRAGMENT}`

const ADD_REVIEW_MUTATION = `mutation($input: AddPullRequestReviewInput!) {
  addPullRequestReview(input: $input) { pullRequestReview { id url } }
}`

const BASE_CHANGES_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    baseRefName
    timelineItems(itemTypes: [BASE_REF_CHANGED_EVENT], last: 20) {
      nodes { ... on BaseRefChangedEvent { previousRefName currentRefName createdAt } }
    }
  } }
}`

const MERGED_FROM_BRANCH_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, states: MERGED, last: 5) {
      nodes { number headRefOid mergedAt mergeCommit { oid } headRepository { nameWithOwner } }
    }
  }
}`

interface DescriptionNode {
	id: string
	body: string
	bodyHTML: string
	viewerCanUpdate: boolean
	updatedAt: string | null
	url: string
}

const DESCRIPTION_FIELDS = 'id body bodyHTML viewerCanUpdate updatedAt url'

const DESCRIPTION_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${DESCRIPTION_FIELDS} } }
}`

const UPDATE_DESCRIPTION_MUTATION = `mutation($input: UpdatePullRequestInput!) {
  updatePullRequest(input: $input) { pullRequest { ${DESCRIPTION_FIELDS} } }
}`

/** GitHub stores text edited in the browser with CRLF line endings; the app compares and edits with LF. */
function lf(s: string): string {
	return s.replace(/\r\n?/g, '\n')
}

const SUBMIT_MUTATION = `mutation($input: SubmitPullRequestReviewInput!) {
  submitPullRequestReview(input: $input) { pullRequestReview { id url submittedAt } }
}`

const THREAD_PR_QUERY = `query($id: ID!) {
  node(id: $id) { ... on PullRequestReviewThread { pullRequest { number repository { nameWithOwner } } } }
}`

const REPLY_MUTATION = `mutation($input: AddPullRequestReviewThreadReplyInput!) {
  addPullRequestReviewThreadReply(input: $input) { comment { id } }
}`

const ADD_COMMENT_MUTATION = `mutation($input: AddCommentInput!) {
  addComment(input: $input) { commentEdge { node { id } } }
}`

const RESOLVE_MUTATION = `mutation($input: ResolveReviewThreadInput!) {
  resolveReviewThread(input: $input) { thread { id } }
}`

interface GqlError {
	type?: string
	message: string
	path?: Array<string | number>
}

/** What a GraphQL error means for the app. */
function gqlFail(err: GqlError, write: boolean): AppFail {
	if (err.type === 'RATE_LIMITED') return new AppFail('github-rate-limited', `GitHub rate limit reached: ${err.message}`)
	if (err.type === 'FORBIDDEN' || err.type === 'INSUFFICIENT_SCOPES')
		return new AppFail(
			'github-forbidden',
			write
				? `The GitHub token cannot write to this pull request (${err.message}). Publishing needs a token with “Pull requests: Read and write” for this repository.`
				: `The GitHub token cannot read this: ${err.message}`,
		)
	if (err.type === 'NOT_FOUND') return new AppFail('github-not-found', err.message)
	return new AppFail('github-failed', `GitHub: ${err.message}`)
}

function checkRepo(repo: string): void {
	if (!REPO_RE.test(repo)) throw new AppFail('invalid-input', 'Invalid GitHub repository.')
}

async function httpError(res: Response, authed: boolean, source: 'app' | 'gh' | null = null): Promise<AppFail> {
	let message = ''
	let details = ''
	try {
		const b = (await res.json()) as { message?: string; errors?: Array<{ message?: string }> }
		message = b.message ?? ''
		details = (b.errors ?? []).map((e) => e.message ?? '').join(' ')
	} catch {
		/* not JSON */
	}
	const reset = res.headers.get('x-ratelimit-reset')
	const at = reset ? new Date(Number(reset) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null
	if (res.status === 429 || (res.status === 403 && (res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(message)))) {
		const when = res.headers.get('retry-after') ? `in ${res.headers.get('retry-after')} s` : at ? `at ${at}` : 'soon'
		return new AppFail(
			'github-rate-limited',
			`GitHub rate limit reached; it resets ${when}.${authed ? '' : ' Connect a GitHub token for a much higher limit.'}`,
		)
	}
	if (res.status === 401)
		return new AppFail(
			'github-auth',
			source === 'gh'
				? 'GitHub rejected the GitHub CLI’s token. Run “gh auth login” (or “gh auth refresh”) in a terminal.'
				: 'GitHub rejected the token (expired or revoked). Enter a new one under GitHub.',
		)
	if (res.status === 403) {
		if (res.headers.get('x-github-sso'))
			return new AppFail(
				'github-forbidden',
				'This organization requires single sign-on. Authorize the token for the organization on GitHub.',
			)
		return new AppFail(
			'github-forbidden',
			`GitHub denied access${message ? `: ${message}` : ''}. The token needs "Pull requests: Read" for this repository.`,
		)
	}
	if (res.status === 404)
		return new AppFail(
			'github-not-found',
			authed ? 'Not found on GitHub, or the token has no access to it.' : 'Not found on GitHub. Private repositories need a GitHub token.',
		)
	// Search reports an inaccessible (e.g. private) repository as a validation error rather than 404.
	if (res.status === 422 && /cannot be searched|do not have permission/i.test(details))
		return new AppFail(
			'github-not-found',
			authed ? 'Not found on GitHub, or the token has no access to it.' : 'Not found on GitHub. Private repositories need a GitHub token.',
		)
	if (res.status === 422) return new AppFail('github-failed', `GitHub could not run this search: ${details || message || 'invalid query'}.`)
	return new AppFail('github-failed', `GitHub returned ${res.status}${message ? `: ${message}` : ''}.`)
}

// ─── Wire formats ───────────────────────────────────────────────────────────

// Approvals and change requests stand until replaced, so they come from latestOpinionatedReviews; latestReviews adds
// people who only commented.
const REVIEW_FIELDS = `headRefOid reviewDecision
        latestOpinionatedReviews(first: 20) { nodes { author { login } state submittedAt commit { oid } } }
        latestReviews(first: 20) { nodes { author { login } state submittedAt commit { oid } } }`

const SEARCH_QUERY = `query($q: String!, $first: Int!, $after: String) {
  viewer { login }
  rateLimit { remaining limit resetAt }
  search(type: ISSUE, query: $q, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title url state isDraft updatedAt
        author { login }
        repository { nameWithOwner }
        headRefName baseRefName isCrossRepository
        headRepositoryOwner { login }
        reviewRequests(first: 10) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } ... on Bot { login } ... on Mannequin { login } } } }
        ${REVIEW_FIELDS}
      }
    }
  }
}`

interface GitHubPrefs {
	version: 1
	useCli: boolean
	notifications: NotificationPrefs
	soundOff: boolean // "Play a sound" was off, from before sounds became an app setting; read once, by soundsWereOff
	autoReview: boolean
	autoReviewCommits: boolean
	autoReviewSubmit: boolean // false: prepare the review for you to submit
}

const GRAPH_TTL_MS = 2 * 60_000
const COLLECTOR_MAX = 100 // stack parents checked for merged PRs, in one query
const GRAPH_MAX_PAGES = 10 // 1,000 open pull requests
const PR_FILES_BATCH = 25 // pull requests per file-list query: 2,500 file nodes at most

const GRAPH_QUERY = `query($owner: String!, $name: String!, $after: String) {
  rateLimit { remaining limit resetAt }
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { number title url isDraft updatedAt author { login } headRefName baseRefName isCrossRepository }
    }
  }
}`

interface GqlGraph {
	repository: {
		pullRequests: {
			pageInfo: { hasNextPage: boolean; endCursor: string | null }
			nodes: Array<Pick<
				GqlPr,
				'number' | 'title' | 'url' | 'isDraft' | 'updatedAt' | 'author' | 'headRefName' | 'baseRefName' | 'isCrossRepository'
			> | null>
		}
	} | null
}

// The pull request's review decision and each person's latest reviews, for one PR (the preview and an open review).
const MENTIONABLE_QUERY = `query($owner: String!, $name: String!, $q: String) {
  rateLimit { remaining limit resetAt }
  repository(owner: $owner, name: $name) { mentionableUsers(first: 8, query: $q) { nodes { login name } } }
}`

/** A GitHub login as GitHub allows it, so nothing else ends up in a comment as a mention. */
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/

const PR_REVIEWS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  rateLimit { remaining limit resetAt }
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { author { login } ${REVIEW_FIELDS} } }
}`

interface GqlPr {
	number: number
	title: string
	url: string
	state: 'OPEN' | 'CLOSED' | 'MERGED'
	isDraft: boolean
	updatedAt: string
	author: { login: string } | null
	headRefName: string
	baseRefName: string
	isCrossRepository: boolean
	headRepositoryOwner: { login: string } | null
	repository?: { nameWithOwner: string } | null
	reviewRequests: { nodes: Array<{ requestedReviewer: { __typename: string; login?: string; slug?: string } | null }> } | null
	headRefOid?: string
	reviewDecision?: string | null
	latestOpinionatedReviews?: { nodes: Array<GqlReview | null> } | null
	latestReviews?: { nodes: Array<GqlReview | null> } | null
}

/** A file in GitHub's compare response. `patch` is left out for binary files and very large diffs. */
export interface CompareFile {
	filename: string
	status: string
	previous_filename?: string
	sha?: string | null // the file's blob at the head
	patch?: string
}

const COMPARE_FILE_CAP = 300 // GitHub lists at most this many files in a comparison

/**
 * What the author changed, line by line, without where it sits: each file's name, status and added or removed lines,
 * leaving out line numbers and unchanged context, which move when the base branch is merged in. A file without a
 * patch (binary or too large) counts by its whole content, so a base change to it counts too. Null when GitHub cut
 * the file list short, since the rest is unknown.
 */
export function ownChangesKey(files: ReadonlyArray<CompareFile>): string | null {
	if (files.length >= COMPARE_FILE_CAP) return null
	const each = files.map((f) => {
		const lines = f.patch === undefined ? [`blob ${f.sha ?? ''}`] : f.patch.split('\n').filter((l) => /^[-+\\]/.test(l))
		return [f.status, f.previous_filename ?? '', f.filename, ...lines].join('\n')
	})
	return JSON.stringify(each.sort())
}

/** The commit of the viewer's latest submitted review, of any kind. */
function reviewedCommit(n: GqlPr, viewer: string): string | null {
	const mine = [...(n.latestReviews?.nodes ?? []), ...(n.latestOpinionatedReviews?.nodes ?? [])].filter(
		(r): r is GqlReview => !!r && !!r.submittedAt && r.state !== 'PENDING' && r.author?.login.toLowerCase() === viewer.toLowerCase(),
	)
	const latest = mine.sort((a, b) => b.submittedAt!.localeCompare(a.submittedAt!))[0]
	return latest?.commit?.oid ?? null
}

interface GqlReview {
	author: { login: string } | null
	state: string
	submittedAt: string | null
	commit: { oid: string } | null
}

function gqlReviewState(
	n: Pick<GqlPr, 'headRefOid' | 'reviewDecision' | 'latestOpinionatedReviews' | 'latestReviews'>,
	author: string | null,
): PrReviewState {
	const raw = [...(n.latestOpinionatedReviews?.nodes ?? []), ...(n.latestReviews?.nodes ?? [])]
		.filter((r): r is GqlReview => !!r)
		.map((r) => ({ login: r.author?.login ?? null, state: r.state, at: r.submittedAt, commit: r.commit?.oid ?? null }))
	return summarizeReviews(raw, n.headRefOid ?? null, author, n.reviewDecision ?? null)
}

const VERDICT: Record<string, ReviewVerdict> = {
	APPROVED: 'approved',
	CHANGES_REQUESTED: 'changes-requested',
	COMMENTED: 'commented',
	DISMISSED: 'dismissed',
}
const VERDICT_ORDER: Record<ReviewVerdict, number> = { 'changes-requested': 0, approved: 1, commented: 2, dismissed: 3 }

/**
 * Each person's standing review. An approval or change request stands until that person approves, requests changes or
 * is dismissed again; a later comment review doesn't undo it (as on GitHub). The PR author's own replies and pending
 * reviews don't count. `stale`: given on an older commit than `head`. `behind`: the person's latest review of any kind is
 * on an older commit, so a comment on the new head after an approval counts as having seen it.
 */
export function summarizeReviews(
	raw: Array<{ login: string | null; state: string; at: string | null; commit: string | null }>,
	head: string | null,
	author: string | null,
	decision: string | null,
): PrReviewState {
	const by = new Map<string, PrReviewer>()
	const last = new Map<string, string | null>() // each person's latest reviewed commit, whatever the review said
	const sorted = raw.filter((r) => r.login && r.login !== author && VERDICT[r.state]).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))
	for (const r of sorted) {
		last.set(r.login!, r.commit)
		const verdict = VERDICT[r.state]
		const cur = by.get(r.login!)
		if (cur && verdict === 'commented' && cur.verdict !== 'commented') continue
		by.set(r.login!, { login: r.login!, verdict, at: r.at, stale: !!head && !!r.commit && r.commit !== head, behind: false })
	}
	for (const [login, x] of by) {
		const commit = last.get(login)
		x.behind = !!head && !!commit && commit !== head
	}
	return {
		decision:
			decision === 'APPROVED'
				? 'approved'
				: decision === 'CHANGES_REQUESTED'
					? 'changes-requested'
					: decision === 'REVIEW_REQUIRED'
						? 'review-required'
						: null,
		reviewers: [...by.values()].sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || a.login.localeCompare(b.login)),
	}
}

interface GqlSearch {
	viewer: { login: string } | null
	search: { issueCount: number; pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<GqlPr | null> }
}

function fromGql(n: GqlPr, viewer: string | null): PrSummary {
	const reviewers = (n.reviewRequests?.nodes ?? []).flatMap((r) => {
		const x = r.requestedReviewer
		return x ? [x.login ?? (x.slug ? `team:${x.slug}` : '')].filter(Boolean) : []
	})
	return {
		number: n.number,
		title: n.title,
		author: n.author?.login ?? null,
		state: n.state === 'MERGED' ? 'merged' : n.state === 'CLOSED' ? 'closed' : n.isDraft ? 'draft' : 'open',
		headRef: n.headRefName,
		headOwner: n.headRepositoryOwner?.login ?? null,
		baseRef: n.baseRefName,
		crossRepo: n.isCrossRepository,
		updatedAt: n.updatedAt,
		url: n.url,
		reviewRequested: reviewStatus(reviewers, viewer),
		reviewers,
		review: gqlReviewState(n, n.author?.login ?? null),
	}
}

function reviewStatus(reviewers: Array<string>, viewer: string | null): PrSummary['reviewRequested'] {
	if (viewer && reviewers.some((r) => r.toLowerCase() === viewer.toLowerCase())) return 'you'
	return reviewers.length ? 'others' : 'none'
}

interface RestSearch {
	total_count: number
	incomplete_results: boolean
	items: Array<RestIssue>
}

interface RestIssue {
	number: number
	title: string
	html_url: string
	state: 'open' | 'closed'
	draft?: boolean
	updated_at: string
	user: { login: string } | null
	pull_request?: { merged_at: string | null }
}

function fromRestIssue(i: RestIssue): PrSummary {
	return {
		number: i.number,
		title: i.title,
		author: i.user?.login ?? null,
		state: prState(i.state, !!i.draft, i.pull_request?.merged_at ?? null),
		headRef: null,
		headOwner: null,
		baseRef: null,
		crossRepo: null,
		updatedAt: i.updated_at,
		url: i.html_url,
		reviewRequested: null,
		reviewers: [],
		review: null,
	}
}

function prState(state: string, draft: boolean, mergedAt: string | null): PrState {
	if (mergedAt) return 'merged'
	if (state === 'closed') return 'closed'
	return draft ? 'draft' : 'open'
}

interface RestRef {
	ref: string
	sha: string
	user: { login: string } | null
	repo: { full_name: string; private?: boolean } | null
}

interface RestPull {
	number: number
	title: string
	body: string | null
	html_url: string
	state: 'open' | 'closed'
	draft?: boolean
	merged_at: string | null
	merge_commit_sha?: string | null
	closed_at: string | null
	created_at: string
	updated_at: string
	user: { login: string } | null
	author_association?: string | null
	head: RestRef
	base: RestRef
	commits?: number
	changed_files?: number
	additions?: number
	deletions?: number
	requested_reviewers?: Array<{ login: string }>
	requested_teams?: Array<{ slug: string }>
}

export function fromRestPull(p: RestPull, viewer: string | null): PrDetail {
	const baseRepo = p.base.repo?.full_name ?? ''
	const headRepo = p.head.repo?.full_name ?? null
	const reviewers = [...(p.requested_reviewers ?? []).map((r) => r.login), ...(p.requested_teams ?? []).map((t) => `team:${t.slug}`)]
	return {
		number: p.number,
		title: p.title,
		author: p.user?.login ?? null,
		state: prState(p.state, !!p.draft, p.merged_at),
		headRef: p.head.ref,
		headOwner: p.head.user?.login ?? headRepo?.split('/')[0] ?? null,
		baseRef: p.base.ref,
		crossRepo: headRepo === null ? true : headRepo.toLowerCase() !== baseRepo.toLowerCase(),
		updatedAt: p.updated_at,
		url: p.html_url,
		reviewRequested: reviewStatus(reviewers, viewer),
		reviewers,
		review: null,
		repo: baseRepo,
		body: p.body ?? '',
		authorAssociation: p.author_association ?? null,
		repoPrivate: p.base.repo?.private ?? null,
		commits: p.commits ?? null,
		changedFiles: p.changed_files ?? null,
		additions: p.additions ?? null,
		deletions: p.deletions ?? null,
		baseSha: p.base.sha,
		headSha: p.head.sha,
		headRepo,
		createdAt: p.created_at,
		mergedAt: p.merged_at,
		mergeCommit: p.merged_at ? (p.merge_commit_sha ?? null) : null,
		closedAt: p.closed_at,
	}
}

export function errorOf(e: unknown): AppError {
	return e instanceof AppFail ? e.toError() : { code: 'github-failed', message: e instanceof Error ? e.message : String(e) }
}
