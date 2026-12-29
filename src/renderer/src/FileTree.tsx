import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { changeSize, SIZE_KINDS } from '../../shared/changeSize.ts'
import type { ChangedFile } from '../../shared/types.ts'
import { keyLabel } from './keymap.ts'
import { useFileList } from './theme.ts'
import { MinimiseButton } from './Panels.tsx'
import { buildTree, displayPath, flatten, folderParts, type DirNode } from './tree.ts'

type Filter = 'all' | 'unreviewed' | 'commented'

interface Props {
	files: Array<ChangedFile>
	selected: string | null
	viewed: Set<string>
	commented: Map<string, number>
	onSelect(key: string): void
	// Both absent: no viewed checkboxes, Unreviewed filter or progress (a commit's files, where viewed doesn't apply).
	onToggleViewed?(key: string): void
	onNextUnreviewed?(): void
	onShown?(keys: ReadonlySet<string> | null): void // the files the search and tab leave; null once the list is gone
	onMinimise?(): void // minimises the panel to a strip (issue #384)
}

const STATUS_LETTER: Record<ChangedFile['status'], string> = {
	added: 'A',
	deleted: 'D',
	modified: 'M',
	renamed: 'R',
	copied: 'C',
	'type-changed': 'T',
}

// Said after the folder in the list; a plain change says nothing.
const STATUS_WORD: Record<ChangedFile['status'], string> = {
	added: 'new',
	deleted: 'deleted',
	modified: '',
	renamed: 'renamed',
	copied: 'copied',
	'type-changed': 'type changed',
}

