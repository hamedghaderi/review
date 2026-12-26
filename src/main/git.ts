import { spawn } from 'node:child_process'
import { devNull } from 'node:os'
import { mkdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import { parseGitHubRemote } from '../shared/prQuery.ts'
import type { AppError, BranchRef, ChangedFile, Comparison, ErrorCode, FileStatus, RemoteInfo, RepoInfo } from '../shared/types.ts'

export class AppFail extends Error {
	code: ErrorCode
	constructor(code: ErrorCode, message: string) {
		super(message)
		this.code = code
	}
	toError(): AppError {
		return { code: this.code, message: this.message }
	}
}

interface GitOutput {
	code: number
	stdout: Buffer
	stderr: string
	truncated: boolean
}

// Read-only, non-interactive invocation. Pathspecs are literal so file names are never treated as globs. Submodules
// are never entered, even with `submodule.recurse` set: their commits may be missing (git grep then fails outright).
const GLOBAL_ARGS = [
	'--no-pager',
	'--literal-pathspecs',
	'-c',
	'core.quotepath=off',
	'-c',
	'core.fsmonitor=false',
	'-c',
	'color.ui=false',
	'-c',
	'submodule.recurse=false',
]

// Homebrew's folders come before the inherited PATH: an app opened from the Dock or Finder gets a minimal PATH that
// finds Apple's /usr/bin/git first, which usually lags behind on security fixes.
const PREFERRED_PATH = ['/opt/homebrew/bin', '/usr/local/bin']
const FALLBACK_PATH = ['/usr/bin', '/bin']

// Git needs the user's environment (HOME, SSH agent, config) but never AI provider credentials.
export const env: NodeJS.ProcessEnv = {
	...Object.fromEntries(
		Object.entries(process.env).filter(([k]) => !/^(OPENAI|ANTHROPIC|GEMINI|GOOGLE_API|GOOGLE_GENAI|OPENROUTER)_/.test(k)),
	),
	PATH: [...PREFERRED_PATH, process.env.PATH, ...FALLBACK_PATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':'),
	GIT_TERMINAL_PROMPT: '0',
	GIT_OPTIONAL_LOCKS: '0',
	GIT_PAGER: 'cat',
	LC_ALL: 'C',
	LANG: 'C',
}

/**
 * The app's own clones (see `cloneGitHub`) authenticate with the app's GitHub token, since a partial clone fetches file
 * contents on any later read. The token reaches Git only through the environment of commands run inside those folders:
 * it is never written to a clone's config, and repositories you cloned yourself never get it.
 */
let managed: { roots: Set<string>; header: () => string | null; base: string } | null = null

/** `base` is where repositories are cloned from: GitHub, except in tests. */
export function setManagedClones(header: () => string | null, base = 'https://github.com'): void {
	managed = { roots: managed?.roots ?? new Set(), header, base }
}

/** The folders the app cloned itself (absolute, real paths). */
export function setAppCloneRoots(roots: Iterable<string>): void {
	if (managed) managed.roots = new Set(roots)
}

/** Whether `path` is one of the app's own clones, or inside one. */
export function isManagedClone(path: string): boolean {
	if (!managed) return false
	for (const root of managed.roots) if (path === root || path.startsWith(root + sep)) return true
	return false
}

/** Whether a clone downloads file contents when they are first read: the app's own, or one you made with `--filter`. */
export async function isPartialClone(root: string): Promise<boolean> {
	return (await git(root, ['config', '--get-regexp', '^remote\\..*\\.(promisor|partialclonefilter)$'])).code === 0
}

function envFor(cwd: string, appClone: boolean): NodeJS.ProcessEnv {
	const header = appClone || isManagedClone(cwd) ? (managed?.header() ?? null) : null
	if (!header) return env
	return { ...env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader', GIT_CONFIG_VALUE_0: header }
}

/**
 * Clones a GitHub repository ("owner/name") into `parent`/name for the app: a partial clone (file contents download
 * when read) of the default branch, with only the top-level files checked out. Reviews fetch their pull request's
 * commits into it like any other clone. A folder there that is already a Git clone is used as it is (`created` false).
 */
export async function cloneGitHub(repo: string, parent: string, signal?: AbortSignal): Promise<{ root: string; created: boolean }> {
	const m = managed
	if (!m) throw new AppFail('git-failed', 'The app cannot clone repositories here.')
	const [owner, name] = repo.split('/')
	if (!owner || !name || name === '.' || name === '..') throw new AppFail('invalid-input', 'Invalid GitHub repository.')
	const dest = join(parent, name)
	const exists = (p: string) =>
		stat(p).then(
			() => true,
			() => false,
		)
	if (await exists(join(dest, '.git'))) return { root: dest, created: false }
	if (await exists(dest)) throw new AppFail('invalid-input', `${dest} already exists and is not a Git clone. Choose another folder.`)
	await mkdir(parent, { recursive: true })
	// Cloned beside its final place and moved there when complete, so an interrupted clone is never mistaken for one.
	const partial = `${dest}.partial-${process.pid}-${Date.now()}`
	const r = await git(
		parent,
		[
			'-c',
			'gc.auto=0',
			'clone',
			'--quiet',
			'--filter=blob:none',
			'--single-branch',
			'--no-tags',
			'--sparse',
			'--end-of-options',
			`${m.base}/${repo}.git`,
			partial,
		],
		1024 * 1024,
		{ signal, timeoutMs: 60 * 60_000, appClone: true },
	)
	if (r.code !== 0) {
		await rm(partial, { recursive: true, force: true })
		throw fetchError(`${m.base}/${repo}.git`, r.stderr, true)
	}
	await rename(partial, dest)
	return { root: await realpath(dest), created: true }
}

/**
 * How long Git's pipes may stay open after Git itself has exited before its output is taken as it is. A program Git
 * started can outlive it and keep them open: ssh for a fetch, when Git is stopped for taking too long. Waiting for
 * them to close would then wait for ssh, which may never finish.
 */
export const PIPE_GRACE_MS = 2000

export function git(
	cwd: string,
	args: Array<string>,
	maxBytes = 256 * 1024 * 1024,
	options: { signal?: AbortSignal; timeoutMs?: number; appClone?: boolean; env?: Record<string, string>; input?: Buffer } = {},
): Promise<GitOutput> {
	return new Promise((resolve, reject) => {
		const child = spawn('git', [...GLOBAL_ARGS, ...args], {
			cwd,
			env: options.env ? { ...envFor(cwd, !!options.appClone), ...options.env } : envFor(cwd, !!options.appClone),
			shell: false,
			windowsHide: true,
			signal: options.signal,
		})
		const out: Array<Buffer> = []
		const err: Array<Buffer> = []
		let size = 0
		let truncated = false
		let timedOut = false
		let settled = false
		let grace: NodeJS.Timeout | undefined
		const timer =
			options.timeoutMs === undefined
				? undefined
				: setTimeout(() => {
						timedOut = true
						child.kill()
					}, options.timeoutMs)
		const settle = (fn: () => void): void => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			clearTimeout(grace)
			fn()
		}
		const result = (code: number | null): GitOutput => {
			let stderr = Buffer.concat(err).toString('utf8')
			if (timedOut)
				stderr = [stderr.trimEnd(), `Git did not finish within ${Math.round(options.timeoutMs! / 1000)} seconds and was stopped.`]
					.filter(Boolean)
					.join('\n')
			return { code: code ?? -1, stdout: Buffer.concat(out), stderr, truncated }
		}
		child.stdout.on('data', (chunk: Buffer) => {
			if (truncated) return
			size += chunk.length
			if (size > maxBytes) {
				truncated = true
				child.kill()
				return
			}
			out.push(chunk)
		})
		child.stderr.on('data', (chunk: Buffer) => err.push(chunk))
		if (options.input) {
			// Git may exit before reading all of it (an error); the broken pipe then shows as its exit code, not a throw.
			child.stdin.on('error', () => undefined)
			child.stdin.end(options.input)
		}
		child.on('error', (e: NodeJS.ErrnoException) =>
			settle(() => {
				if (e.name === 'AbortError') reject(new AppFail('cancelled', 'Cancelled.'))
				else if (e.code === 'ENOENT')
					reject(new AppFail('git-missing', 'Git was not found. Install Git and make sure it is available on your PATH.'))
				else reject(new AppFail('git-failed', `Could not run Git: ${e.message}`))
			}),
		)
		child.on('exit', (code) => {
			grace = setTimeout(() => {
				child.stdout.destroy()
				child.stderr.destroy()
				settle(() => resolve(result(code)))
			}, PIPE_GRACE_MS)
		})
		child.on('close', (code) => settle(() => resolve(result(code))))
	})
}

async function gitText(cwd: string, args: Array<string>): Promise<string> {
	const r = await git(cwd, args)
	if (r.code !== 0) throw new AppFail('git-failed', `git ${args[0]} failed: ${r.stderr.trim() || `exit ${r.code}`}`)
	return r.stdout.toString('utf8')
}

const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/

export function isSha(s: unknown): s is string {
	return typeof s === 'string' && SHA_RE.test(s)
}

/** Commit messages from `base` (left out) to `head`, oldest first, without merges; the newest `max` when there are more. */
export async function commitMessages(
	cwd: string,
	base: string,
	head: string,
	max = 100,
): Promise<Array<{ sha: string; subject: string; body: string }>> {
	if (!isSha(base) || !isSha(head)) return []
	const r = await git(
		cwd,
		['log', '--no-merges', '--reverse', `--max-count=${max}`, '--format=%H%x1f%s%x1f%b%x1e', `${base}..${head}`],
		1024 * 1024,
	)
	if (r.code !== 0) return []
	return r.stdout
		.toString('utf8')
		.split('\x1e')
		.map((x) => x.replace(/^\n/, '').split('\x1f'))
		.filter((x) => x.length === 3 && isSha(x[0]))
		.map(([sha, subject, body]) => ({ sha, subject, body: body.trim() }))
}

/**
 * The commits from `base` (left out) to `head` to step through one at a time: oldest first, without merges, the first
 * `max` when there are more. `total` counts them all.
 */
export async function listCommits(
	cwd: string,
	base: string,
	head: string,
	max: number,
): Promise<{ commits: Array<{ sha: string; parent: string; subject: string; author: string; at: string }>; total: number }> {
	if (!isSha(base) || !isSha(head)) return { commits: [], total: 0 }
	const r = await git(
		cwd,
		['log', '--no-merges', '--reverse', '--format=%H%x1f%P%x1f%an%x1f%aI%x1f%s%x1e', `${base}..${head}`],
		32 * 1024 * 1024,
	)
	if (r.code !== 0) throw new AppFail('git-failed', `Could not list the commits: ${r.stderr.trim() || `exit ${r.code}`}`)
	const all = r.stdout
		.toString('utf8')
		.split('\x1e')
		.map((x) => x.replace(/^\n/, '').split('\x1f'))
		.filter((x) => x.length === 5 && isSha(x[0]))
		.map(([sha, parents, author, at, subject]) => ({ sha, parent: parents.split(' ')[0] ?? '', subject, author, at }))
		.filter((c) => isSha(c.parent)) // a root commit has nothing to compare with
	return { commits: all.slice(0, max), total: all.length }
}

/** Every commit from `base` (left out) to `head`, without merges: its author and full message, for agent trailers. */
export async function commitAuthorship(
	cwd: string,
	base: string,
	head: string,
): Promise<Array<{ sha: string; name: string; email: string; message: string }>> {
	if (!isSha(base) || !isSha(head)) return []
	const r = await git(cwd, ['log', '--no-merges', '--format=%H%x1f%an%x1f%ae%x1f%B%x1e', `${base}..${head}`], 64 * 1024 * 1024)
	if (r.code !== 0) throw new AppFail('git-failed', `Could not read the commits: ${r.stderr.trim() || `exit ${r.code}`}`)
	return r.stdout
		.toString('utf8')
		.split('\x1e')
		.map((x) => x.replace(/^\n/, '').split('\x1f'))
		.filter((x) => x.length === 4 && isSha(x[0]))
		.map(([sha, name, email, message]) => ({ sha, name, email, message }))
}

/** The commits from `base` (left out) to `tip`, without merges; null when `tip` can't be read here. */
export async function commitsUpTo(cwd: string, base: string, tip: string): Promise<Set<string> | null> {
	if (!isSha(base) || !isSha(tip)) return null
	const r = await git(cwd, ['rev-list', '--no-merges', `${base}..${tip}`], 32 * 1024 * 1024)
	if (r.code !== 0) return null
	return new Set(r.stdout.toString('utf8').split('\n').filter(isSha))
}

/**
 * How many of a pull request's own commits (`pr.base`..`pr.head`, without merges) are another one's (`original`): the
 * same commit, or one with the same patch (git's patch id, so a rebase or cherry-pick still counts). Null when either
 * history can't be read here.
 */
export async function sharedCommits(
	cwd: string,
	original: { base: string; head: string },
	pr: { base: string; head: string },
): Promise<number | null> {
	const [theirs, ours] = await Promise.all([commitsUpTo(cwd, original.base, original.head), commitsUpTo(cwd, pr.base, pr.head)])
	if (!theirs || !ours) return null
	const same = [...ours].filter((c) => theirs.has(c)).length
	// "=" marks a commit on the pull request's side whose patch the original's side also has. Commits both sides share
	// are left out of a symmetric difference, so they are counted above instead.
	const r = await git(cwd, ['rev-list', '--cherry-mark', '--right-only', '--no-merges', `${original.head}...${pr.head}`], 32 * 1024 * 1024)
	if (r.code !== 0) return null
	const patched = r.stdout
		.toString('utf8')
		.split('\n')
		.filter((l) => l.startsWith('=') && ours.has(l.slice(1))).length
	return same + patched
}

/**
 * What a pull request changed, per file: its patch from where it branched off `base` to `head`, with two lines of
 * context, and its added and removed line counts. Deleted files are listed by their old path. Null when the history
 * isn't in this clone. Files past `maxBytes` of patch are left out.
 */
export async function changesOf(
	cwd: string,
	base: string,
	head: string,
	maxBytes = 2 * 1024 * 1024,
): Promise<Array<{ path: string; added: number; removed: number; patch: string }> | null> {
	if (!isSha(base) || !isSha(head)) return null
	const mb = await git(cwd, ['merge-base', base, head])
	const from = mb.stdout.toString('utf8').trim()
	if (mb.code !== 0 || !isSha(from)) return null
	const r = await git(cwd, ['diff-tree', ...DIFF_FLAGS, '-p', '-U2', '--src-prefix=a/', '--dst-prefix=b/', from, head], maxBytes)
	if (!r.truncated && r.code !== 0) return null
	const files = r.stdout
		.toString('utf8')
		.split(/^(?=diff --git )/m)
		.filter((x) => x.startsWith('diff --git '))
	if (r.truncated) files.pop() // cut off part-way
	return files.map((patch) => {
		const lines = patch.split('\n')
		const plus = /^\+\+\+ b\/(.*)$/m.exec(patch)?.[1]
		const minus = /^--- a\/(.*)$/m.exec(patch)?.[1]
		const path = plus ?? minus ?? /^diff --git a\/(.*?) b\//.exec(patch)?.[1] ?? ''
		const body = lines.filter((l) => !l.startsWith('+++ ') && !l.startsWith('--- '))
		return {
			path,
			added: body.filter((l) => l.startsWith('+')).length,
			removed: body.filter((l) => l.startsWith('-')).length,
			patch,
		}
	})
}

/** A commit's message without its subject line, trimmed. */
export async function commitBody(cwd: string, sha: string): Promise<string> {
	if (!isSha(sha)) return ''
	const r = await git(cwd, ['log', '-1', '--format=%b', sha], 1024 * 1024)
	return r.code === 0 ? r.stdout.toString('utf8').trim() : ''
}

export async function resolveCommit(cwd: string, rev: string): Promise<string | null> {
	const r = await git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`])
	const sha = r.stdout.toString('utf8').trim()
	return r.code === 0 && isSha(sha) ? sha : null
}

export async function findRoot(dir: string): Promise<string> {
	const r = await git(dir, ['rev-parse', '--show-toplevel'])
	if (r.code !== 0) {
		const msg = r.stderr
		if (/dubious ownership/i.test(msg)) {
			throw new AppFail(
				'dubious-ownership',
				`Git refuses to read this repository because it is owned by another user. If you trust it, run: git config --global --add safe.directory "${dir}"`,
			)
		}
		if (/must be run in a work tree/i.test(msg)) {
			throw new AppFail('bare-repo', 'This is a bare repository or a .git directory. Open the repository’s working tree instead.')
		}
		throw new AppFail('not-a-repo', 'The selected folder is not inside a Git repository.')
	}
	return realpath(r.stdout.toString('utf8').trim())
}

const REF_FORMAT = [
	'%(refname)',
	'%(symref)',
	'%(objectname)',
	'%(committerdate:iso-strict)',
	'%(upstream)',
	'%(upstream:track,nobracket)',
	'%(HEAD)',
	'%(contents:subject)',
].join('%00')

export async function readRepo(root: string): Promise<RepoInfo> {
	const [headSha, branchOut, refsOut, remotesOut, shallowOut, statusOut] = await Promise.all([
		resolveCommit(root, 'HEAD'),
		git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
		gitText(root, ['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes']),
		git(root, ['config', '--null', '--get-regexp', '^remote\\..*\\.url$']),
		git(root, ['rev-parse', '--is-shallow-repository']),
		git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']),
	])
	const branch = branchOut.code === 0 ? branchOut.stdout.toString('utf8').trim() : null
	const remotes = parseRemotes(remotesOut.code === 0 ? remotesOut.stdout.toString('utf8') : '')
	const { branches, remoteHeads } = parseRefs(refsOut, remotes)
	const baseCandidates = rankBases(branches, remoteHeads)
	return {
		id: root,
		root,
		name: basename(root),
		branch,
		headSha,
		branches,
		remotes,
		defaultBase: baseCandidates.find((c) => c !== (branch ? `refs/heads/${branch}` : null)) ?? baseCandidates[0] ?? null,
		baseCandidates,
		shallow: shallowOut.stdout.toString('utf8').trim() === 'true',
		uncommitted: statusOut.code === 0 ? countStatusEntries(statusOut.stdout.toString('utf8')) : 0,
	}
}

/** `git config --null --get-regexp` output: "remote.<name>.url\n<value>\0". Remote names may contain dots and slashes. */
export function parseRemotes(z: string): Array<RemoteInfo> {
	const out: Array<RemoteInfo> = []
	for (const entry of z.split('\0')) {
		const nl = entry.indexOf('\n')
		if (nl < 0) continue
		const key = entry.slice(0, nl)
		const name = key.slice('remote.'.length, -'.url'.length)
		if (!name || out.some((r) => r.name === name)) continue
		out.push({ name, github: parseGitHubRemote(entry.slice(nl + 1)) })
	}
	return out
}

export function parseRefs(text: string, remotes: Array<RemoteInfo>): { branches: Array<BranchRef>; remoteHeads: Map<string, string> } {
	// Longest remote name first, so "team/a" wins over "team" for refs/remotes/team/a/x.
	const names = remotes.map((r) => r.name).sort((a, b) => b.length - a.length)
	const branches: Array<BranchRef> = []
	const remoteHeads = new Map<string, string>()
	for (const line of text.split('\n')) {
		const [ref, symref, sha, date, upstream, track, head, subject] = line.split('\0')
		if (!ref || !isSha(sha)) continue
		const isRemote = ref.startsWith('refs/remotes/')
		const rest = ref.slice(isRemote ? 'refs/remotes/'.length : 'refs/heads/'.length)
		const remote = isRemote ? (names.find((n) => rest.startsWith(`${n}/`)) ?? rest.split('/')[0]) : null
		const short = remote ? rest.slice(remote.length + 1) : rest
		if (symref) {
			// refs/remotes/<remote>/HEAD is an alias for the remote's default branch, not a branch of its own.
			if (remote && short === 'HEAD') remoteHeads.set(remote, symref)
			continue
		}
		if (!short) continue
		const m = /(?:ahead (\d+))?(?:, )?(?:behind (\d+))?/.exec(track ?? '')
		const gone = track === 'gone'
		branches.push({
			ref,
			name: remote ? `${remote}/${short}` : short,
			kind: remote ? 'remote' : 'local',
			remote,
			short,
			sha,
			date: date ?? '',
			subject: subject ?? '',
			upstream: upstream || null,
			ahead: upstream && !gone ? Number(m?.[1] ?? 0) : null,
			behind: upstream && !gone ? Number(m?.[2] ?? 0) : null,
			upstreamGone: gone,
			current: head === '*',
		})
	}
	return { branches, remoteHeads }
}

const CONVENTIONAL = ['main', 'master', 'develop', 'trunk']

/**
 * Likely base branches, best first: each remote's default branch (from its HEAD alias; upstream before origin
 * because forks usually track upstream), the local branches of the same name, then conventional names.
 */
export function rankBases(branches: Array<BranchRef>, remoteHeads: Map<string, string>): Array<string> {
	const known = new Set(branches.map((b) => b.ref))
	const order = [...remoteHeads.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
	const out: Array<string> = []
	const add = (ref: string): void => {
		if (known.has(ref) && !out.includes(ref)) out.push(ref)
	}
	for (const r of order) add(remoteHeads.get(r)!)
	for (const r of order) add(`refs/heads/${remoteHeads.get(r)!.slice(`refs/remotes/${r}/`.length)}`)
	for (const n of CONVENTIONAL) add(`refs/heads/${n}`)
	for (const r of ['upstream', 'origin']) for (const n of CONVENTIONAL) add(`refs/remotes/${r}/${n}`)
	return out
}

function rank(remote: string): number {
	return remote === 'upstream' ? 0 : remote === 'origin' ? 1 : 2
}

export function countStatusEntries(z: string): number {
	const parts = z.split('\0')
	let n = 0
	for (let i = 0; i < parts.length; i++) {
		const p = parts[i]
		if (p.length < 3) continue
		n++
		if (p[0] === 'R' || p[0] === 'C') i++ // rename/copy entries carry the original path as a separate field
	}
	return n
}

export interface ComparisonData {
	root: string
	comparison: Comparison
	blobs: Map<string, { oldBlob: string | null; newBlob: string | null }>
}

function branchName(repo: RepoInfo, ref: string): string {
	if (ref === 'HEAD') return repo.branch ?? 'HEAD'
	return repo.branches.find((b) => b.ref === ref)?.name ?? shortRef(ref)
}

/** Resolves a branch target to SHAs without touching the working tree: merge-base(base, head)..head. */
export async function resolveBranchTarget(
	repo: RepoInfo,
	headRef: string,
	baseRef: string,
): Promise<{ headSha: string; baseTipSha: string; baseSha: string }> {
	for (const [ref, what] of [
		[headRef, 'Branch'],
		[baseRef, 'Base branch'],
	] as const) {
		if (ref === 'HEAD' && what === 'Branch') continue
		if (!repo.branches.some((b) => b.ref === ref))
			throw new AppFail('not-found', `${what} ${shortRef(ref)} no longer exists. Refresh the branch list and choose again.`)
	}
	const [headSha, baseTipSha] = await Promise.all([resolveCommit(repo.root, headRef), resolveCommit(repo.root, baseRef)])
	if (!headSha)
		throw new AppFail(
			headRef === 'HEAD' ? 'no-commits' : 'not-found',
			headRef === 'HEAD' ? 'This repository has no commits yet.' : `${shortRef(headRef)} could not be resolved.`,
		)
	if (!baseTipSha) throw new AppFail('not-found', `Base branch ${shortRef(baseRef)} could not be resolved.`)
	const baseSha = await mergeBase(repo.root, baseTipSha, headSha, branchName(repo, headRef), branchName(repo, baseRef))
	return { headSha, baseTipSha, baseSha }
}

/** Compares a branch (or HEAD) with a base branch. */
export async function compareBranches(repo: RepoInfo, headRef: string, baseRef: string): Promise<ComparisonData> {
	const s = await resolveBranchTarget(repo, headRef, baseRef)
	return buildComparison(repo.root, {
		repoId: repo.id,
		baseRef,
		headRef: branchName(repo, headRef),
		...s,
		target: { kind: 'branch', headRef, baseRef },
		pr: null,
	})
}

/**
 * Compares two commits, given as anything git resolves to one (a SHA, `HEAD~3`, `main`): `from..to`, or with
 * `mergeBase` the merge base of the two to `to`, like `from...to`. The target stores the resolved SHAs, so the review
 * stays pinned to what you opened.
 */
export async function compareCommits(repo: RepoInfo, from: string, to: string, mergeBase_: boolean): Promise<ComparisonData> {
	const [headSha, fromSha] = await Promise.all([resolveCommit(repo.root, to), resolveCommit(repo.root, from)])
	if (!headSha) throw new AppFail('not-found', `${to} is not a commit in this repository.`)
	if (!fromSha)
		throw new AppFail(
			'not-found',
			/\^1?$|~1?$/.test(from)
				? `${from.replace(/(\^1?|~1?)$/, '')} has no parent commit to compare with.`
				: `${from} is not a commit in this repository.`,
		)
	const baseSha = mergeBase_ ? await mergeBase(repo.root, fromSha, headSha, to, from) : fromSha
	return buildComparison(repo.root, {
		repoId: repo.id,
		baseRef: fromSha,
		headRef: null,
		headSha,
		baseTipSha: fromSha,
		baseSha,
		target: { kind: 'commits', from: fromSha, to: headSha, mergeBase: mergeBase_ },
		pr: null,
	})
}

/** A commit is reachable when it and its tree can be read; `merge-base` distinguishes shallow from unrelated history. */
export async function mergeBase(root: string, a: string, b: string, headLabel: string, baseLabel: string): Promise<string> {
	const mb = await git(root, ['merge-base', a, b])
	const sha = mb.stdout.toString('utf8').trim()
	if (mb.code === 0 && isSha(sha)) return sha
	if (mb.code === 1) {
		const shallow = (await git(root, ['rev-parse', '--is-shallow-repository'])).stdout.toString('utf8').trim() === 'true'
		if (shallow)
			throw new AppFail(
				'shallow-history',
				`No merge base between ${headLabel} and ${baseLabel} was found, but this is a shallow clone, so their common history may simply not be downloaded. Run "git fetch --unshallow" (or fetch with more depth) and try again.`,
			)
		throw new AppFail(
			'unrelated-histories',
			`${headLabel} and ${baseLabel} have no common history, so there is no merge base to compare against.`,
		)
	}
	throw new AppFail('git-failed', `git merge-base failed: ${mb.stderr.trim()}`)
}

/** How many commits `from..to` has, merges left out. */
export async function countCommits(root: string, from: string, to: string): Promise<number> {
	if (!isSha(from) || !isSha(to)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['rev-list', '--count', '--no-merges', `${from}..${to}`])
	if (r.code !== 0) throw new AppFail('git-failed', `git rev-list failed: ${r.stderr.trim()}`)
	return Number(r.stdout.toString('utf8').trim())
}

/** `from..to`'s commits, newest first, merges left out, with their subjects; the first `max`. */
export async function commitSubjects(
	root: string,
	from: string,
	to: string,
	max: number,
): Promise<Array<{ sha: string; subject: string }>> {
	if (!isSha(from) || !isSha(to)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['log', '--no-merges', `--max-count=${max}`, '--format=%H%x1f%s', `${from}..${to}`], 64 * 1024 * 1024)
	if (r.code !== 0) throw new AppFail('git-failed', `git log failed: ${r.stderr.trim()}`)
	return r.stdout
		.toString('utf8')
		.split('\n')
		.map((l) => l.split('\x1f'))
		.filter((x) => x.length === 2 && isSha(x[0]))
		.map(([sha, subject]) => ({ sha, subject }))
}

/**
 * The commits on each side of `left...right` (merges left out) whose patch the other side also has, by git's patch id,
 * so a cherry-pick or rebase still counts. Commits both sides share aren't in either set.
 */
export async function equivalentCommits(root: string, left: string, right: string): Promise<{ left: Set<string>; right: Set<string> }> {
	if (!isSha(left) || !isSha(right)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const side = async (flag: string): Promise<Set<string>> => {
		const r = await git(root, ['rev-list', '--cherry-mark', flag, '--no-merges', `${left}...${right}`], 32 * 1024 * 1024, {
			timeoutMs: 120_000,
		})
		if (r.code !== 0) throw new AppFail('git-failed', `git rev-list failed: ${r.stderr.trim()}`)
		return new Set(
			r.stdout
				.toString('utf8')
				.split('\n')
				.filter((l) => l.startsWith('=') && isSha(l.slice(1)))
				.map((l) => l.slice(1)),
		)
	}
	const [l, r] = await Promise.all([side('--left-only'), side('--right-only')])
	return { left: l, right: r }
}

/** Each commit's patch id (`git patch-id --stable`: line numbers and whitespace don't count). An empty commit has none. */
export async function patchIds(root: string, shas: ReadonlyArray<string>): Promise<Map<string, string>> {
	const out = new Map<string, string>()
	const list = [...new Set(shas)]
	if (!list.length) return out
	if (!list.every(isSha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const log = await git(root, ['log', '--no-walk=unsorted', '-p', '--no-color', '--format=commit %H', ...list], 256 * 1024 * 1024)
	if (log.code !== 0) throw new AppFail('git-failed', `git log failed: ${log.stderr.trim()}`)
	if (log.truncated) throw new AppFail('git-failed', 'The commits are too large to compare.')
	const r = await git(root, ['patch-id', '--stable'], 1024 * 1024, { input: log.stdout })
	if (r.code !== 0) throw new AppFail('git-failed', `git patch-id failed: ${r.stderr.trim()}`)
	for (const line of r.stdout.toString('utf8').split('\n')) {
		const [id, sha] = line.split(' ')
		if (isSha(sha) && id) out.set(sha, id)
	}
	return out
}

/**
 * `git range-diff` of `old` and `new` (each `base..head`), commits by full id, without colour. Null when the output is
 * larger than `maxBytes`.
 */
export async function rangeDiff(
	root: string,
	old: [string, string],
	now: [string, string],
	maxBytes: number,
	creationFactor?: number,
): Promise<string | null> {
	if (![...old, ...now].every(isSha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const factor = creationFactor === undefined ? [] : [`--creation-factor=${Math.round(creationFactor)}`]
	const r = await git(
		root,
		['range-diff', '--no-color', '--abbrev=40', ...factor, `${old[0]}..${old[1]}`, `${now[0]}..${now[1]}`],
		maxBytes,
		{
			timeoutMs: 120_000,
		},
	)
	if (r.truncated) return null
	if (r.code !== 0) throw new AppFail('git-failed', `git range-diff failed: ${r.stderr.trim()}`)
	return r.stdout.toString('utf8')
}

/**
 * A commit with `head`'s files on top of `parent`: a branch's whole change as one commit, to line up with another when
 * one side was squashed. Only the object is written, nothing points at it, and with a fixed author and date the same
 * inputs give the same commit, so looking again writes nothing new.
 */
export async function wholeChangeCommit(root: string, head: string, parent: string): Promise<string> {
	if (!isSha(head) || !isSha(parent)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const when = '1970-01-01T00:00:00Z'
	const r = await git(root, ['commit-tree', '--no-gpg-sign', `${head}^{tree}`, '-p', parent, '-m', 'The whole change'], 1024, {
		env: {
			GIT_AUTHOR_NAME: 'Review',
			GIT_AUTHOR_EMAIL: 'review@localhost',
			GIT_AUTHOR_DATE: when,
			GIT_COMMITTER_NAME: 'Review',
			GIT_COMMITTER_EMAIL: 'review@localhost',
			GIT_COMMITTER_DATE: when,
		},
	})
	const sha = r.stdout.toString('utf8').trim()
	if (r.code !== 0 || !isSha(sha)) throw new AppFail('git-failed', `git commit-tree failed: ${r.stderr.trim()}`)
	return sha
}

/**
 * A commit made only as an object, for a view of commits that never existed (a commit with its fixups folded in): nothing
 * points at it, and with the committer and date fixed the same inputs give the same commit, so looking again writes
 * nothing new.
 */
export async function standInCommit(
	root: string,
	o: { tree: string; parent: string; message: string; author: { name: string; email: string; date: string } },
): Promise<string> {
	if (!isSha(o.tree) || !isSha(o.parent)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['commit-tree', '--no-gpg-sign', o.tree, '-p', o.parent, '-F', '-'], 1024, {
		input: Buffer.from(o.message.endsWith('\n') ? o.message : `${o.message}\n`, 'utf8'),
		env: {
			GIT_AUTHOR_NAME: o.author.name,
			GIT_AUTHOR_EMAIL: o.author.email,
			GIT_AUTHOR_DATE: o.author.date,
			GIT_COMMITTER_NAME: 'Review',
			GIT_COMMITTER_EMAIL: 'review@localhost',
			GIT_COMMITTER_DATE: '1970-01-01T00:00:00Z',
		},
	})
	const sha = r.stdout.toString('utf8').trim()
	if (r.code !== 0 || !isSha(sha)) throw new AppFail('git-failed', `git commit-tree failed: ${r.stderr.trim()}`)
	return sha
}

/** Each commit's author and whole message. */
export async function commitDetails(
	root: string,
	shas: ReadonlyArray<string>,
): Promise<Map<string, { name: string; email: string; date: string; message: string }>> {
	const out = new Map<string, { name: string; email: string; date: string; message: string }>()
	if (!shas.length) return out
	if (!shas.every(isSha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['log', '--no-walk=unsorted', '--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%B%x1e', ...new Set(shas)], 64 * 1024 * 1024)
	if (r.code !== 0) throw new AppFail('git-failed', `git log failed: ${r.stderr.trim()}`)
	for (const rec of r.stdout.toString('utf8').split('\x1e')) {
		const [sha, name, email, date, message] = rec.replace(/^\n/, '').split('\x1f')
		if (isSha(sha)) out.set(sha, { name, email, date, message: message ?? '' })
	}
	return out
}

/**
 * The change `base..from` replayed onto `onto`, as a tree: a three-way merge done by `git merge-tree` in the object
 * store only (nothing checked out). `conflicted` lists the paths where it didn't apply cleanly; their content in the
 * tree carries conflict markers.
 */
export async function replayChange(
	root: string,
	o: { from: string; onto: string; base: string },
): Promise<{ tree: string; conflicted: Array<string> }> {
	if (!isSha(o.from) || !isSha(o.onto) || !isSha(o.base)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(
		root,
		['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', `--merge-base=${o.base}`, o.onto, o.from],
		16 * 1024 * 1024,
		{ timeoutMs: 120_000 },
	)
	const [tree, ...paths] = r.stdout.toString('utf8').split('\0')
	if ((r.code !== 0 && r.code !== 1) || !isSha(tree)) throw new AppFail('git-failed', `git merge-tree failed: ${r.stderr.trim()}`)
	return { tree, conflicted: [...new Set(paths.filter(Boolean))] }
}

/** Whether commit `a` is `b` or one of its ancestors. */
export async function isAncestor(root: string, a: string, b: string): Promise<boolean> {
	if (!isSha(a) || !isSha(b)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['merge-base', '--is-ancestor', a, b])
	if (r.code === 0) return true
	if (r.code === 1) return false
	throw new AppFail('git-failed', `git merge-base --is-ancestor failed: ${r.stderr.trim()}`)
}

/** Rebuilds a stored comparison from its pinned SHAs. */
export async function compareSnapshot(root: string, s: Omit<Comparison, 'id' | 'files'>): Promise<ComparisonData> {
	const [b, h] = await Promise.all([resolveCommit(root, s.baseSha), resolveCommit(root, s.headSha)])
	if (b !== s.baseSha || h !== s.headSha) {
		throw new AppFail(
			'missing-commits',
			'The commits this review was pinned to are no longer in the repository (for example after a rebase and garbage collection).',
		)
	}
	return buildComparison(root, s)
}

export function shortRef(ref: string): string {
	return ref.replace(/^refs\/(heads|remotes)\//, '')
}

export const KEEP_PREFIX = 'refs/review/keep/'

/**
 * Makes sure `shas` exist locally and pins each under refs/review/keep/<sha> so garbage collection keeps them.
 * Objects already present are pinned without network access. Missing ones are fetched by exact SHA, which never
 * touches branches, remote-tracking refs, FETCH_HEAD, the index or the working tree. Returns the SHAs fetched.
 */
export async function ensureCommits(
	root: string,
	remote: string,
	shas: Array<string>,
	signal?: AbortSignal,
): Promise<{ fetched: Array<string> }> {
	if (shas.some((s) => !isSha(s))) throw new AppFail('invalid-input', 'Invalid commit id.')
	if (remote.startsWith('-')) throw new AppFail('invalid-input', 'Invalid remote.')
	const present = await Promise.all(shas.map((s) => resolveCommit(root, s)))
	const missing = shas.filter((s, i) => present[i] !== s)
	if (missing.length) {
		const r = await git(
			root,
			[
				'-c',
				'gc.auto=0',
				'-c',
				'maintenance.auto=false',
				'-c',
				'fetch.writeCommitGraph=false',
				'fetch',
				'--quiet',
				'--no-tags',
				'--no-prune',
				'--no-write-fetch-head',
				'--no-recurse-submodules',
				'--refmap=', // ignore remote.<name>.fetch, so no remote-tracking ref is updated opportunistically
				'--end-of-options',
				remote,
				...missing.map((s) => `+${s}:${KEEP_PREFIX}${s}`),
			],
			1024 * 1024,
			{ signal, timeoutMs: 180_000 },
		)
		if (r.code !== 0) throw fetchError(remote, r.stderr, isManagedClone(root))
	}
	for (const s of shas) {
		if (missing.includes(s)) continue
		const u = await git(root, ['update-ref', '--no-deref', `${KEEP_PREFIX}${s}`, s])
		if (u.code !== 0) throw new AppFail('git-failed', `Could not pin commit ${s.slice(0, 7)}: ${u.stderr.trim()}`)
	}
	for (const s of shas) {
		if ((await resolveCommit(root, `${KEEP_PREFIX}${s}`)) !== s)
			throw new AppFail('fetch-failed', `Fetched objects do not match the requested commit ${s.slice(0, 7)}.`)
	}
	return { fetched: missing }
}

export class ObjectUnavailable extends AppFail {}

function fetchError(remote: string, stderr: string, appClone = false): AppFail {
	const msg = stderr.trim().split('\n').slice(-3).join(' ')
	if (/not our ref|couldn't find remote ref|no such remote ref|unadvertised object|did not send all necessary objects/i.test(stderr))
		return new ObjectUnavailable('pr-unavailable', `The remote no longer has a commit this review needs (${msg}).`)
	if (/could not resolve host|network is unreachable|connection timed out|operation timed out|connection refused/i.test(stderr))
		return new AppFail('offline', `Git could not reach ${remote}: ${msg}`)
	if (appClone && /authentication failed|could not read username|repository not found|access denied|403/i.test(stderr))
		return new AppFail(
			'fetch-failed',
			`GitHub refused the app's own clone of ${remote} (${msg}). It uses the app's GitHub token, which needs read access to the repository's contents.`,
		)
	if (/authentication failed|permission denied|could not read username|repository not found|access denied|403/i.test(stderr))
		return new AppFail(
			'fetch-failed',
			`Git could not fetch from ${remote} with your Git credentials: ${msg}. Fetching uses Git's own authentication (SSH keys or a credential helper), not the GitHub API token.`,
		)
	return new AppFail('fetch-failed', `git fetch from ${remote} failed: ${msg}`)
}

