import { grepCommit, type GrepHit } from '../git.ts'
import { COMMENT, definedName, IDENT, IMPORT, sameLanguage, skipPath } from '../symbols.ts'
import { TEST_PATH } from '../../shared/changeSize.ts'
import type { FileReach, ReachGroup, SymbolHit } from '../../shared/types.ts'
import type { FileSource } from './context.ts'
import { traceImports } from './imports.ts'
import { findWriters, TOO_COMMON, wantedNames } from './related.ts'

const MAX_NAMES = 200
const MAX_LISTED = 300 // places per group
const GREP_LIMIT = 8 * 1024 * 1024

/**
 * What each changed file reaches outside itself (issue #466), for the person reviewing: files that use a name it
 * removes or redefines, that import it, and that write what it writes. The same text searches as the AI reviewer's
 * related code, without its limits, which fit a prompt and would make the counts too low. A use counts only in a file
 * that imports the changed one; the rest only share the name and are kept apart. Files that reach nothing are absent.
 */
export async function findReach(
	root: string,
	headSha: string,
	sources: Array<FileSource>,
	signal?: AbortSignal,
): Promise<Record<string, FileReach>> {
	// Per file, so a name moved from one file to another is removed in the first and added in the second.
	const names = new Map(
		sources.map((s) => [
			s.file.key,
			[...wantedNames([s]).defined]
				.filter(([n, d]) => n.length >= 3 && (d.kind === 'removed' || d.kind === 'signature'))
				.map(([name, d]) => ({ name, removed: d.kind === 'removed' })),
		]),
	)
	const all = [...names.values()].flat().sort((a, b) => Number(b.removed) - Number(a.removed))
	const unique = [...new Set(all.map((n) => n.name))]
	const wanted = new Set(unique.slice(0, MAX_NAMES))
	const [imports, writers, grep] = await Promise.all([
		traceImports(root, headSha, sources, signal),
		findWriters(root, headSha, sources, Infinity, signal),
		wanted.size
			? grepCommit(root, headSha, [...wanted], { word: true, maxBytes: GREP_LIMIT, timeoutMs: 30_000, signal })
			: { hits: [], truncated: false, failed: null },
	])
	const failed = grep.failed ?? writers.failed
	if (failed) throw new Error(`git grep failed: ${failed}`)

	const byName = new Map<string, Array<GrepHit>>()
	for (const h of grep.hits) {
		if (skipPath(h.path) || h.text.length > 400 || COMMENT.test(h.text)) continue
		for (const n of new Set(h.text.match(IDENT) ?? [])) {
			if (!wanted.has(n)) continue
			const list = byName.get(n)
			if (list) list.push(h)
			else byName.set(n, [h])
		}
	}

	const out: Record<string, FileReach> = {}
	for (const { file } of sources) {
		const path = file.newPath ?? file.oldPath ?? file.key
		const groups: Record<ReachGroup, Array<SymbolHit>> = { broken: [], uses: [], importers: [], tests: [], writers: [], sameName: [] }
		const seen = new Set<string>()
		const add = (group: ReachGroup, h: GrepHit): void => {
			const key = `${h.path}\0${h.line}`
			if (seen.has(key)) return
			seen.add(key)
			groups[group].push({ path: h.path, line: h.line, text: h.text.trim(), fileKey: null, inDiff: false })
		}
		const lines = imports.lines.get(file.key) ?? new Map<string, GrepHit>()
		const imp = imports.files.find((f) => f.fileKey === file.key)
		for (const p of imp?.stale ?? []) add('broken', lines.get(p)!)
		const skipped: Array<string> = []
		const unlinked: Array<GrepHit> = []
		let maybeBroken = false
		// Removed names first: a line that uses both a removed and a redefined name is listed as the likely break.
		for (const { name, removed } of [...(names.get(file.key) ?? [])].sort((a, b) => Number(b.removed) - Number(a.removed))) {
			if (!wanted.has(name)) {
				skipped.push(name)
				continue
			}
			const hits = (byName.get(name) ?? []).filter((h) => sameLanguage(path, h.path))
			const gone = removed && !hits.some((h) => defines(h.text, name))
			const definers = new Set(hits.filter((h) => definedName(h.text) === name).map((h) => h.path))
			const uses = hits.filter(
				(h) => h.path !== file.newPath && h.path !== file.oldPath && definedName(h.text) !== name && !IMPORT.test(h.text),
			)
			const linked = (h: GrepHit): boolean => lines.has(h.path) && !definers.has(h.path)
			for (const h of uses.filter(linked)) add(gone ? 'broken' : TEST_PATH.test(h.path) ? 'tests' : 'uses', h)
			// Only the unlinked ones can be noise, so a widely used name still counts every file that imports this one.
			const others = uses.filter((h) => !linked(h))
			if (others.length > TOO_COMMON) skipped.push(name)
			else {
				if (gone && others.some((h) => !definers.has(h.path) && looksUsed(h.text, name))) maybeBroken = true
				unlinked.push(...others)
			}
		}
		for (const p of imp?.importers ?? []) add('importers', lines.get(p)!)
		for (const p of imp?.tests ?? []) add('tests', lines.get(p)!)
		groups.tests.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
		const written = writers.writers.filter((w) => w.written.fileKeys.has(file.key) && w.hits.length)
		for (const w of written) for (const h of w.hits) add('writers', h)
		for (const h of unlinked) add('sameName', h) // last: a line found in a better way is listed there

		const reached = new Set([...groups.broken, ...groups.uses, ...groups.importers, ...groups.tests, ...groups.writers].map((h) => h.path))
		if (!reached.size && !groups.sameName.length) continue
		const tests = [...reached].filter((p) => TEST_PATH.test(p)).length
		let cut = false
		for (const g of Object.keys(groups) as Array<ReachGroup>) {
			if (groups[g].length > MAX_LISTED) cut = true
			groups[g] = groups[g].slice(0, MAX_LISTED)
		}
		out[file.key] = {
			files: reached.size - tests,
			tests,
			broken: new Set(groups.broken.map((h) => h.path)).size,
			maybeBroken,
			groups,
			writes: written.map((w) => w.written.label.replaceAll('`', '')),
			truncated: grep.truncated || imports.truncated || writers.truncated,
			cut,
			skipped,
		}
	}
	return out
}

/** Whether a line calls `name` or names it as a type, rather than a variable or property that happens to be called that. */
function looksUsed(text: string, name: string): boolean {
	return /^[A-Z]/.test(name) || new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}\\s*\\(`).test(text)
}

/** Whether a line still gives `name` a meaning, in more forms than `definedName`: `const Row = memo(…)`, `x as Row`. */
function defines(text: string, name: string): boolean {
	if (definedName(text) === name) return true
	const n = name.replaceAll('$', '\\$')
	return new RegExp(`(?:\\b(?:const|let|var|val|as)\\s+${n}(?![\\w$])|^\\s*${n}\\s*=\\s)`).test(text)
}