export function FileTree({ files, selected, viewed, commented, onSelect, onToggleViewed, onNextUnreviewed, onShown, onMinimise }: Props) {
	const [query, setQuery] = useState('')
	const [filter, setFilter] = useState<Filter>('all')
	const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
	const style = useFileList()
	const rootRef = useRef<HTMLDivElement>(null)

	// When the open file changes (Shift+J/K, Next file, Next unreviewed), its row comes into view, and focus on another row
	// moves to it, so Space marks the file you are on rather than the one you clicked before.
	useEffect(() => {
		const box = rootRef.current
		const row = box && [...box.querySelectorAll<HTMLElement>('[data-file]')].find((el) => el.dataset.file === selected)
		if (!row) return
		const at = document.activeElement
		if (at instanceof HTMLElement && at !== row && at.closest('.fl-row, .tree-file') && box.contains(at)) row.focus({ preventScroll: true })
		row.scrollIntoView({ block: 'nearest' })
	}, [selected])

	// A clicked row takes focus itself: macOS doesn't focus a button on click, so Space would go nowhere.
	const openRow = (e: React.MouseEvent<HTMLElement>, key: string): void => {
		e.currentTarget.focus({ preventScroll: true })
		onSelect(key)
	}
	// Space on a file's row marks it as viewed (issue #369); the viewed box and the search box keep Space.
	const onKeyDown = (e: React.KeyboardEvent): void => {
		const key = (e.target as HTMLElement).dataset.file
		if (e.key !== ' ' || e.metaKey || e.ctrlKey || e.altKey || !key || !onToggleViewed) return
		e.preventDefault()
		onToggleViewed(key)
	}

	const counts = useMemo(
		() => ({
			all: files.length,
			unreviewed: files.filter((f) => !viewed.has(f.key)).length,
			commented: files.filter((f) => commented.has(f.key)).length,
		}),
		[files, viewed, commented],
	)

	const changeSizes = useMemo(() => changeSize(files), [files])

	const tree = useMemo(() => {
		const q = query.trim().toLowerCase()
		const shown = files.filter((f) => {
			if (filter === 'unreviewed' && viewed.has(f.key)) return false
			if (filter === 'commented' && !commented.has(f.key)) return false
			if (!q) return true
			return displayPath(f).toLowerCase().includes(q) || (f.oldPath?.toLowerCase().includes(q) ?? false)
		})
		const root = buildTree(shown)
		// The list keeps the tree's order, which Next unreviewed follows too.
		return { root, list: flatten(root), parts: folderParts(shown), count: shown.length }
	}, [files, filter, query, viewed, commented])

	// Shift+J/K and Next file step through these only (issue #480). Before paint, so a key never acts on the previous list.
	useLayoutEffect(() => {
		onShown?.(new Set(tree.list.map((f) => f.key)))
		return () => onShown?.(null)
	}, [tree, onShown])

	const searching = query.trim() !== ''
	const toggle = (path: string): void =>
		setCollapsed((s) => {
			const n = new Set(s)
			if (n.has(path)) n.delete(path)
			else n.add(path)
			return n
		})

	const renderDir = (node: DirNode, depth: number): React.ReactNode => (
		<>
			{node.dirs.map((d) => {
				const open = searching || !collapsed.has(d.path)
				return (
					<div key={`d:${d.path}`} role="treeitem" aria-expanded={open}>
						<button className="tree-row tree-dir" style={{ paddingLeft: 8 + depth * 12 }} onClick={() => toggle(d.path)} title={d.path}>
							<span className={`chev ${open ? 'open' : ''}`} aria-hidden>
								▸
							</span>
							<span className="tree-name">{d.name}</span>
						</button>
						{open && <div role="group">{renderDir(d, depth + 1)}</div>}
					</div>
				)
			})}
			{node.files.map((f) => {
				const path = displayPath(f)
				const name = path.slice(path.lastIndexOf('/') + 1)
				const isViewed = viewed.has(f.key)
				const n = commented.get(f.key)
				return (
					<div
						key={`f:${f.key}`}
						role="treeitem"
						aria-selected={selected === f.key}
						className={`tree-row tree-file ${selected === f.key ? 'selected' : ''} ${isViewed ? 'viewed' : ''}`}
						style={{ paddingLeft: 8 + depth * 12 }}
						tabIndex={-1}
						data-file={f.key}
						onClick={(e) => openRow(e, f.key)}
						title={f.oldPath && f.newPath && f.oldPath !== f.newPath ? `${f.oldPath} → ${f.newPath}` : path}
					>
						{onToggleViewed && (
							// The label is the row's height, so a click near the small box still ticks it (issue #369).
							<label className="viewed-hit" onClick={(e) => e.stopPropagation()}>
								<input
									type="checkbox"
									className="viewed-box"
									checked={isViewed}
									aria-label={`Mark ${path} as viewed`}
									onChange={() => onToggleViewed(f.key)}
								/>
							</label>
						)}
						<span className={`status st-${f.status}`} title={f.status}>
							{STATUS_LETTER[f.status]}
						</span>
						<span className="tree-name">{name}</span>
						{n ? (
							<span className="badge" title={`${n} comment${n === 1 ? '' : 's'}`}>
								{n}
							</span>
						) : null}
						<span className="stat">
							{f.binary ? (
								'bin'
							) : (
								<>
									{f.additions ? <span className="plus">+{f.additions}</span> : null}
									{f.deletions ? <span className="minus">−{f.deletions}</span> : null}
								</>
							)}
						</span>
					</div>
				)
			})}
		</>
	)

	const filters = [['all', 'All'], ...(onToggleViewed ? [['unreviewed', 'Unreviewed'] as const] : []), ['commented', 'Commented']] as const
	const done = counts.all - counts.unreviewed
	// How much of the change is code to read, tests, and the rest (issue #441). Kinds with no lines say nothing.
	const kinds = SIZE_KINDS.map((k) => ({ kind: k, ...changeSizes[k] })).filter((k) => k.additions || k.deletions)
	const size = kinds.length > 0 && (
		<p className="fl-size" title="Lines added and removed. Other: docs, config, lock files, generated and vendored code.">
			{kinds.map((k) => (
				<span key={k.kind}>
					{k.additions ? <span className="plus">+{k.additions.toLocaleString()}</span> : null}{' '}
					{k.deletions ? <span className="minus">−{k.deletions.toLocaleString()}</span> : null} {k.kind}
				</span>
			))}
		</p>
	)
	const empty = <div className="muted pad">{files.length === 0 ? 'No changed files.' : 'No files match.'}</div>

	if (style === 'list') {
		const slash = keyLabel('search')
		return (
			<div className="tree file-list" ref={rootRef} onKeyDown={onKeyDown}>
				<div className="fl-head">
					<div className="fl-title">
						<h2>Changed files</h2>
						{onMinimise && <MinimiseButton side="left" label="changed files" onClick={onMinimise} />}
					</div>
					{size}
					<label className="fl-search">
						<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
							<circle cx="7" cy="7" r="4.75" />
							<path d="M10.5 10.5 14 14" strokeLinecap="round" />
						</svg>
						<input
							className="search"
							type="search"
							placeholder="Find file or path"
							aria-label="Find file or path"
							data-search
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
						{slash && <kbd className="kbd-hint">{slash}</kbd>}
					</label>
					<div className="fl-tabs" role="tablist">
						{filters.map(([k, label]) => (
							<button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
								{label} <span className="count">{counts[k]}</span>
							</button>
						))}
					</div>
				</div>
				<div className="fl-rows" role="list">
					{tree.count === 0
						? empty
						: tree.list.map((f) => {
								const path = displayPath(f)
								const name = path.slice(path.lastIndexOf('/') + 1)
								const isViewed = viewed.has(f.key)
								const n = commented.get(f.key)
								const status = STATUS_WORD[f.status]
								const folders = tree.parts.get(f.key) ?? []
								return (
									<div key={f.key} role="listitem" className={`fl-row${selected === f.key ? ' selected' : ''}${isViewed ? ' viewed' : ''}`}>
										{onToggleViewed && (
											<label className="fl-check">
												<input
													type="checkbox"
													checked={isViewed}
													aria-label={`Mark ${path} as viewed`}
													onChange={() => onToggleViewed(f.key)}
												/>
											</label>
										)}
										<button
											className="fl-file"
											data-file={f.key}
											aria-current={selected === f.key || undefined}
											onClick={(e) => openRow(e, f.key)}
											title={f.oldPath && f.newPath && f.oldPath !== f.newPath ? `${f.oldPath} → ${f.newPath}` : path}
										>
											<span className="fl-text">
												<span className="fl-name">{name}</span>
												{(folders.length > 0 || status) && (
													<span className="fl-path">
														{folders.map((p, i) => (
															<Fragment key={i}>
																{i > 0 && ' / '}
																{p.differs ? <b>{p.name}</b> : p.name}
															</Fragment>
														))}
														{status && <span className="fl-status">{folders.length ? ` · ${status}` : status}</span>}
													</span>
												)}
											</span>
											{n ? (
												<span className="fl-comments" title={`${n} comment${n === 1 ? '' : 's'}`}>
													<svg
														width="16"
														height="16"
														viewBox="0 0 16 16"
														aria-hidden="true"
														fill="none"
														stroke="currentColor"
														strokeWidth="1.3"
													>
														<path
															d="M3 3.5h10a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H7l-3 2.5V11H3a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"
															strokeLinejoin="round"
														/>
													</svg>
													{n}
												</span>
											) : null}
										</button>
									</div>
								)
							})}
				</div>
				{onToggleViewed && (
					<div className="fl-foot">
						<div className="fl-progress">
							<span>
								{done} of {counts.all} reviewed
							</span>
							<div
								className="tree-viewed"
								role="progressbar"
								aria-label="Files marked as viewed"
								aria-valuemin={0}
								aria-valuemax={counts.all}
								aria-valuenow={done}
							>
								<span style={{ width: `${counts.all ? (100 * done) / counts.all : 0}%` }} />
							</div>
						</div>
						{onNextUnreviewed && (
							<button className="btn fh-next" onClick={onNextUnreviewed} disabled={counts.unreviewed === 0}>
								Next unreviewed
								<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
									<path d="M3 8h10M9 4l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
								</svg>
							</button>
						)}
					</div>
				)}
			</div>
		)
	}

	return (
		<div className="tree" ref={rootRef} onKeyDown={onKeyDown}>
			<div className="tree-tools">
				<div className="tree-search">
					<input
						className="search"
						type="search"
						placeholder="Filter files by name or path"
						data-search
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
					{onMinimise && <MinimiseButton side="left" label="changed files" onClick={onMinimise} />}
				</div>
				<div className="seg" role="tablist">
					{filters.map(([k, label]) => (
						<button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
							{label} <span className="count">{counts[k]}</span>
						</button>
					))}
				</div>
				{size}
				{onToggleViewed && (
					<div
						className="tree-viewed"
						role="progressbar"
						aria-label="Files marked as viewed"
						aria-valuemin={0}
						aria-valuemax={counts.all}
						aria-valuenow={done}
						title={`${done} of ${counts.all} files marked as viewed`}
					>
						<span style={{ width: `${counts.all ? (100 * done) / counts.all : 0}%` }} />
					</div>
				)}
				<div className="tree-actions">
					{onNextUnreviewed && (
						<button className="btn small" onClick={onNextUnreviewed} disabled={counts.unreviewed === 0}>
							Next unreviewed
						</button>
					)}
					<button className="btn small ghost" onClick={() => setCollapsed(new Set())}>
						Expand all
					</button>
				</div>
			</div>
			<div className="tree-list" role="tree">
				{tree.count === 0 ? empty : renderDir(tree.root, 0)}
			</div>
		</div>
	)
}
