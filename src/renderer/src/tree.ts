import type { ChangedFile } from '../../shared/types.ts'

export interface DirNode {
	name: string // may be a compacted chain like "src/main"
	path: string
	dirs: Array<DirNode>
	files: Array<ChangedFile>
}

export function displayPath(f: ChangedFile): string {
	return (f.newPath ?? f.oldPath) as string
}

/** Builds a folder tree (folders first, then files, alphabetical) and compacts single-child folder chains. */
export function buildTree(files: Array<ChangedFile>): DirNode {
	const root: DirNode = { name: '', path: '', dirs: [], files: [] }
	const index = new Map<string, DirNode>([['', root]])
	for (const f of files) {
		const parts = displayPath(f).split('/')
		let node = root
		let path = ''
		for (const part of parts.slice(0, -1)) {
			path = path ? `${path}/${part}` : part
			let next = index.get(path)
			if (!next) {
				next = { name: part, path, dirs: [], files: [] }
				index.set(path, next)
				node.dirs.push(next)
			}
			node = next
		}
		node.files.push(f)
	}
	const sort = (n: DirNode): DirNode => {
		n.dirs = n.dirs.map(sort).map(compact)
		n.dirs.sort((a, b) => a.name.localeCompare(b.name))
		n.files.sort((a, b) => displayPath(a).localeCompare(displayPath(b)))
		return n
	}
	return sort(root)
}

function compact(n: DirNode): DirNode {
	while (n.files.length === 0 && n.dirs.length === 1) {
		const c = n.dirs[0]
		n = { ...c, name: `${n.name}/${c.name}` }
	}
	return n
}

export function flatten(n: DirNode, out: Array<ChangedFile> = []): Array<ChangedFile> {
	for (const d of n.dirs) flatten(d, out)
	out.push(...n.files)
	return out
}

/** The next or previous listed file. When the open file isn't listed and none follows that way, the first listed one. */
export function stepFile(
	files: Array<ChangedFile>,
	selected: string | null,
	dir: 1 | -1,
	shown: ReadonlySet<string> | null, // null: every file is listed
): ChangedFile | undefined {
	const listed = (f: ChangedFile): boolean => !shown || shown.has(f.key)
	const at = files.findIndex((f) => f.key === selected)
	const rest = dir === 1 ? files.slice(at + 1) : files.slice(0, Math.max(at, 0)).reverse()
	return rest.find(listed) ?? (at >= 0 && listed(files[at]) ? undefined : files.find(listed))
}

export interface FolderPart {
	name: string
	differs: boolean // another listed file has the same name but no folder by this name, so this part tells them apart
}

/** Each file's folders, keyed by file, with the ones that tell same-named files apart marked. */
export function folderParts(files: Array<ChangedFile>): Map<string, Array<FolderPart>> {
	const dirs = new Map(files.map((f) => [f.key, displayPath(f).split('/')]))
	const byName = new Map<string, Array<Array<string>>>()
	for (const parts of dirs.values()) {
		const name = parts[parts.length - 1]
		byName.set(name, [...(byName.get(name) ?? []), parts.slice(0, -1)])
	}
	const out = new Map<string, Array<FolderPart>>()
	for (const [key, parts] of dirs) {
		const own = parts.slice(0, -1)
		const others = (byName.get(parts[parts.length - 1]) ?? []).filter((o) => o.join('/') !== own.join('/'))
		out.set(
			key,
			own.map((name) => ({ name, differs: others.some((o) => !o.includes(name)) })),
		)
	}
	return out
}
