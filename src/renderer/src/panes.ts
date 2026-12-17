/**
 * Moving between the window's panes with the keyboard (issue #218): the sidebar, the file list, the code and the side
 * panel, left to right, wrapping at the ends. Each pane is an element with `data-pane`, a name for screen readers and
 * tabIndex -1, so it can take focus and is announced by name. Hidden panes are skipped.
 */

/** Props that make an element a pane: spread them onto it. */
export function pane(name: string): { 'data-pane': string; 'aria-label': string; tabIndex: number } {
	return { 'data-pane': name, 'aria-label': name, tabIndex: -1 }
}

/** The index of the pane to move to from `at` (-1: focus is in none of them), wrapping at the ends. */
export function nextPane(count: number, at: number, dir: 1 | -1): number {
	if (count <= 0) return -1
	if (at < 0) return dir === 1 ? 0 : count - 1
	return (at + dir + count) % count
}

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' '])

/**
 * Where a scroll key should act when the browser would do nothing with it (issue #455): in the pane that has focus
 * itself (after a click on its text, or F6), in the code when nothing has focus, nowhere otherwise. Space with nothing
 * focused is left alone: it marks the open file as viewed.
 */
export function scrollKeyTarget(key: string, focus: 'none' | 'pane' | 'other'): 'pane' | 'code' | null {
	if (!SCROLL_KEYS.has(key) || focus === 'other') return null
	if (focus === 'pane') return 'pane'
	return key === ' ' ? null : 'code'
}

/**
 * Lets the usual keys scroll a pane. Chromium scrolls from the focused element outwards, and a pane wraps the part that
 * scrolls, so with focus on the pane the keys did nothing. Call on keydown: focus moves to the pane's scroller, and the
 * browser then scrolls it as it would any focused scroller.
 */
export function focusScroller(e: KeyboardEvent): void {
	const at = document.activeElement
	const none = !at || at === document.body
	const target = scrollKeyTarget(e.key, none ? 'none' : at.matches('[data-pane]') ? 'pane' : 'other')
	const from = target === 'code' ? document.querySelector('[data-pane="Code"]') : target ? at : null
	const scrolls = (el: Element): boolean => el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)
	if (!from || scrolls(from)) return
	// shortcut: the pane's first scroller, not the one under your last click; upgrade if a pane gets two main scrollers.
	const to = [...from.querySelectorAll<HTMLElement>('*')].find(scrolls)
	if (!to) return
	to.tabIndex = -1
	// The focus ring follows only when the pane was showing one (it was reached with F6), inside the edge like the pane's.
	to.style.outline = getComputedStyle(from).outlineStyle === 'none' ? 'none' : ''
	to.style.outlineOffset = '-2px'
	to.focus({ preventScroll: true })
}

/** Moves focus to the next or previous visible pane; false when there is none to move to. */
export function cyclePane(dir: 1 | -1): boolean {
	const panes = [...document.querySelectorAll<HTMLElement>('[data-pane]')].filter((el) => el.getClientRects().length > 0)
	const at = panes.findIndex((el) => el.contains(document.activeElement))
	const to = panes[nextPane(panes.length, at, dir)]
	if (!to) return false
	to.focus()
	return true
}
