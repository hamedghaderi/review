import type { ChangedFile } from './types.ts'

/**
 * Files a pull request adds or changes that run on the machine of whoever opens or installs the repository (issue
 * #443): a coding agent's config, editor tasks and settings, Git hooks, npm install scripts. Decided by path, with no
 * AI. Files that only instruct an agent (AGENTS.md, rules folders) run nothing and don't count; deleted files don't
 * either. A notice in the PR header and a fact for the reviewer, never a finding by itself.
 */
export type MachineKind = 'agent' | 'editor' | 'hooks' | 'install'

export interface MachineFile {
	path: string
	kind: MachineKind
	label: string // "adds .husky/pre-push", "package.json: adds postinstall"
}

const KINDS: ReadonlyArray<[MachineKind, RegExp]> = [
	['agent', /(^|\/)(\.(claude|codex|gemini|cursor|windsurf)\/|\.mcp\.json$)/],
	[
		'editor',
		/(^|\/)(\.vscode\/(tasks|settings|launch|mcp)\.json$|\.zed\/(tasks|settings)\.json$|\.idea\/runConfigurations\/|\.devcontainer\/|\.devcontainer\.json$)/,
	],
	['hooks', /(^|\/)(\.husky\/|\.githooks\/|\.pre-commit-config\.ya?ml$|\.?lefthook(-local)?\.(ya?ml|toml|json)$)/],
]
const INSTRUCTIONS = /(^|\/)\.[a-z]+\/rules\/|(^|\/)(AGENTS|CLAUDE|GEMINI)\.md$/

const KIND_LABEL: Record<MachineKind, string> = {
	agent: 'Agent config',
	editor: 'Editor tasks and settings',
	hooks: 'Git hooks',
	install: 'Install scripts',
}

function kindOf(path: string | null): MachineKind | null {
	if (!path || INSTRUCTIONS.test(path)) return null
	return KINDS.find(([, re]) => re.test(path))?.[0] ?? null
}

/** The files found by path alone. A file moved in from somewhere it ran nothing counts as added. */
export function machineFiles(files: ReadonlyArray<Pick<ChangedFile, 'status' | 'oldPath' | 'newPath'>>): Array<MachineFile> {
	return files.flatMap((f) => {
		const kind = f.status === 'deleted' ? null : kindOf(f.newPath)
		if (!kind || !f.newPath) return []
		const added = f.status === 'added' || kindOf(f.oldPath) !== kind
		return [{ path: f.newPath, kind, label: `${added ? 'adds' : 'changes'} ${f.newPath}` }]
	})
}

export const isManifest = (path: string): boolean => /(^|\/)package\.json$/.test(path)

// What `npm install` runs from the repository's own package.json, in npm's order.
const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'preprepare', 'prepare', 'postprepare']

function scripts(text: string | null): Record<string, unknown> {
	try {
		const s: unknown = text === null ? null : JSON.parse(text)?.scripts
		return s && typeof s === 'object' ? (s as Record<string, unknown>) : {}
	} catch {
		return {} // an unreadable base reads as "no scripts": every install script at the head then counts as added
	}
}

/**
 * The install scripts a package.json adds or changes between `base` (null: no file there) and `head`, or null.
 * shortcut: only the script's own text is compared, so a change to the file it runs isn't seen; follow it when asked.
 */
export function installScripts(path: string, base: string | null, head: string): MachineFile | null {
	const was = scripts(base)
	const now = scripts(head)
	const parts = LIFECYCLE.flatMap((n) =>
		typeof now[n] !== 'string' || now[n] === was[n] ? [] : [`${typeof was[n] === 'string' ? 'changes' : 'adds'} ${n}`],
	)
	return parts.length ? { path, kind: 'install', label: `${path}: ${parts.join(', ')}` } : null
}

/** The kinds found, for one line: "agent config, Git hooks". */
export function machineKinds(files: ReadonlyArray<MachineFile>): string {
	const kinds = [...new Set(files.map((f) => f.kind))]
	return kinds.map((k) => (k === 'hooks' ? KIND_LABEL[k] : KIND_LABEL[k].toLowerCase())).join(', ')
}

/** The files grouped by kind, one per line, at most `max` in all. */
export function machineDetail(files: ReadonlyArray<MachineFile>, max = 20): string {
	const shown = files.slice(0, max)
	const lines = (Object.keys(KIND_LABEL) as Array<MachineKind>).flatMap((k) => {
		const of = shown.filter((f) => f.kind === k)
		return of.length ? [`${KIND_LABEL[k]}:`, ...of.map((f) => `- ${f.label}`)] : []
	})
	return [...lines, ...(files.length > max ? [`and ${files.length - max} more`] : [])].join('\n')
}
