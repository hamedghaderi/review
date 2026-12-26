import { useEffect, useRef } from 'react'
import {
	IDENT,
	type FileReach,
	type PyImportRef,
	type ReachGroup,
	type Side,
	type SymbolHit,
	type SymbolKind,
	type SymbolLookup,
} from '../../shared/types.ts'
import { pythonImportAt } from '../../shared/pyImport.ts'

export const IS_MAC = /Mac/.test(navigator.platform)

/** ⌘ on macOS, Ctrl elsewhere (Ctrl-click is a right click on macOS). */
export function isMod(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
	return IS_MAC ? e.metaKey : e.ctrlKey
}

/** Where a name was clicked: the commit its code belongs to, and the file and line, to prefer nearby definitions. */
export interface SymbolOrigin {
	side: Side
	path: string | null
	line: number | null
}

export interface SymbolRequest {
	name: string
	side: Side
	kind: SymbolKind
	from: SymbolOrigin
	module: PyImportRef | null // the name is part of a Python import: go to the module's file rather than a same-named thing
	x: number
	y: number
}

/** The Python import a clicked name is part of, read from its whole line in the `.code` cell. */
function importAt(range: Range, from: SymbolOrigin): PyImportRef | null {
	if (!from.path || !/\.pyi?$/.test(from.path)) return null
	const cell = range.startContainer.parentElement?.closest('.code')
	if (!cell) return null
	const before = document.createRange()
	before.setStart(cell, 0)
	before.setEnd(range.startContainer, range.startOffset)
	return pythonImportAt(cell.textContent ?? '', before.toString().length)
}

/**
 * Definitions nearest the click first: the clicked file, then files sharing more of its folder. A name defined in the
 * same file is almost always the one meant, so a same-named function elsewhere doesn't win over it.
 */
export function byProximity(hits: Array<SymbolHit>, from: SymbolOrigin): Array<SymbolHit> {
	const dirs = (p: string): Array<string> => p.split('/').slice(0, -1)
	const here = from.path ? dirs(from.path) : []
	const shared = (p: string): number => {
		const d = dirs(p)
		let n = 0
		while (n < d.length && n < here.length && d[n] === here[n]) n++
		return n
	}
	const score = (h: SymbolHit): number => (h.path === from.path ? 1000 : shared(h.path))
	return [...hits].sort((a, b) => score(b) - score(a))
}

/** The identifier under a point in a `.code` cell, with its text range. */
function symbolAt(x: number, y: number): { name: string; range: Range } | null {
	const caret = document.caretRangeFromPoint(x, y)
	const node = caret?.startContainer
	if (!(node instanceof Text) || !node.parentElement?.closest('.code')) return null
	const at = caret!.startOffset
	for (const m of node.data.matchAll(IDENT)) {
		const start = m.index
		const end = start + m[0].length
		if (start > at) break
		if (at > end || /[\w$]/.test(node.data[start - 1] ?? '')) continue // not here, or the tail of a number like 0x1F
		const range = document.createRange()
		range.setStart(node, start)
		range.setEnd(node, end)
		const box = range.getBoundingClientRect()
		if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null
		return { name: m[0], range }
	}
	return null
}

const LINK = 'symbol-link'

/**
 * ⌘/Ctrl-click a name in `.code` cells under `ref` to look it up (with Shift: its uses). While the key is held, the
 * name under the pointer is underlined. `originAt` says where a cell's code is (which commit, file and line), null to
 * ignore it.
 */
