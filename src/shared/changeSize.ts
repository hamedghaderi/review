import type { ChangedFile } from './types.ts'

/** Paths of tests and what tests load. Also used to tell a file's tests from its other importers. */
export const TEST_PATH =
	/(^|\/)(tests?|__tests__|specs?|fixtures?|__mocks__)\/|\.(test|spec)\.\w+$|_test\.(go|py)$|(^|\/)test_\w+\.py$|Tests?\.(php|java|kt|cs)$/

export const SKIP_DIRS =
	/(^|\/)(node_modules|vendor|bower_components|dist|build|out|coverage|target|\.next|\.nuxt|__pycache__|\.venv|venv)\//
export const SKIP_FILES =
	/(\.min\.(js|css)|\.map|\.snap|\.svg|\.lock|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|composer\.lock|Cargo\.lock|Gemfile\.lock|poetry\.lock|go\.sum)$/

/** Vendored, built or generated, or a lockfile: what nobody reads line by line. */
export function generatedPath(p: string): boolean {
	return SKIP_DIRS.test(p) || SKIP_FILES.test(p)
}

// Docs, config, data and dotfiles. A list of what is not code, so a language nobody listed still counts as source.
const NOT_CODE =
	/\.(md|mdx|markdown|txt|rst|adoc|json|jsonc|json5|ya?ml|toml|ini|cfg|conf|xml|csv|tsv|plist|png|jpe?g|gif|webp|ico|pdf|ttf|woff2?)$|(^|\/)\.[^/]+$/i

export type SizeKind = 'source' | 'tests' | 'other'
export const SIZE_KINDS: ReadonlyArray<SizeKind> = ['source', 'tests', 'other']

/** What a changed file's lines count as (issue #441). Judged from the path alone. */
export function sizeKind(path: string): SizeKind {
	if (generatedPath(path)) return 'other'
	if (TEST_PATH.test(path)) return 'tests'
	return NOT_CODE.test(path) ? 'other' : 'source'
}

export type ChangeSize = Record<SizeKind, { additions: number; deletions: number }>

/** A change's added and removed lines, split into source, tests and everything else. Binary files have no lines. */
export function changeSize(files: ReadonlyArray<Pick<ChangedFile, 'oldPath' | 'newPath' | 'additions' | 'deletions'>>): ChangeSize {
	const size: ChangeSize = {
		source: { additions: 0, deletions: 0 },
		tests: { additions: 0, deletions: 0 },
		other: { additions: 0, deletions: 0 },
	}
	for (const f of files) {
		const kind = size[sizeKind(f.newPath ?? f.oldPath ?? '')]
		kind.additions += f.additions ?? 0
		kind.deletions += f.deletions ?? 0
	}
	return size
}
