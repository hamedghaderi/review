import { grepCommit, readAt } from './git.ts'
import { pythonImports } from '../shared/pyImport.ts'
import { IDENT, type PyImportRef, type Side, type SymbolHit, type SymbolKind, type SymbolLookup } from '../shared/types.ts'

/**
 * Names in code, found by text: the definition patterns and `git grep` on one commit (the object database, never the
 * working tree). Shared by the AI reviewer's related code and go to definition / find uses in the diff. A match can be
 * a different thing with the same name. The patterns cover the common definition forms of JS/TS, Python, Go, Rust,
 * Java, Kotlin, C#, PHP and Ruby; anything they miss simply isn't found.
 */
export { IDENT }
// An import names a thing without using it, so it tells the reviewer nothing about how it is called.
export const IMPORT =
	/^\s*(import\b|export\s*\{|export\s+\*|from\s+\S+\s+import\b|use\s|using\s|require\b|#include\b|[\w{},\s]+=\s*require\()/

// Each pattern captures the defined name in group 1.
const DEFINITIONS: Array<RegExp> = [
	// function / def / fn / func (with a Go receiver) / fun / class / interface / trait / struct / enum / type / record…
	/\b(?:function\*?|def|fn|func|fun|sub|class|interface|trait|struct|enum|type|record|module|protocol|object|impl)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)/,
	// const foo = (…) => / = async function / = x =>
	/\b(?:const|let|var|val)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
	// methods: name(args) {  — with optional modifiers, generics and a return type. Not a call in a Go or Rust
	// condition (`if ok(x) {`), whose keyword would otherwise read as a return type.
	/^\s*(?:(?:public|private|protected|internal|static|async|override|abstract|final|virtual|export|default|readonly|open|suspend|synchronized|get|set)\s+)*(?:(?!(?:if|for|while|switch|match|return|else|when|guard|unless|until|elif|case|new|await|throw|yield|go|defer|select|loop)\s)[\w$<>[\],.?]+\s+)?([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\([^;]*\)\s*(?::\s*[^{;=]+|->\s*[^{;]+|throws\s+[^{;]+)?\s*\{\s*$/,
	// a method whose parameters continue on the next lines: `async name(`, with at least one modifier, so a bare
	// multi-line call isn't one
	/^\s*(?:(?:public|private|protected|internal|static|async|override|abstract|final|virtual|readonly|open|suspend|synchronized|get|set)\s+)+([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(\s*$/,
	// class fields: name = (…) => / private name = async function
	/^\s*(?:(?:public|private|protected|static|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
]

// A line that is a comment: `// the function foo` or ` * class Foo` names a thing without defining it.
const COMMENT = /^\s*(?:\/\/|\/\*|\*|#(?!include|define|if|else|endif|pragma)|--|<!--|"""|''')/

export const NOT_NAMES = new Set(
	`if else for while do switch case catch try finally return throw new delete typeof instanceof in of with yield await async
	function def fn func fun class interface struct enum type const let var val import export from default extends implements
	super this self cls true false null nil none undefined void static public private protected get set constructor init
	print println printf len str int float bool list dict map filter reduce push pop shift then catch finally resolve reject
	console log warn error info debug require module exports string number boolean object array promise date json math
	String Number Boolean Object Array Promise Map Set WeakMap Error Date JSON Math RegExp Symbol React Fragment useState
	useEffect useMemo useCallback useRef describe it test expect assert should beforeEach afterEach toBe toEqual equal`.split(/\s+/),
)

// A quoted string on one line. Its words are prose: `"filter on these object types"` defines nothing (issue #287).
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\\n]|\\.)*`/g

/** The name a line defines, or null. */
export function definedName(text: string): string | null {
	if (COMMENT.test(text)) return null
	const code = text.replace(STRING, (s) => s[0] + s[0])
	for (const re of DEFINITIONS) {
		const m = re.exec(code)
		if (m && !NOT_NAMES.has(m[1])) return m[1]
	}
	return null
}

export const SKIP_DIRS =
	/(^|\/)(node_modules|vendor|bower_components|dist|build|out|coverage|target|\.next|\.nuxt|__pycache__|\.venv|venv)\//
const SKIP_FILES =
	/(\.min\.(js|css)|\.map|\.snap|\.svg|\.lock|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|composer\.lock|Cargo\.lock|Gemfile\.lock|poetry\.lock|go\.sum)$/

// Only source files count as definitions or uses; a name in a README, a manifest or config is prose, not a caller.
const CODE =
	/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte|py|pyi|rb|go|rs|java|kt|kts|scala|groovy|cs|fs|vb|php|swift|m|mm|c|h|cc|cpp|cxx|hpp|hh|dart|ex|exs|erl|hrl|hs|clj|cljs|lua|pl|pm|r|jl|sh|bash|zsh|ps1|sql)$/i

/** Vendored, built or generated, or a lockfile: what nobody reads line by line. */
export function generatedPath(p: string): boolean {
	return SKIP_DIRS.test(p) || SKIP_FILES.test(p)
}

/** Not a source file, or vendored, built or generated. */
export function skipPath(p: string): boolean {
	return !CODE.test(p) || SKIP_DIRS.test(p) || SKIP_FILES.test(p)
}

// Languages whose code calls each other's (issue #415): a name in a Python file isn't used by a shell script.
const FAMILIES = [
	'ts tsx mts cts js jsx mjs cjs vue svelte',
	'py pyi',
	'java kt kts scala groovy',
	'cs fs vb',
	'c h cc cpp cxx hpp hh m mm',
	'swift m mm h',
	'ex exs erl hrl',
	'clj cljs',
	'pl pm',
	'sh bash zsh',
].map((f) => new Set(f.split(' ')))
const extOf = (p: string): string => /\.([^./]+)$/.exec(p)?.[1].toLowerCase() ?? ''

/** Whether `path` is in the language family of `from`: the same extension, or one listed with it. */
export function sameLanguage(from: string | null, path: string): boolean {
	if (!from || !CODE.test(from)) return true
	const ext = extOf(from)
	const fams = FAMILIES.filter((f) => f.has(ext))
	return fams.length ? fams.some((f) => f.has(extOf(path))) : extOf(path) === ext
}

/** Where a Python definition sits, by indentation: in a class (a method), in a function (a local), or at module level. */
export type PyScope = { kind: 'module' } | { kind: 'method'; cls: string } | { kind: 'local' }

export function pythonScope(lines: Array<string>, line: number): PyScope {
	const indentOf = (s: string): number => /^\s*/.exec(s)![0].length
	let indent = indentOf(lines[line - 1] ?? '')
	for (let i = line - 2; i >= 0 && indent > 0; i--) {
		const s = lines[i]
		if (!s.trim() || /^\s*#/.test(s) || indentOf(s) >= indent) continue
		const cls = /^\s*class\s+([A-Za-z_]\w*)/.exec(s)
		if (cls) return { kind: 'method', cls: cls[1] }
		if (/^\s*(?:async\s+)?def\s/.test(s)) return { kind: 'local' }
		indent = indentOf(s) // an `if` or `try` block: keep climbing
	}
	return { kind: 'module' }
}

// A module's path without its extension and `/__init__`: `src/pkg/__init__.py` is `src/pkg`.
const modulePath = (p: string): string => p.replace(/\.pyi?$/, '').replace(/(^|\/)__init__$/, '')

/** Whether an import in file `from` names module `mod` (a `modulePath`): absolute by path tail, like `pythonModuleFiles`. */
function importsModule(ref: PyImportRef, from: string, mod: string): boolean {
	const rel = ref.parts.join('/')
	if (!ref.level) return !!rel && (mod === rel || mod.endsWith(`/${rel}`))
	const dir = from.split('/').slice(0, -1)
	if (ref.level - 1 > dir.length) return false
	return mod === [...dir.slice(0, dir.length - (ref.level - 1)), ...ref.parts].join('/')
}

export interface PyDefinition {
	path: string
	scope: PyScope
}

/** The files a definition can be used in: its own, and those the import trail (or, for a method, its class name) links. */
function linkedFiles(name: string, d: PyDefinition, lines: Map<string, Array<string>>): Set<string> {
	const linked = new Set([d.path])
	if (d.scope.kind === 'local') return linked
	const exported = d.scope.kind === 'method' ? d.scope.cls : name
	const mentions = d.scope.kind === 'method' ? new RegExp(`\\b${d.scope.cls}\\b`) : null
	const providers = new Map([[d.path, modulePath(d.path)]])
	const fromProvider = (r: PyImportRef, path: string): boolean => [...providers.values()].some((m) => importsModule(r, path, m))
	for (let grew = true; grew;) {
		grew = false
		for (const [path, list] of lines) {
			if (providers.has(path)) continue
			for (const text of list) {
				const refs = pythonImports(text)
				if (mentions?.test(text) || refs.some((r) => fromProvider(r, path))) linked.add(path)
				// `from .core import name` in a package's `__init__.py` re-exports it: importing that package links too.
				if (refs.some((r) => r.name && r.parts.at(-1) === exported && fromProvider({ ...r, parts: r.parts.slice(0, -1) }, path))) {
					providers.set(path, modulePath(path))
					grew = true
					break
				}
			}
		}
	}
	return linked
}

/**
 * Splits Python uses of `name` into those linked to its definitions and the rest (issue #415). `lines` holds, for the
 * other files with a match, their import lines and the lines naming a definition's class. A module-level function is
 * used in its own file and in files that import its module, or a module re-exporting it. A method is used as `.name`
 * in its class's file and in files that import its module or name its class. A nested function only in its own file.
 * A call through an object handed over from elsewhere has no such trail, so it lands in `others`, never dropped.
 */
export function linkPythonUses(
	name: string,
	defs: Array<PyDefinition>,
	hits: Array<SymbolHit>,
	lines: Map<string, Array<string>>,
): { linked: Array<SymbolHit>; others: Array<SymbolHit> } {
	const files = defs.map((d) => linkedFiles(name, d, lines))
	const attribute = new RegExp(`\\.\\s*${name.replace(/\$/g, '\\$')}\\b`)
	const linked: Array<SymbolHit> = []
	const others: Array<SymbolHit> = []
	for (const h of hits) {
		const ok = defs.some((d, i) => files[i].has(h.path) && (d.scope.kind !== 'method' || attribute.test(h.text)))
		;(ok ? linked : others).push(h)
	}
	return { linked, others }
}

const LOOKUP_GREP_LIMIT = 8 * 1024 * 1024
export const MAX_SYMBOL_HITS: Record<SymbolKind, number> = { definition: 50, uses: 300 }
const MAX_PY_DEFINITIONS = 20

/** Where a lookup was asked from: the clicked file and line, when known. */
export interface SymbolFrom {
	path: string | null
	line: number | null
}

/**
 * Where `name` is defined, or used, at one commit. `fileKey` and `inDiff` are left empty; the caller knows what changed.
 * Lines over 400 characters (minified or generated), files `skipPath` rejects and files in another language than the
 * clicked one are left out. Uses of a Python name are split into those linked to its definition and `others`.
 */
export async function findSymbol(
	root: string,
	sha: string,
	name: string,
	side: Side,
	kind: SymbolKind,
	from: SymbolFrom | null = null,
): Promise<SymbolLookup> {
	const r = await grepCommit(root, sha, [name], { word: true, maxBytes: LOOKUP_GREP_LIMIT, timeoutMs: 30_000 })
	if (r.failed) throw new Error(`git grep failed: ${r.failed}`)
	const raw = r.hits.filter((h) => !skipPath(h.path) && h.text.length <= 400 && sameLanguage(from?.path ?? null, h.path))
	const all: Array<SymbolHit> = raw
		.filter((h) => (kind === 'definition' ? definedName(h.text) === name : definedName(h.text) !== name && !IMPORT.test(h.text)))
		.map((h) => ({ ...h, text: h.text.trim(), fileKey: null, inDiff: false }))
	const max = MAX_SYMBOL_HITS[kind]
	const split = kind === 'uses' && from?.path && /\.pyi?$/.test(from.path) ? await pythonSplit(root, sha, name, raw, all, from) : null
	if (!split) return { name, side, kind, by: 'name', hits: all.slice(0, max), truncated: r.truncated || all.length > max }
	return {
		name,
		side,
		kind,
		by: 'name',
		hits: split.linked.slice(0, max),
		others: split.others.slice(0, max),
		truncated: r.truncated || split.linked.length > max || split.others.length > max,
	}
}

/**
 * `linkPythonUses` for a lookup: the definition clicked, else those in the clicked file, else all of them. Null (no
 * split) when the name has no definition here, like a library's method.
 */
async function pythonSplit(
	root: string,
	sha: string,
	name: string,
	raw: Array<{ path: string; line: number; text: string }>,
	uses: Array<SymbolHit>,
	from: SymbolFrom,
): Promise<{ linked: Array<SymbolHit>; others: Array<SymbolHit> } | null> {
	const defs = raw.filter((h) => definedName(h.text) === name)
	const clicked = defs.filter((h) => h.path === from.path && h.line === from.line)
	const local = defs.filter((h) => h.path === from.path)
	const chosen = clicked.length ? clicked : local.length ? local : defs
	// shortcut: a name defined in over 20 places isn't split; trace the import trail per definition if that turns up.
	if (!chosen.length || chosen.length > MAX_PY_DEFINITIONS) return null
	const texts = new Map<string, Array<string>>()
	const scoped: Array<PyDefinition> = []
	for (const d of chosen) {
		if (!texts.has(d.path)) {
			const b = await readAt(root, sha, d.path, LOOKUP_GREP_LIMIT)
			texts.set(d.path, b ? b.buf.toString('utf8').split('\n') : [])
		}
		scoped.push({ path: d.path, scope: pythonScope(texts.get(d.path)!, d.line) })
	}
	const classes = [...new Set(scoped.flatMap((d) => (d.scope.kind === 'method' ? [d.scope.cls] : [])))]
	const files = [...new Set(raw.map((h) => h.path))].filter((p) => !texts.has(p))
	const lines = new Map<string, Array<string>>()
	if (files.length) {
		const g = await grepCommit(root, sha, ['import', ...classes], {
			word: true,
			paths: files,
			maxBytes: LOOKUP_GREP_LIMIT,
			timeoutMs: 30_000,
		})
		if (g.failed) return null
		for (const h of g.hits) lines.set(h.path, [...(lines.get(h.path) ?? []), h.text])
	}
	return linkPythonUses(name, scoped, uses, lines)
}

// Where a module's code is, in the order Python's own lookup would take a source file over a stub.
const MODULE_FILES = ['.py', '/__init__.py', '.pyi', '/__init__.pyi']

/**
 * The files of the module a Python import names (issue #287), one per place it could live, among `paths` (every file
 * at the commit). A relative import is resolved from `from`'s folder. An absolute one is matched by its path's tail, so
 * a package under `src/` or in one project of a monorepo is found; several matches are all returned. Vendored and
 * virtualenv folders are skipped.
 */
export function pythonModuleFiles(paths: Array<string>, from: string | null, ref: PyImportRef): Array<string> {
	const rel = ref.parts.join('/')
	if (ref.level > 0) {
		if (from === null) return []
		const dir = from.split('/').slice(0, -1)
		if (ref.level - 1 > dir.length) return []
		const base = dir.slice(0, dir.length - (ref.level - 1)).join('/')
		const all = new Set(paths)
		const hit = MODULE_FILES.map((ext) => (base ? `${base}/` : '') + rel + ext).find((p) => all.has(p))
		return hit ? [hit] : []
	}
	const best = new Map<string, { path: string; rank: number }>() // by the folder the module sits in
	for (const p of paths) {
		if (SKIP_DIRS.test(p)) continue
		MODULE_FILES.forEach((ext, rank) => {
			const tail = rel + ext
			if (p !== tail && !p.endsWith(`/${tail}`)) return
			const at = p.slice(0, p.length - tail.length)
			const had = best.get(at)
			if (!had || rank < had.rank) best.set(at, { path: p, rank })
		})
	}
	return [...best.values()].map((b) => b.path).sort()
}
