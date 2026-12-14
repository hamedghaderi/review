import { type ReactNode, useEffect, useRef, useState } from 'react'

export interface MoreItem {
	label: string
	title?: string
	icon?: ReactNode
	onSelect(): void
}

/**
 * A `⋯` button with a short menu, for actions used too rarely to keep on screen (issue #395). Escape or a click
 * elsewhere closes it; ↑/↓ move between items. Nothing is shown when there are no items. With `text` the button
 * shows that word in place of the `⋯`.
 */
export function MoreMenu({ items, label = 'More actions', text }: { items: Array<MoreItem>; label?: string; text?: string }) {
	const [open, setOpen] = useState(false)
	const root = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (!open) return
		root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
		const onDown = (e: MouseEvent): void => {
			if (!root.current?.contains(e.target as Node)) setOpen(false)
		}
		const onKey = (e: KeyboardEvent): void => {
			if (e.key !== 'Escape') return
			e.preventDefault() // claims it, so Escape doesn't also leave the review
			setOpen(false)
			root.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus()
		}
		window.addEventListener('mousedown', onDown)
		window.addEventListener('keydown', onKey, true)
		return () => {
			window.removeEventListener('mousedown', onDown)
			window.removeEventListener('keydown', onKey, true)
		}
	}, [open])
	if (!items.length) return null
	const move = (e: React.KeyboardEvent): void => {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
		e.preventDefault()
		const all = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
		const at = all.indexOf(document.activeElement as HTMLElement)
		all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
	}
	return (
		<div className="more-menu" ref={root}>
			<button
				className={text ? 'btn small ghost' : 'btn ghost icon more-btn'}
				aria-label={label}
				title={label}
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen((x) => !x)}
			>
				{text ?? (
					<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
						<circle cx="5" cy="12" r="1.6" />
						<circle cx="12" cy="12" r="1.6" />
						<circle cx="19" cy="12" r="1.6" />
					</svg>
				)}
			</button>
			{open && (
				<div className="more-list" role="menu" aria-label={label} onKeyDown={move}>
					{items.map((it) => (
						<button
							key={it.label}
							role="menuitem"
							title={it.title}
							onClick={() => {
								setOpen(false)
								it.onSelect()
							}}
						>
							{it.icon}
							{it.label}
						</button>
					))}
				</div>
			)}
		</div>
	)
}
