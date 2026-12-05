import type { ReactNode } from 'react'
import { pane } from './panes.ts'
import { keyLabel, useKeymap } from './keymap.ts'
import { Splitter } from './Splitter.tsx'

/**
 * Panels you can put away (issue #384): the changed files list and the side panel are each open, minimised to a strip
 * of icons, or hidden. Focus mode hides both and the app sidebar, leaving the code.
 */
export type PanelState = 'open' | 'min' | 'hidden'
export const PANEL_STATES: ReadonlyArray<PanelState> = ['open', 'min', 'hidden']

/** The panel's state with focus mode applied: focus hides it without forgetting how you left it. */
export const shown = (state: PanelState, focus: boolean): PanelState => (focus ? 'hidden' : state)

const withKey = (text: string, id: string): string => (keyLabel(id) ? `${text} (${keyLabel(id)})` : text)

export function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{children}
		</svg>
	)
}

/** Double chevrons pointing the way the panel goes: towards its edge to minimise, away from it to expand. */
const chevrons = (towards: 'left' | 'right') => (
	<Icon>{towards === 'left' ? <path d="M11 7l-5 5 5 5M18 7l-5 5 5 5" /> : <path d="M13 7l5 5-5 5M6 7l5 5-5 5" />}</Icon>
)

/** The button in a panel's header that minimises it to a strip. */
export function MinimiseButton({ side, label, onClick }: { side: 'left' | 'right'; label: string; onClick(): void }) {
	return (
		<button className="btn ghost icon panel-min" onClick={onClick} aria-label={`Minimise ${label}`} title={`Minimise ${label}`}>
			{chevrons(side)}
		</button>
	)
}

export interface StripItem {
	id: string
	label: string
	icon: ReactNode
	count?: number
	extra?: ReactNode // e.g. the mark of a running AI review
	onClick(): void
}

/** A minimised panel: a button to expand it, then one icon per thing it holds, each with its count. */
export function PanelStrip({
	side,
	label,
	items,
	onExpand,
}: {
	side: 'left' | 'right'
	label: string
	items: Array<StripItem>
	onExpand(): void
}) {
	return (
		<aside className={`panel-strip ${side}`} {...pane(`${label}, minimised`)}>
			<button className="strip-btn" onClick={onExpand} aria-label={`Expand ${label}`} title={`Expand ${label}`}>
				{chevrons(side === 'left' ? 'right' : 'left')}
			</button>
			{items.map((it) => (
				<button
					key={it.id}
					className="strip-btn"
					onClick={it.onClick}
					aria-label={it.count ? `${it.label}, ${it.count}` : it.label}
					title={it.label}
				>
					{it.icon}
					{!!it.count && <span className="strip-count">{it.count}</span>}
					{it.extra}
				</button>
			))}
		</aside>
	)
}

/** The files list left of the code, as its state says: the panel and its splitter, a strip, or nothing. */
export function FilesPanel(p: {
	state: PanelState
	label: string // also its pane name
	count: number
	width: number
	onSplitter(e: React.PointerEvent): void
	onState(s: PanelState): void
	children(onMinimise: () => void): ReactNode
}) {
	if (p.state === 'hidden') return null
	const open = (): void => p.onState('open')
	if (p.state === 'min')
		return (
			<PanelStrip
				side="left"
				label={p.label}
				onExpand={open}
				items={[{ id: 'files', label: p.label, icon: ICONS.files, count: p.count, onClick: open }]}
			/>
		)
	return (
		<>
			<aside className="side left" {...pane(p.label)} style={{ width: p.width }}>
				{p.children(() => p.onState('min'))}
			</aside>
			<Splitter onPointerDown={p.onSplitter} />
		</>
	)
}

