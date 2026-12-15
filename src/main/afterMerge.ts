import type { AfterMergeResult } from '../shared/types.ts'
import { AppFail, git, isSha } from './git.ts'
import { Mapper } from './linemap.ts'

/** How long after a merge a finding's lines are followed. */
export const AFTER_MERGE_DAYS = 90
const MAX_COMMITS = 2000 // commits touching the followed files, per listing

/** The pull request that merged, to recognise GitHub's own revert of it. */
export interface MergedRef {
	repo: string // "owner/name"
	number: number
	title: string
	mergeCommit: string
}

/** Lines of a finding on the pull request's head commit. */
export interface FollowTarget {
	id: string
	path: string
	start: number
	end: number
}

/**
 * Follows each target's lines from the pull request's head into its merge commit, then along the base branch's
 * first-parent history up to `end`, and reports the first commit that changed them. A commit that reverts the pull
 * request is "reverted": it was undone. Lines nothing changed are "untouched". Read-only: nothing is checked out or run.
 */
export async function followAfterMerge(
	root: string,
	head: string,
	pr: MergedRef,
	end: string,
	targets: Array<FollowTarget>,
): Promise<Map<string, AfterMergeResult>> {
	const merge = pr.mergeCommit
	if (![head, merge, end].every(isSha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const out = new Map<string, AfterMergeResult>()
	const unknown = (id: string, reason: string): void => void out.set(id, { state: 'unknown', commit: null, reason })
	if (!(await ancestor(root, merge, end))) {
		for (const t of targets) unknown(t.id, 'The merge commit is no longer on the base branch (it was rewritten).')
		return out
	}

	// Onto the merge commit. A squash or merge usually leaves the lines as they were; where it didn't (a conflict), follow
	// them to what replaced them.
	const onto = new Mapper(root, head, merge)
	let open: Array<FollowTarget> = []
	for (const t of targets) {
		const m = await onto.move(t.path)
		if (!m.path) {
			unknown(t.id, 'Its file is not in the merge commit.')
			continue
		}
		const r = (await onto.range(m, t.start, t.end)) ?? (await onto.near(m, t.start, t.end))
		open.push({ ...t, path: m.path, ...r })
	}

	// Along the base branch: only commits that touch a followed file can change its lines. A rename moves the file out
	// of the listing, so the commits after it are listed again under the new path.
	let at = merge
	while (open.length) {
		const commits = await touching(root, at, end, [...new Set(open.map((t) => t.path))])
		let renamed = false
		for (const c of commits) {
			const step = new Mapper(root, at, c)
			const still: Array<FollowTarget> = []
			for (const t of open) {
				const m = await step.move(t.path)
				const r = m.path ? await step.range(m, t.start, t.end) : null
				if (!m.path || !r) {
					out.set(t.id, await changedBy(root, c, pr))
					continue
				}
				if (m.path !== t.path) renamed = true
				still.push({ ...t, path: m.path, ...r })
			}
			open = still
			at = c
			if (renamed || !open.length) break
		}
		if (!renamed) break
	}
	for (const t of open) out.set(t.id, { state: 'untouched', commit: null, reason: null })
	return out
}

async function ancestor(root: string, a: string, b: string): Promise<boolean> {
	const r = await git(root, ['merge-base', '--is-ancestor', a, b])
	if (r.code > 1) throw new AppFail('git-failed', `git merge-base failed: ${r.stderr.trim()}`)
	return r.code === 0
}

/** Commits after `from` up to `to` on the first-parent line that touch any of `paths`, oldest first. */
async function touching(root: string, from: string, to: string, paths: Array<string>): Promise<Array<string>> {
	const r = await git(
		root,
		['rev-list', '--first-parent', '--reverse', `--max-count=${MAX_COMMITS}`, `${from}..${to}`, '--', ...paths],
		1024 * 1024,
	)
	if (r.code !== 0) throw new AppFail('git-failed', `git rev-list failed: ${r.stderr.trim()}`)
	return r.stdout.toString('utf8').split('\n').filter(isSha)
}

/**
 * The commit that changed a finding's lines: "reverted" when its message reverts the pull request, as `git revert` writes
 * it ("This reverts commit <merge>") or as GitHub's Revert button does (`Revert "<title>"`, "Reverts owner/name#N").
 */
async function changedBy(root: string, sha: string, pr: MergedRef): Promise<AfterMergeResult> {
	const r = await git(root, ['show', '-s', '--format=%cI%n%s%n%b', sha], 256 * 1024)
	if (r.code !== 0) throw new AppFail('git-failed', `git show failed: ${r.stderr.trim()}`)
	const [at = '', subject = '', ...rest] = r.stdout.toString('utf8').split('\n')
	return { state: reverts(pr, subject, rest.join('\n')) ? 'reverted' : 'changed', commit: { sha, subject, at }, reason: null }
}

function reverts(pr: MergedRef, subject: string, body: string): boolean {
	return (
		body.includes(`This reverts commit ${pr.mergeCommit}`) ||
		body.toLowerCase().includes(`reverts ${pr.repo.toLowerCase()}#${pr.number}`) ||
		subject.startsWith(`Revert "${pr.title}"`)
	)
}

/**
 * The first commit on the base branch after the merge, up to `end`, that reverts the pull request (issue #446), by its
 * message. Null when there is none.
 * shortcut: reads the newest MAX_COMMITS commits, so a revert older than that on a very busy branch is missed.
 */
export async function revertOf(root: string, pr: MergedRef, end: string): Promise<{ sha: string; subject: string } | null> {
	if (![pr.mergeCommit, end].every(isSha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(
		root,
		['log', '--first-parent', '--reverse', `--max-count=${MAX_COMMITS}`, '--format=%H%x00%s%x00%b%x01', `${pr.mergeCommit}..${end}`],
		8 * 1024 * 1024,
	)
	if (r.code !== 0) throw new AppFail('git-failed', `git log failed: ${r.stderr.trim()}`)
	for (const entry of r.stdout.toString('utf8').split('\u0001')) {
		const [sha = '', subject = '', body = ''] = entry.replace(/^\n/, '').split('\u0000')
		if (isSha(sha) && reverts(pr, subject, body)) return { sha, subject }
	}
	return null
}

const MAX_ADDED_RANGES = 300 // per pull request: enough to tell, cheap enough to follow

/**
 * The lines a pull request added or changed, as ranges on its head, to follow past the merge for the merge score's
 * track record (issue #328). Ids are "path:start-end". Quoted (unusual) paths and binary files are left out.
 */
export async function addedRanges(root: string, base: string, head: string): Promise<Array<FollowTarget>> {
	if (![base, head].every(isSha)) throw new AppFail('invalid-input', 'Invalid commit id.')
	const r = await git(root, ['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', base, head], 32 * 1024 * 1024)
	if (r.code !== 0) throw new AppFail('git-failed', `git diff failed: ${r.stderr.trim()}`)
	const out: Array<FollowTarget> = []
	let path: string | null = null
	for (const line of r.stdout.toString('utf8').split('\n')) {
		if (line.startsWith('+++ ')) path = line.startsWith('+++ b/') ? line.slice(6) : null
		const m = path && /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
		if (!m || m[2] === '0') continue
		const start = Number(m[1])
		const end = start + (m[2] === undefined ? 1 : Number(m[2])) - 1
		out.push({ id: `${path}:${start}-${end}`, path: path!, start, end })
		if (out.length >= MAX_ADDED_RANGES) break
	}
	return out
}