/** Counts commits only on `head` and only on `base`. */
export async function aheadBehind(root: string, base: string, head: string): Promise<{ ahead: number; behind: number } | null> {
	const r = await git(root, ['rev-list', '--left-right', '--count', `${base}...${head}`], 4096, { timeoutMs: 15_000 })
	const m = /^(\d+)\s+(\d+)/.exec(r.stdout.toString('utf8'))
	return r.code === 0 && m ? { behind: Number(m[1]), ahead: Number(m[2]) } : null
}

/**
 * What landed on a branch between two of its commits (`from` an ancestor of `to`), as the branch saw it: first parent
 * only, so a merged pull request is one entry (its merge or squash commit). `behind`: all of them; `commits`: the newest
 * `limit` that touch any of `paths`, with the files they touch, and `touching` how many do. No rename detection, which
 * would download file contents in a partial clone. Null when the history between isn't in this clone.
 */
export async function commitsSince(
	root: string,
	from: string,
	to: string,
	paths: Array<string>,
	limit: number,
	signal?: AbortSignal,
): Promise<{ behind: number; touching: number; commits: Array<BaseCommit> } | null> {
	if (!isSha(from) || !isSha(to)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const range = `${from}..${to}`
	const count = async (args: Array<string>): Promise<number | null> => {
		const r = await git(root, ['rev-list', '--first-parent', '--count', range, ...args], 4096, { signal, timeoutMs: 30_000 })
		return r.code === 0 ? Number(r.stdout.toString('utf8').trim()) : null
	}
	const behind = await count([])
	if (behind === null) return null
	if (!behind || !paths.length) return { behind, touching: 0, commits: [] }
	const touching = (await count(['--', ...paths])) ?? 0
	const r = await git(
		root,
		[
			'log',
			'--first-parent',
			'--diff-merges=first-parent',
			'--no-renames',
			'--name-only',
			`--max-count=${limit}`,
			'--format=%x1e%H%x1f%s%x1f%an%x1f%cI',
			range,
			'--',
			...paths,
		],
		8 * 1024 * 1024,
		{ signal, timeoutMs: 30_000 },
	)
	if (r.code !== 0) return null
	const commits = r.stdout
		.toString('utf8')
		.split('\x1e')
		.filter((x) => x.trim())
		.map((rec) => {
			const [head, ...rest] = rec.split('\n')
			const [sha, subject, author, at] = head.split('\x1f')
			return { sha, subject, author, at, files: rest.map((l) => l.trim()).filter(Boolean) }
		})
	return { behind, touching, commits }
}

export interface BaseCommit {
	sha: string
	subject: string
	author: string
	at: string
	files: Array<string> // which of the paths it touches
}

const DIFF_FLAGS = ['-r', '-M', '--no-ext-diff', '--no-textconv', '--no-relative', '--no-color']

async function buildComparison(root: string, s: Omit<Comparison, 'id' | 'files'>): Promise<ComparisonData> {
	const { files, blobs } = await changesBetween(root, s.baseSha, s.headSha, true)
	return { root, blobs, comparison: { ...s, id: `${s.baseSha}..${s.headSha}`, files } }
}

/** Files changed between two commits, with their blob ids. Line counts stay null unless `counts`. */
export async function changesBetween(
	root: string,
	from: string,
	to: string,
	counts: boolean,
): Promise<Pick<ComparisonData, 'blobs'> & { files: Array<ChangedFile> }> {
	const [raw, numstat] = await Promise.all([
		gitText(root, ['diff-tree', ...DIFF_FLAGS, '-z', '--raw', '--no-abbrev', from, to]),
		counts ? gitText(root, ['diff-tree', ...DIFF_FLAGS, '-z', '--numstat', from, to]) : '',
	])
	return parseChanges(raw, numstat)
}

const ZERO = /^0+$/
const GITLINK = '160000'

export function parseChanges(raw: string, numstat: string): Pick<ComparisonData, 'blobs'> & { files: Array<ChangedFile> } {
	const files: Array<ChangedFile> = []
	const blobs: ComparisonData['blobs'] = new Map()
	const r = raw.split('\0')
	for (let i = 0; i < r.length; i++) {
		const meta = r[i]
		if (!meta.startsWith(':')) continue
		const [oldMode, newMode, oldBlob, newBlob, statusField] = meta.slice(1).split(' ')
		const letter = statusField[0]
		const score = statusField.length > 1 ? Number(statusField.slice(1)) : null
		let oldPath: string | null = r[++i]
		let newPath: string | null = oldPath
		if (letter === 'R' || letter === 'C') newPath = r[++i]
		const status = STATUS[letter] ?? 'modified'
		if (status === 'added') oldPath = null
		if (status === 'deleted') newPath = null
		const key = (newPath ?? oldPath) as string
		// A gitlink's id is a commit in the submodule's repository, never an object here, so it is not kept as a blob.
		const submodule = oldMode === GITLINK || newMode === GITLINK
		files.push({
			key,
			status,
			oldPath,
			newPath,
			additions: null,
			deletions: null,
			binary: false,
			similarity: score,
			...(submodule ? { submodule } : {}),
		})
		const blob = (id: string, mode: string): string | null => (ZERO.test(id) || mode === GITLINK ? null : id)
		blobs.set(key, { oldBlob: blob(oldBlob, oldMode), newBlob: blob(newBlob, newMode) })
	}
	// numstat -z: "a\td\tpath\0" or, for renames, "a\td\t\0old\0new\0". Same order as --raw.
	const n = numstat.split('\0')
	let fi = 0
	for (let i = 0; i < n.length && fi < files.length; i++) {
		const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(n[i])
		if (!m) continue
		if (m[3] === '') i += 2
		const f = files[fi++]
		if (m[1] === '-') f.binary = true
		else {
			f.additions = Number(m[1])
			f.deletions = Number(m[2])
		}
	}
	return { files, blobs }
}

const STATUS: Record<string, FileStatus> = { A: 'added', D: 'deleted', M: 'modified', R: 'renamed', C: 'copied', T: 'type-changed' }

export async function readPatch(data: ComparisonData, file: ChangedFile, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
	const { baseSha, headSha } = data.comparison
	const paths = [...new Set([file.oldPath, file.newPath].filter((p): p is string => !!p))]
	const r = await git(
		data.root,
		['diff-tree', ...DIFF_FLAGS, '-p', '-U3', '--src-prefix=a/', '--dst-prefix=b/', baseSha, headSha, '--', ...paths],
		maxBytes,
	)
	if (!r.truncated && r.code !== 0) throw new AppFail('git-failed', `git diff-tree failed: ${r.stderr.trim()}`)
	return { text: r.stdout.toString('utf8'), truncated: r.truncated }
}

/**
 * One path's 3-line-context patch between any two commits, e.g. the diff GitHub shows when it differs from the
 * comparison's. Pass a file's old and new paths together to keep a rename as one file.
 */
export async function readPatchBetween(
	root: string,
	base: string,
	head: string,
	path: string | ReadonlyArray<string>,
	maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
	if (!isSha(base) || !isSha(head)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(
		root,
		['diff-tree', ...DIFF_FLAGS, '-p', '-U3', '--src-prefix=a/', '--dst-prefix=b/', base, head, '--', ...[path].flat()],
		maxBytes,
	)
	if (!r.truncated && r.code !== 0) throw new AppFail('git-failed', `git diff-tree failed: ${r.stderr.trim()}`)
	return { text: r.stdout.toString('utf8'), truncated: r.truncated }
}

export async function readBlob(root: string, blob: string, maxBytes: number): Promise<{ buf: Buffer; truncated: boolean }> {
	if (!isSha(blob)) throw new AppFail('invalid-input', 'Invalid blob id.')
	const r = await git(root, ['cat-file', 'blob', blob], maxBytes)
	if (!r.truncated && r.code !== 0) throw new AppFail('git-failed', `git cat-file failed: ${r.stderr.trim()}`)
	return { buf: r.stdout, truncated: r.truncated }
}

/** A file at a commit, or null when there is no file at that path. A file over `maxBytes` comes back `truncated`. */
export async function readAt(
	root: string,
	sha: string,
	path: string,
	maxBytes: number,
	signal?: AbortSignal,
): Promise<{ buf: Buffer; truncated: boolean } | null> {
	if (!isSha(sha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['cat-file', 'blob', `${sha}:${path}`], maxBytes, { signal })
	return r.truncated || r.code === 0 ? { buf: r.stdout, truncated: r.truncated } : null
}

/** A folder at a commit ('' is the root), names relative to it; null when there is no such folder. */
export async function listAt(
	root: string,
	sha: string,
	dir: string,
	o: { recursive?: boolean; signal?: AbortSignal } = {},
): Promise<Array<{ name: string; folder: boolean }> | null> {
	if (!isSha(sha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['ls-tree', ...(o.recursive ? ['-r'] : []), '-z', `${sha}:${dir}`], 1024 * 1024, { signal: o.signal })
	if (r.code !== 0) return null
	return r.stdout
		.toString('utf8')
		.split('\0')
		.flatMap((rec) => {
			const m = /^\d+ (\w+) [0-9a-f]+\t(.*)$/s.exec(rec)
			return m ? [{ name: m[2], folder: m[1] === 'tree' }] : []
		})
}

/** Every file path at a commit; null when the commit can't be read. */
export async function pathsAt(root: string, sha: string): Promise<Array<string> | null> {
	if (!isSha(sha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', sha], 64 * 1024 * 1024)
	if (r.code !== 0) return null
	return r.stdout.toString('utf8').split('\0').filter(Boolean)
}

/** Which of `paths` are files at a commit. */
export async function filesAt(root: string, sha: string, paths: Array<string>): Promise<Set<string>> {
	if (!isSha(sha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	if (!paths.length) return new Set()
	const r = await git(root, ['ls-tree', '-z', '--full-tree', sha, '--', ...paths], 1024 * 1024)
	if (r.code !== 0) throw new AppFail('git-failed', `git ls-tree failed: ${r.stderr.trim()}`)
	const wanted = new Set(paths)
	return new Set(
		r.stdout
			.toString('utf8')
			.split('\0')
			.flatMap((rec) => {
				const m = /^\d+ blob [0-9a-f]+\t(.*)$/s.exec(rec)
				return m && wanted.has(m[1]) ? [m[1]] : []
			}),
	)
}

export interface GrepHit {
	path: string
	line: number
	text: string
}

/** Fixed-string `git grep` on a commit. `failed` is git's error; a search cut at `maxBytes` is `truncated`, not failed. */
export async function grepCommit(
	root: string,
	sha: string,
	patterns: Array<string>,
	o: { word?: boolean; paths?: Array<string>; maxBytes: number; timeoutMs: number; signal?: AbortSignal },
): Promise<{ hits: Array<GrepHit>; truncated: boolean; failed: string | null }> {
	const r = await git(
		root,
		[
			'grep',
			'-n',
			'-I',
			...(o.word ? ['-w'] : []),
			'-F',
			'-z',
			'--no-color',
			...patterns.flatMap((p) => ['-e', p]),
			sha,
			'--',
			...(o.paths ?? []),
		],
		o.maxBytes,
		{ signal: o.signal, timeoutMs: o.timeoutMs },
	)
	if (r.code > 1 && !r.truncated) return { hits: [], truncated: false, failed: r.stderr.trim() || `exit ${r.code}` }
	const at = `${sha}:`
	const hits = r.stdout
		.toString('utf8')
		.split('\n')
		.flatMap((rec) => {
			const [loc, no, text] = rec.split('\0')
			return loc?.startsWith(at) && text !== undefined ? [{ path: loc.slice(at.length), line: Number(no), text }] : []
		})
	return { hits, truncated: r.truncated, failed: null }
}

/**
 * Checks out `sha` (detached) in a worktree of `root` at `dir`, adding the worktree on first use, so an editor can open
 * a pull request without touching the folder you work in. Moving an existing one never discards your edits there: Git
 * refuses and says why. Hooks are off, since a hooks path inside the repository would run the pull request's code.
 * The app's sparse clones give the worktree every file: sparse-checkout is per worktree there, the clone stays sparse.
 */
export async function checkoutWorktree(root: string, dir: string, sha: string): Promise<void> {
	if (!isSha(sha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const opts = { timeoutMs: 600_000, appClone: isManagedClone(root) } // checkout fetches file contents in an app clone
	const noHooks = ['-c', `core.hooksPath=${devNull}`]
	const run = async (cwd: string, args: Array<string>, what: string): Promise<void> => {
		const r = await git(cwd, [...noHooks, ...args], 1024 * 1024, opts)
		if (r.code !== 0) throw new AppFail('git-failed', `${what}: ${r.stderr.trim() || `exit ${r.code}`}`)
	}
	const exists = await stat(join(dir, '.git')).then(
		() => true,
		() => false,
	)
	if (exists) {
		await run(dir, ['checkout', '--quiet', '--detach', sha], `Couldn't move ${dir} to the latest commit`)
		return
	}
	await run(root, ['worktree', 'prune'], "Couldn't tidy the repository's worktrees") // forgets one whose folder was deleted
	await mkdir(join(dir, '..'), { recursive: true })
	await run(root, ['worktree', 'add', '--quiet', '--detach', '--end-of-options', dir, sha], `Couldn't create ${dir}`)
	// Only when sparse: disabling it on a full checkout would still turn on extensions.worktreeConfig in your repository.
	if ((await git(dir, ['config', '--bool', 'core.sparseCheckout'])).stdout.toString().trim() === 'true')
		await run(dir, ['sparse-checkout', 'disable'], `Couldn't check out every file in ${dir}`)
}

/** Removes a worktree made by `checkoutWorktree`, only when nothing in it is changed or new. False when it stays. */
export async function removeWorktree(root: string, dir: string): Promise<boolean> {
	const r = await git(root, ['worktree', 'remove', '--end-of-options', dir]).catch(() => null) // the clone may be gone
	return r?.code === 0
}