/** Panel icons, shared by the strips and the layout buttons. */
export const ICONS = {
	files: (
		<Icon>
			<path d="M6 3h8l4 4v14H6z" />
			<path d="M14 3v4h4" />
		</Icon>
	),
	comments: (
		<Icon>
			<path d="M5 5h14v10H9l-4 4z" />
		</Icon>
	),
	findings: (
		<Icon>
			<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
		</Icon>
	),
	about: (
		<Icon>
			<circle cx="12" cy="12" r="8.5" />
			<path d="M12 11v5M12 8v.5" />
		</Icon>
	),
	github: (
		<Icon>
			<circle cx="6" cy="6" r="2" />
			<circle cx="6" cy="18" r="2" />
			<circle cx="18" cy="18" r="2" />
			<path d="M6 8v8M18 16V9a3 3 0 0 0-3-3h-4M13 4l-2 2 2 2" />
		</Icon>
	),
	context: (
		<Icon>
			<path d="M12 4l8 4.5-8 4.5-8-4.5z" />
			<path d="M4 13l8 4.5 8-4.5" />
		</Icon>
	),
	// The header bar's actions (issue #395).
	commit: (
		<Icon size={15}>
			<circle cx="12" cy="12" r="3.5" />
			<path d="M3 12h5.5M15.5 12H21" />
		</Icon>
	),
	walk: (
		<Icon size={15}>
			<path d="M5 12h14M13 6l6 6-6 6" />
		</Icon>
	),
	editor: (
		<Icon size={15}>
			<path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />
		</Icon>
	),
	seen: (
		<Icon size={15}>
			<path d="M5 12.5l4.5 4.5L19 7.5" />
		</Icon>
	),
	// Full width: the corners of the code pane pushed out.
	wide: (
		<Icon>
			<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
		</Icon>
	),
	// Focus mode: a target, the code and nothing else.
	focus: (
		<Icon>
			<circle cx="12" cy="12" r="8.5" />
			<circle cx="12" cy="12" r="4" />
			<circle cx="12" cy="12" r="0.8" fill="currentColor" />
		</Icon>
	),
	conclusion: (
		<Icon size={15}>
			<path d="M4 6h16M4 12h10M4 18h7" />
		</Icon>
	),
}

/** A window outline with the part a panel takes filled in: solid when open, faint when minimised, empty when hidden. */
function LayoutIcon({ part, state }: { part: 'left' | 'right' | 'bottom'; state: PanelState }) {
	const fill = { left: { x: 5, y: 6, w: 4, h: 12 }, right: { x: 15, y: 6, w: 4, h: 12 }, bottom: { x: 5, y: 13, w: 14, h: 5 } }[part]
	return (
		<Icon>
			<rect x="3" y="4" width="18" height="16" rx="3" />
			{state !== 'hidden' && (
				<rect
					x={fill.x}
					y={fill.y}
					width={fill.w}
					height={fill.h}
					rx="1"
					fill="currentColor"
					stroke="none"
					opacity={state === 'min' ? 0.4 : 1}
				/>
			)}
		</Icon>
	)
}

/** The top bar's layout buttons, like an editor's: changed files, Run drawer, side panel, and focus mode. */
export function LayoutButtons(p: {
	files: PanelState
	drawer: boolean
	side: PanelState
	focus: boolean
	wide: boolean
	onFiles(): void
	onDrawer(): void
	onSide(): void
	onFocus(): void
	onWide(): void
}) {
	useKeymap()
	const btn = (label: string, id: string, on: boolean, onClick: () => void, icon: ReactNode) => (
		<button className="btn ghost icon layout-btn" aria-pressed={on} aria-label={label} title={withKey(label, id)} onClick={onClick}>
			{icon}
		</button>
	)
	return (
		<div className="hgroup layout-btns" role="group" aria-label="Layout">
			{btn('Changed files', 'filesPanel', p.files !== 'hidden', p.onFiles, <LayoutIcon part="left" state={p.files} />)}
			{btn('Run drawer', 'runDrawer', p.drawer, p.onDrawer, <LayoutIcon part="bottom" state={p.drawer ? 'open' : 'hidden'} />)}
			{btn('Side panel', 'sidePanel', p.side !== 'hidden', p.onSide, <LayoutIcon part="right" state={p.side} />)}
			{btn('Full width', 'fullWidth', p.wide, p.onWide, ICONS.wide)}
			{btn('Focus on the code', 'focusMode', p.focus, p.onFocus, ICONS.focus)}
		</div>
	)
}
