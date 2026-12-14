import type { ContextFact, FileSource } from './context.ts'

/**
 * Lines a change adds that tell a coverage tool to skip code (issue #207). Agents put them on error handlers far more
 * often than people do, so they mark paths no test was required to run. Found by matching text on added lines; the
 * reviewer is told where they are, and a marker alone is never a finding.
 */
const MARKER =
	/pragma:\s*no\s*cover|\b(?:istanbul|c8|v8)\s+ignore\b|@codeCoverageIgnore|\bExcludeFromCodeCoverage\b|:nocov:|\bLCOV_EXCL_|\bcoverage:ignore-|\bcoverage\(off\)/i
/**
 * Lines a change adds that switch off a linter or type checker (issue #414). Every one is listed with the rule it names
 * (the line is shown); the reviewer decides which hide something worth reading, since most name style rules.
 */
const SUPPRESSION =
	/\b(?:eslint|oxlint|stylelint)-disable\b|\bbiome-ignore\b|\bdeno-lint-ignore\b|@ts-(?:ignore|expect-error|nocheck)\b|#\s*type:\s*ignore\b|#\s*noqa\b|\b(?:pylint|pyright|rubocop|swiftlint):\s*(?:disable|ignore)\b|\/\/\s*nolint\b|@phpstan-ignore|@psalm-suppress\b|\bphpcs:(?:ignore|disable)\b|@SuppressWarnings\b|\[SuppressMessage\b|#pragma\s+warning\s+disable\b|#!?\[allow\(|@Suppress\(|\bNOSONAR\b/
const MAX_PER_FILE = 10
const MAX_TEXT = 160

export interface MarkerFacts {
	facts: Array<ContextFact>
	summary: string
}

export function coverageMarkerFacts(sources: ReadonlyArray<FileSource>): MarkerFacts | null {
	const found = markerFacts(sources, MARKER, 'coverage', 'Coverage exclusions this change adds', [
		'coverage exclusion',
		'coverage exclusions',
	])
	return (
		found && {
			facts: found.facts,
			summary: `${found.summary}; the reviewer was pointed at the code ${found.total === 1 ? 'it skips' : 'they skip'}.`,
		}
	)
}

export function suppressionFacts(sources: ReadonlyArray<FileSource>): MarkerFacts | null {
	const found = markerFacts(sources, SUPPRESSION, 'suppression', 'Lint and type-check suppressions this change adds', [
		'lint or type-check suppression',
		'lint and type-check suppressions',
	])
	return found && { facts: found.facts, summary: `${found.summary}.` }
}

function markerFacts(
	sources: ReadonlyArray<FileSource>,
	pattern: RegExp,
	kind: 'coverage' | 'suppression',
	title: string,
	[one, many]: [string, string],
): (MarkerFacts & { total: number }) | null {
	const facts: Array<ContextFact> = []
	let total = 0
	for (const s of sources) {
		if (s.patch.kind !== 'text') continue
		const hits = s.patch.hunks.flatMap((h) => h.lines.filter((l) => l.kind === 'add' && l.newNo !== null && pattern.test(l.text)))
		if (!hits.length) continue
		total += hits.length
		const path = s.file.newPath ?? s.file.key
		const shown = hits.slice(0, MAX_PER_FILE).map((l) => `- line ${l.newNo}: ${clip(l.text.trim())}`)
		const more = hits.length > MAX_PER_FILE ? [`- and ${hits.length - MAX_PER_FILE} more`] : []
		facts.push({ kind, title, text: [`${path}:`, ...shown, ...more].join('\n'), fileKeys: [s.file.key] })
	}
	if (!facts.length) return null
	const files = facts.length
	return { facts, total, summary: `${total} ${total === 1 ? one : many} added in ${files} file${files === 1 ? '' : 's'}` }
}

export function clip(text: string): string {
	return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text
}