export function useSymbolLinks(
	ref: React.RefObject<HTMLElement | null>,
	originAt: (el: Element) => SymbolOrigin | null,
	onLookup: (r: SymbolRequest) => void,
): void {
	const latest = useRef({ originAt, onLookup })
	latest.current = { originAt, onLookup }
	useEffect(() => {
		const el = ref.current
		if (!el) return
		let pointer: { x: number; y: number } | null = null
		const clear = (): void => {
			CSS.highlights.delete(LINK)
			el.classList.remove('symbol-hover')
		}
		const show = (mod: boolean): void => {
			const s = mod && pointer ? symbolAt(pointer.x, pointer.y) : null
			if (!s || !latest.current.originAt(s.range.startContainer.parentElement!)) return clear()
			CSS.highlights.set(LINK, new Highlight(s.range))
			el.classList.add('symbol-hover')
		}
		const onMove = (e: MouseEvent): void => {
			pointer = { x: e.clientX, y: e.clientY }
			show(isMod(e))
		}
		const onLeave = (): void => {
			pointer = null
			clear()
		}
		const onKey = (e: KeyboardEvent): void => show(isMod(e))
		const onDown = (e: MouseEvent): void => {
			if (e.button !== 0 || !isMod(e)) return
			const s = symbolAt(e.clientX, e.clientY)
			const from = s && latest.current.originAt(s.range.startContainer.parentElement!)
			if (!s || !from) return
			e.preventDefault() // no text selection, so no comment draft
			clear()
			const kind = e.shiftKey ? 'uses' : 'definition'
			const module = kind === 'definition' ? importAt(s.range, from) : null
			latest.current.onLookup({ name: s.name, side: from.side, kind, from, module, x: e.clientX, y: e.clientY })
		}
		el.addEventListener('mousemove', onMove)
		el.addEventListener('mouseleave', onLeave)
		el.addEventListener('mousedown', onDown)
		window.addEventListener('keydown', onKey)
		window.addEventListener('keyup', onKey)
		window.addEventListener('blur', clear)
		return () => {
			clear()
			el.removeEventListener('mousemove', onMove)
			el.removeEventListener('mouseleave', onLeave)
			el.removeEventListener('mousedown', onDown)
			window.removeEventListener('keydown', onKey)
			window.removeEventListener('keyup', onKey)
			window.removeEventListener('blur', clear)
		}
	}, [ref])
}

const POP_WIDTH = 520

export type SymbolPop = SymbolRequest &
	({ state: 'loading' } | { state: 'error'; message: string } | { state: 'done'; value: SymbolLookup })

interface PopoverProps {
	pop: SymbolPop
	onPick(hit: SymbolHit, side: Side, whole: boolean): void
	onFindUses(r: SymbolRequest): void
	onClose(): void
}

interface ShellProps {
	x: number
	y: number
	label: string
	focusOn: string // the first result takes focus when this changes
	title: React.ReactNode
	meta: string
	foot: React.ReactNode
	children: React.ReactNode
	onClose(): void
}

/** The popover places are listed in, next to the click. Escape or a click elsewhere closes it. */
function PlacesShell({ x, y, label, focusOn, title, meta, foot, children, onClose }: ShellProps) {
	const ref = useRef<HTMLDivElement>(null)
	const opener = useRef(document.activeElement)
	useEffect(() => {
		const onDown = (e: MouseEvent): void => {
			if (!ref.current?.contains(e.target as Node) && !isMod(e)) onClose() // a ⌘/Ctrl-click starts the next lookup
		}
		const onKey = (e: KeyboardEvent): void => {
			if (e.key !== 'Escape') return
			e.preventDefault()
			onClose()
			if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true })
		}
		window.addEventListener('mousedown', onDown)
		window.addEventListener('keydown', onKey)
		return () => {
			window.removeEventListener('mousedown', onDown)
			window.removeEventListener('keydown', onKey)
		}
	}, [onClose])
	useEffect(() => {
		ref.current?.querySelector<HTMLButtonElement>('button')?.focus()
	}, [focusOn])
	const width = Math.min(POP_WIDTH, window.innerWidth - 16)
	const style = {
		width,
		left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
		top: Math.min(y + 14, window.innerHeight - 220),
	}
	return (
		<div ref={ref} className="popover symbol-pop" role="dialog" aria-label={label} style={style}>
			<div className="symbol-head">
				<div className="popover-title ellipsis">{title}</div>
				<div className="muted small">{meta}</div>
			</div>
			{children}
			<div className="symbol-foot">{foot}</div>
		</div>
	)
}

