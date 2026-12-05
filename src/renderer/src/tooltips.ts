/**
 * Review's own tooltips, for every `title` in the app. Electron's native ones on macOS often don't show again when the
 * pointer moves straight from one control to the next, so a control's shortcut seemed missing. While the pointer is over
 * an element with a title, the title is taken off (so the native tooltip stays away) and shown in one shared tip; it is
 * put back when the pointer leaves, so screen readers and React still see it.
 */
const DELAY_MS = 1000 // the pointer rests this long on each control before its tip
const GAP = 6
const CURSOR = 20 // below the pointer's tip, clear of the arrow

/** Where the tip goes: under the pointer, or over it when there is no room below; kept inside the window. */
export function placeTip(
	at: { x: number; y: number },
	tip: { width: number; height: number },
	view: { width: number; height: number },
): { left: number; top: number } {
	const left = Math.max(GAP, Math.min(view.width - tip.width - GAP, at.x - tip.width / 2))
	const below = at.y + CURSOR
	const top = below + tip.height <= view.height - GAP ? below : Math.max(GAP, at.y - GAP - tip.height)
	return { left, top }
}

export function startTooltips(): void {
	const tip = document.createElement('div')
	tip.className = 'app-tip'
	tip.setAttribute('aria-hidden', 'true') // the title itself stays the accessible description
	tip.hidden = true
	document.body.append(tip)

	// The element whose tip shows, and every titled element it sits in, each with its title taken off while the pointer
	// is there: one still on an outer element would bring up the native tooltip over this one.
	let current: Element | null = null
	const taken = new Map<Element, string>()
	let timer = 0
	const pointer = { x: 0, y: 0 }
	document.addEventListener(
		'mousemove',
		(e) => {
			pointer.x = e.clientX
			pointer.y = e.clientY
		},
		{ capture: true, passive: true },
	)
	// A title React sets while the pointer is there is taken over too.
	const watch = new MutationObserver((records) => {
		for (const r of records) {
			const n = r.target as Element
			const t = n.getAttribute('title')
			if (t == null) continue
			taken.set(n, t)
			n.removeAttribute('title')
			if (n !== current) continue
			if (!t.trim()) hide()
			else if (!tip.hidden) tip.textContent = t
		}
	})

	const show = (): void => {
		const text = current && taken.get(current)
		if (!current?.isConnected || !text?.trim()) return
		tip.textContent = text
		tip.hidden = false
		// At the pointer, as native tooltips are: a wide element's middle can be far from where you are.
		const p = placeTip(pointer, tip.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight })
		tip.style.left = `${p.left}px`
		tip.style.top = `${p.top}px`
	}
	const hide = (): void => {
		window.clearTimeout(timer)
		tip.hidden = true
	}
	const leave = (): void => {
		hide()
		watch.disconnect()
		// shortcut: if React drops a title while it is off, this puts the old one back until the next render sets it.
		for (const [n, t] of taken) if (!n.hasAttribute('title')) n.setAttribute('title', t)
		taken.clear()
		current = null
	}

	document.addEventListener(
		'mouseover',
		(e) => {
			const target = e.target instanceof Element ? e.target : null
			// Still inside the element: keep its tip, unless the pointer reached a titled element within it.
			if (current && target && current.contains(target)) {
				const inner = target.closest('[title]')
				if (!inner || !current.contains(inner)) return
			}
			leave()
			const el = target?.closest('[title]')
			if (!el?.getAttribute('title')?.trim()) return
			current = el
			for (let n: Element | null | undefined = el; n; n = n.parentElement?.closest('[title]')) {
				taken.set(n, n.getAttribute('title')!)
				n.removeAttribute('title')
				watch.observe(n, { attributes: true, attributeFilter: ['title'] })
			}
			timer = window.setTimeout(show, DELAY_MS)
		},
		true,
	)
	document.addEventListener('mouseout', (e) => !e.relatedTarget && leave(), true) // left the window
	for (const type of ['mousedown', 'keydown', 'wheel'] as const) document.addEventListener(type, hide, true)
	window.addEventListener('blur', leave)
}
