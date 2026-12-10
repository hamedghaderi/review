import type { AiRun, CirclingFile, DismissReason, EarlierLimitations, Finding, PastDecision } from '../../shared/types.ts'
import type { ContextFact, FileSource } from './context.ts'

/**
 * Findings the reviewer dismissed on earlier runs of the same pull request or branch, told to later runs with the
 * files they are about, so the model does not raise a rejected finding again under new words. They are the reviewer's
 * own decisions, so the prompt treats them like project context, not like repository text.
 */
export const REASON_TEXT: Record<DismissReason, string> = {
	wrong: 'wrong (the finding is incorrect)',
	'not-worth-it': 'not worth fixing',
	'handled-elsewhere': 'handled elsewhere',
	intended: 'intended (the code is meant to work this way)',
}

const MAX_PER_FILE = 10

export function decisionFacts(decisions: Array<PastDecision>, sources: Array<FileSource>): Array<ContextFact> {
	const out: Array<ContextFact> = []
	for (const { file } of sources) {
		const mine = decisions.filter((d) => d.path === file.newPath || d.path === file.oldPath).slice(0, MAX_PER_FILE)
		if (!mine.length) continue
		const lines = mine.map(
			(d) =>
				`- "${d.title}"${d.line === null ? '' : ` near line ${d.line} (in the version reviewed then)`}${d.category ? `, ${d.category}` : ''}: ${d.reason ? `dismissed as ${REASON_TEXT[d.reason]}` : d.note ? 'dismissed' : 'dismissed as not useful (no reason given)'}${d.note ? `. Reviewer's note: "${d.note}"` : ''}`,
		)
		out.push({
			kind: 'decisions',
			title: `Findings the reviewer dismissed earlier on ${file.newPath ?? file.oldPath}`,
			text: lines.join('\n'),
			fileKeys: [file.key],
		})
	}
	return out
}

/**
 * What an earlier run of the same pull request or branch could not settle, told to the next run as leads to settle
 * first. A note goes with the files it names (by path, file name or class name), else with every request.
 */
export function earlierFacts(earlier: EarlierLimitations | null, sources: Array<FileSource>): Array<ContextFact> {
	if (!earlier?.items.length) return []
	const named = (text: string, path: string): boolean => {
		const file = path.slice(path.lastIndexOf('/') + 1)
		const stem = file.slice(0, file.indexOf('.') > 0 ? file.indexOf('.') : undefined)
		return text.includes(path) || text.includes(file) || (stem.length >= 4 && new RegExp(`\\b${escape(stem)}\\b`).test(text))
	}
	const byFiles = new Map<string, { keys: Array<string> | null; items: Array<string> }>()
	for (const item of earlier.items) {
		const keys = sources.filter(({ file }) => [file.newPath, file.oldPath].some((p) => p && named(item, p))).map((s) => s.file.key)
		const group = keys.length ? keys.join('\u0000') : ''
		const g = byFiles.get(group) ?? { keys: keys.length ? keys : null, items: [] }
		g.items.push(item)
		byFiles.set(group, g)
	}
	return [...byFiles.values()].map((g) => ({
		kind: 'earlier' as const,
		title: `Questions an earlier run could not settle (it reviewed commit ${earlier.headSha.slice(0, 7)})`,
		text: g.items.map((i) => `- ${i}`).join('\n'),
		fileKeys: g.keys,
	}))
}

export const CIRCLING_ROUNDS = 3 // earlier snapshots with new findings on one file before the reviewer is told; prompt.ts says "three"
const MAX_CIRCLING_FILES = 5
const MAX_TITLES = 5

/**
 * Files where finished runs on earlier snapshots (other head commits) each found problems no run before them had
 * raised, on code the base does not have, in at least CIRCLING_ROUNDS snapshots. `readBase` gives a file's text in the
 * base, or null when the base has no such file. A finding counts as new code when some line of its evidence is not in
 * the base file.
 * shortcut: grouped by file, not function; the reviewer reads the titles to tell one mechanism from several. Upgrade if
 * big files with unrelated findings trip it.
 */
export async function circlingFiles(
	runs: Array<AiRun>,
	headSha: string,
	readBase: (path: string) => Promise<string | null>,
): Promise<Array<CirclingFile>> {
	const byPath = new Map<string, Map<string, { at: string; findings: Array<Finding> }>>()
	for (const run of runs) {
		if ((run.status !== 'completed' && run.status !== 'partial') || run.fixture || !run.finishedAt || run.headSha === headSha) continue
		for (const f of run.findings) {
			// Only problems first raised in this round: carried or matched findings are the same problem still open.
			if (f.carried || f.previous || f.repeatOf || f.mergedInto || f.heldBack || f.anchor.side === 'old' || !f.anchor.newPath) continue
			const rounds = byPath.get(f.anchor.newPath) ?? new Map()
			const round = rounds.get(run.headSha) ?? { at: run.finishedAt, findings: [] }
			if (run.finishedAt < round.at) round.at = run.finishedAt
			round.findings.push(f)
			rounds.set(run.headSha, round)
			byPath.set(f.anchor.newPath, rounds)
		}
	}
	const out: Array<CirclingFile> = []
	for (const [path, rounds] of byPath) {
		if (rounds.size < CIRCLING_ROUNDS) continue
		const base = await readBase(path)
		const lines = base === null ? null : new Set(base.split('\n').map((l) => l.trim()))
		const added = (f: Finding): boolean => !lines || f.evidence.split('\n').some((l) => l.trim() !== '' && !lines.has(l.trim()))
		const kept = [...rounds]
			.map(([headSha, r]) => ({ headSha, at: r.at, titles: [...new Set(r.findings.filter(added).map((f) => f.title))] }))
			.filter((r) => r.titles.length)
			.sort((a, b) => a.at.localeCompare(b.at))
		if (kept.length >= CIRCLING_ROUNDS)
			out.push({ path, rounds: kept.map((r) => ({ headSha: r.headSha, titles: r.titles.slice(0, MAX_TITLES) })) })
	}
	return out.sort((a, b) => b.rounds.length - a.rounds.length).slice(0, MAX_CIRCLING_FILES)
}

/**
 * Files where earlier runs kept finding new problems in code the base does not have (issue #367), told with that file
 * so the reviewer checks whether a smaller fix would end the loop before asking for another patch.
 */
export function circlingFacts(circling: Array<CirclingFile>, sources: Array<FileSource>): Array<ContextFact> {
	return circling.flatMap((c) => {
		const file = sources.find(({ file }) => file.newPath === c.path)?.file
		if (!file) return []
		return [
			{
				kind: 'circling' as const,
				title: `Code that kept drawing new findings in earlier rounds, on ${c.path}`,
				text: c.rounds.map((r) => `- Round on commit ${r.headSha.slice(0, 7)}: ${r.titles.map((t) => `"${t}"`).join('; ')}`).join('\n'),
				fileKeys: [file.key],
			},
		]
	})
}

function escape(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
