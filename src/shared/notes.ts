import { MAX_REVIEWER_NOTES, MAX_WIDE_NOTES, type ReviewerNote } from './types.ts'
import { CATEGORY_LABEL } from './findings.ts'

/**
 * Reviewer notes (issue #278): which files a note covers, and the note as Markdown to commit to `.review/`.
 *
 * A note's paths are globs from the repository root, as in .gitignore but simpler:
 * - `*` matches within one folder, `**` across folders, `?` one character;
 * - a pattern without a slash matches the file or folder name at any depth (`*.sql`, `migrations`);
 * - a pattern also covers everything under it when it names a folder (`src/errors` and `src/errors/` both do).
 */

/** The pattern as a regular expression over repository paths, or null when it is empty. */
export function pathPattern(glob: string): RegExp | null {
	let g = glob.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '')
	if (!g) return null
	if (!g.includes('/')) g = `**/${g}`
	let re = ''
	for (let i = 0; i < g.length; i++) {
		const c = g[i]
		if (c === '*' && g[i + 1] === '*') {
			const slash = g[i + 2] === '/'
			re += slash ? '(?:.*/)?' : '.*'
			i += slash ? 2 : 1
		} else if (c === '*') re += '[^/]*'
		else if (c === '?') re += '[^/]'
		else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
	}
	return new RegExp(`^${re}(?:/.*)?$`)
}

/** True when the note covers this repository path: it has no paths, or one of them matches. */
export function noteCovers(note: Pick<ReviewerNote, 'paths'>, path: string): boolean {
	const patterns = note.paths.map(pathPattern).filter((p): p is RegExp => !!p)
	return !patterns.length || patterns.some((p) => p.test(path))
}

/**
 * True when the note's text names this repository path in full (issue #359): "checked in `middleware/auth.ts`". Such a
 * note is also sent with that file, so a change that removes what it describes can say the note is now false.
 */
export function noteNames(text: string, path: string): boolean {
	const p = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	return new RegExp(`(?<![\\w./-])${p}(?![\\w/-]|\\.\\w)`).test(text)
}

/**
 * Wider homes for a note (issue #448), kept under their own keys next to the repositories': `*` for every repository,
 * `owner/*` for every GitHub repository of one owner. Neither can be a repository's key.
 */
export const EVERYWHERE = '*'

/** Where a wider key applies, in words; null for one repository's key. */
export function wideScope(key: string): string | null {
	if (key === EVERYWHERE) return 'every repository'
	return key.endsWith('/*') ? `every repository of ${key.slice(0, -2)}` : null
}

/** The keys whose notes a repository gets, narrowest first: its own, its owner's, everywhere. A local clone has no owner. */
export function notesKeysFor(repoKey: string): Array<string> {
	return [repoKey, ...(repoKey.startsWith('local:') ? [] : [`${repoKey.split('/')[0]}/*`]), EVERYWHERE]
}

/** How many notes a key can hold: fewer in a wider home, since those go to every run. */
export function maxNotes(key: string): number {
	return wideScope(key) ? MAX_WIDE_NOTES : MAX_REVIEWER_NOTES
}

/** Where a note applies, in words: its rule and its paths. `where` names its home when it has no paths. */
export function noteScope(note: Pick<ReviewerNote, 'rule' | 'paths'>, where = 'the whole repository'): string {
	const rule = note.rule ? `${CATEGORY_LABEL[note.rule]} findings` : 'Any finding'
	return `${rule} in ${note.paths.length ? note.paths.join(', ') : where}`
}

/** The notes that are on, as a Markdown file for the repository's `.review/` folder. */
export function notesMarkdown(notes: Array<ReviewerNote>): string {
	const on = notes.filter((n) => n.on)
	const lines = ['# Notes for the reviewer', '']
	for (const n of on) {
		lines.push(`## ${noteScope(n)}`, '', n.text.trim(), '')
	}
	return `${lines.join('\n').trimEnd()}\n`
}