/** Places grouped by file, the lines this change touched marked. `whole`: files rather than lines. */
function Places({ hits, side, whole, onPick }: { hits: Array<SymbolHit>; side: Side; whole: boolean; onPick: PopoverProps['onPick'] }) {
	const groups = new Map<string, Array<SymbolHit>>()
	for (const h of hits) groups.set(h.path, [...(groups.get(h.path) ?? []), h])
	return [...groups].map(([path, list]) => {
		const cut = path.lastIndexOf('/') + 1
		return (
			<div key={path} className="symbol-group">
				<div className="symbol-file small" title={path}>
					<span className="ellipsis">
						<span className="muted">{path.slice(0, cut)}</span>
						<strong>{path.slice(cut)}</strong>
					</span>
					{list[0].fileKey && <span className="symbol-chip">in this change</span>}
				</div>
				{list.map((h) => (
					<button key={h.line} className="symbol-hit" title={h.text} onClick={() => onPick(h, side, whole)}>
						<span className="symbol-ln">{whole ? '' : h.line}</span>
						<span className="ellipsis">{h.text}</span>
						{h.inDiff && <span className="symbol-tag">{side === 'old' ? 'removed' : 'changed'}</span>}
					</button>
				))}
			</div>
		)
	})
}

const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`

/** The one fact the file header shows about what a file reaches (issue #466), or null for nothing worth showing. */
export function reachFact(r: FileReach): { text: string; warn: boolean } | null {
	const more = r.truncated ? '+' : ''
	if (r.broken)
		return { text: `${r.broken}${more} ${r.broken === 1 && !more ? 'file still uses' : 'files still use'} what this removes`, warn: true }
	if (r.maybeBroken) return { text: 'A removed name may still be used', warn: true }
	const parts = [
		...(r.files ? [`${r.files}${more} file${r.files === 1 && !more ? '' : 's'}`] : []),
		...(r.tests ? [`${r.tests}${more} test${r.tests === 1 && !more ? '' : 's'}`] : []),
	]
	return parts.length ? { text: `Reaches ${parts.join(' · ')}`, warn: false } : null
}

/** Everything a changed file reaches: likely breaks first, then uses, importers, tests and other writers. */
export function ReachPopover(p: { name: string; reach: FileReach; x: number; y: number; onPick: PopoverProps['onPick']; onClose(): void }) {
	const { groups, writes } = p.reach
	const titles: Array<[ReachGroup, string]> = [
		['broken', 'Still uses what this removes'],
		['uses', 'Uses what this redefines'],
		['importers', 'Imports this file'],
		['tests', 'Tests'],
		['writers', `Other writers found: ${writes.join(', ')}`],
	]
	const linked = titles.some(([g]) => groups[g].length)
	return (
		<PlacesShell
			x={p.x}
			y={p.y}
			label={`What ${p.name} reaches`}
			focusOn={p.name}
			title={
				<>
					What <code>{p.name}</code> reaches
				</>
			}
			meta={
				linked
					? `${[...(p.reach.files ? [files(p.reach.files)] : []), ...(p.reach.tests ? [`${p.reach.tests} test${p.reach.tests === 1 ? '' : 's'}`] : [])].join(' · ')} · head commit`
					: 'Nothing linked by an import · head commit'
			}
			foot={
				<span className="muted small">
					Found by text search, so a match can be a different thing with the same name.
					{p.reach.skipped.length > 0 &&
						` Too many places share a name to list them all: ${p.reach.skipped.slice(0, 5).join(', ')}${p.reach.skipped.length > 5 ? '…' : ''}.`}
				</span>
			}
			onClose={p.onClose}
		>
			<div className="symbol-hits">
				{titles.map(
					([g, title]) =>
						groups[g].length > 0 && (
							<section key={g} className="reach-group" aria-label={title}>
								<h3 className={`small${g === 'broken' ? ' warn' : ''}`}>{title}</h3>
								<Places hits={groups[g]} side="new" whole={false} onPick={p.onPick} />
							</section>
						),
				)}
				{groups.sameName.length > 0 && (
					<details className="symbol-others" open={!linked}>
						<summary className="small muted">Same name, not linked ({groups.sameName.length}) · no import ties these to this file</summary>
						<Places hits={groups.sameName} side="new" whole={false} onPick={p.onPick} />
					</details>
				)}
				{(p.reach.cut || p.reach.truncated) && <p className="symbol-state muted small">More places are not listed.</p>}
			</div>
		</PlacesShell>
	)
}

/** Lookup results next to the click: definitions as a list, uses grouped by file with the lines this change touched marked. */
export function SymbolPopover({ pop, onPick, onFindUses, onClose }: PopoverProps) {
	const commit = pop.side === 'old' ? 'base' : 'head'
	const what = pop.kind === 'definition' ? 'Definitions' : 'Uses'
	const module = pop.state === 'done' && pop.value.by === 'module' ? pop.value.name : null
	let meta = `Searching the ${commit} commit…`
	let body: React.ReactNode = null
	if (pop.state === 'error') {
		meta = `${commit} commit`
		body = <p className="symbol-state small error-text">{pop.message}</p>
	} else if (pop.state === 'done' && !pop.value.hits.length && !pop.value.others?.length) {
		meta = `${commit} commit`
		body = module ? (
			<p className="symbol-state muted small">
				No file for <code>{module}</code> in this repository. It may be an installed package or part of Python.
			</p>
		) : (
			<p className="symbol-state muted small">
				No {pop.kind === 'definition' ? 'definition' : 'uses'} of <code>{pop.name}</code> found.
			</p>
		)
	} else if (pop.state === 'done') {
		const hits = pop.value.hits
		const others = pop.value.others ?? []
		const outside = hits.filter((h) => !h.inDiff).length
		const count = `${hits.length}${pop.value.truncated ? '+' : ''}`
		const inFiles = files(new Set(hits.map((h) => h.path)).size)
		meta = module
			? `${inFiles} · ${commit} commit`
			: pop.kind === 'definition'
				? `${count} matches in ${inFiles} · ${commit} commit`
				: !hits.length
					? `No linked uses · ${others.length} with the same name · ${commit} commit`
					: `${count} in ${inFiles} · ${outside ? `${outside} outside this change` : 'all in this change'} · ${commit} commit`
		body = (
			<div className="symbol-hits">
				<Places hits={hits} side={pop.side} whole={!!module} onPick={onPick} />
				{others.length > 0 && (
					<details className="symbol-others" open={!hits.length}>
						<summary className="small muted">
							Same name, not linked ({others.length}) · no import or class name ties these to this definition
						</summary>
						<Places hits={others} side={pop.side} whole={!!module} onPick={onPick} />
					</details>
				)}
				{pop.value.truncated && <p className="symbol-state muted small">More matches are not listed.</p>}
			</div>
		)
	}
	return (
		<PlacesShell
			x={pop.x}
			y={pop.y}
			label={module ? `Module ${module}` : `${what} of ${pop.name}`}
			focusOn={pop.state}
			title={
				module ? (
					<>
						Module <code>{module}</code>
					</>
				) : (
					<>
						{what} of <code>{pop.name}</code>
					</>
				)
			}
			meta={meta}
			foot={
				<>
					<span className="muted small">
						{module
							? 'Found by matching the import’s path to the files in this repository.'
							: pop.state === 'done' && pop.value.others
								? 'Matched by name, then linked through imports and the class name. A call on an object passed in from elsewhere can’t be linked.'
								: 'Matched by name, so a match can be a different thing with the same name.'}
					</span>
					{pop.kind === 'definition' && !module && (
						<button className="btn small" onClick={() => onFindUses({ ...pop, kind: 'uses' })}>
							Find uses
						</button>
					)}
				</>
			}
			onClose={onClose}
		>
			{body}
		</PlacesShell>
	)
}
