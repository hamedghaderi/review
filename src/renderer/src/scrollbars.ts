/**
 * Review's scrollbars show while the pointer is over a pane or while it scrolls (issue #389). Hover is plain CSS; for
 * scrolling, this marks the scrolled element with `scrolling` until it has been still for a moment.
 */
const STILL_MS = 800

export function startScrollbars(): void {
	const timers = new WeakMap<Element, number>()
	document.addEventListener(
		'scroll',
		(e) => {
			const el = e.target
			if (!(el instanceof Element)) return
			el.classList.add('scrolling')
			window.clearTimeout(timers.get(el))
			timers.set(
				el,
				window.setTimeout(() => el.classList.remove('scrolling'), STILL_MS),
			)
		},
		{ capture: true, passive: true },
	)
}
