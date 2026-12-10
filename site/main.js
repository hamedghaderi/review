// Points the main download button at the installer for the visitor's system and marks that row in the list.
// Browsers can't always tell Apple silicon from Intel; Chromium can, others get Apple silicon (every Mac sold since 2023).
const LABELS = {
	'mac-arm64': 'Download for macOS',
	'mac-x64': 'Download for macOS (Intel)',
	windows: 'Download for Windows',
	linux: 'Download for Linux',
}

async function detect() {
	const uad = navigator.userAgentData
	const platform = (uad?.platform || navigator.platform || navigator.userAgent).toLowerCase()
	if (/iphone|ipad|android/.test(navigator.userAgent.toLowerCase())) return null
	if (platform.includes('mac')) {
		try {
			const { architecture } = (await uad?.getHighEntropyValues(['architecture'])) ?? {}
			if (architecture === 'x86') return 'mac-x64'
		} catch {}
		return 'mac-arm64'
	}
	if (platform.includes('win')) return 'windows'
	if (platform.includes('linux')) return 'linux'
	return null
}

detect().then((key) => {
	if (!key) return
	const row = document.querySelector(`.files li[data-platform="${key}"]`)
	const button = document.getElementById('primary-download')
	if (!row || !button) return
	row.classList.add('is-yours')
	button.href = row.querySelector('a').href
	button.textContent = LABELS[key]
})

// Motion: everything below is skipped when the visitor asks for reduced motion.
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
	document.documentElement.classList.add('motion')

	// Feature tiles slide in, one after another, as they come into view.
	const tiles = [...document.querySelectorAll('.reveal')]
	tiles.forEach((el, i) => el.style.setProperty('--d', `${(i % 3) * 90}ms`))
	const seen = new IntersectionObserver(
		(entries) => {
			for (const e of entries) {
				if (!e.isIntersecting) continue
				e.target.classList.add('is-in')
				seen.unobserve(e.target)
			}
		},
		{ rootMargin: '0px 0px -12% 0px' },
	)
	tiles.forEach((el) => seen.observe(el))

	// The story: scrolling through its tall section plays a review, step by step, while its content stays on screen.
	const story = document.querySelector('.story')
	if (story) {
		const steps = [...story.querySelectorAll('.story__steps li')]
		const lines = [...story.querySelectorAll('.ln')]
		const [you, ai] = ['.note--you', '.note--ai'].map((s) => story.querySelector(s))
		const typed = story.querySelector('.type')
		const full = typed.dataset.text
		const check = story.querySelector('.check')
		const mock = story.querySelector('.mock')
		const count = story.querySelector('.mock__count')
		const toast = story.querySelector('.mock__toast')
		const arrive = story.querySelector('.mock__arrive')
		const state = you.querySelector('.state')
		let last = ''
		const play = () => {
			const r = story.getBoundingClientRect()
			const p = Math.min(Math.max(-r.top / (r.height - innerHeight), 0), 1)
			const step = Math.min(Math.floor(p * 4), 3)
			const local = Math.min(p * 4 - step, 1) // progress through the current step, 0–1
			const key = `${step}:${local.toFixed(2)}`
			if (key === last) return
			last = key
			story.style.setProperty('--p', p.toFixed(3))
			story.dataset.step = String(step)
			steps.forEach((li, i) => {
				li.classList.toggle('is-on', i === step)
				li.classList.toggle('is-done', i < step)
			})
			// 1: the change arrives all at once (files, checks, threads), gathers into the one file that matters, and its
			// diff draws in, line by line.
			arrive.classList.toggle('is-in', step === 0 && local < 0.3)
			const shown = step > 0 ? lines.length : Math.ceil(Math.min(Math.max((local - 0.3) * 2.2, 0), 1) * lines.length)
			lines.forEach((l, i) => l.classList.toggle('is-in', i < shown))
			// 2: your comment opens and types itself.
			you.classList.toggle('is-in', step >= 1)
			const chars = step > 1 ? full.length : step === 1 ? Math.round(Math.min(local * 1.5, 1) * full.length) : 0
			typed.textContent = full.slice(0, chars)
			typed.classList.toggle('is-typing', step === 1 && chars < full.length)
			// 3: the AI finding arrives, then its double-check.
			ai.classList.toggle('is-in', step >= 2)
			check.classList.toggle('is-in', step > 2 || (step === 2 && local > 0.55))
			// 4: publishing: the pending count climbs and the comments say where they went.
			const sent = step < 3 ? 0 : local > 0.5 ? 2 : local > 0.25 ? 1 : 0
			count.textContent = String(sent)
			mock.classList.toggle('is-sent', sent > 0)
			toast.classList.toggle('is-in', step === 3 && local > 0.6)
			state.textContent = sent ? 'In your pending review' : 'Not posted'
		}
		let storyQueued = false
		addEventListener('scroll', () => storyQueued || ((storyQueued = true), requestAnimationFrame(() => ((storyQueued = false), play()))), {
			passive: true,
		})
		addEventListener('resize', play)
		play()
	}
}

// The hero's ceiling: a grid of lights seen from below, fading into the dark. Every few seconds a violet band sweeps
// through it, row by row, like a reviewer reading a diff, and leaves a few lights marked green, red or violet.
// Without motion it draws one still frame, mid-sweep.
{
	const canvas = document.querySelector('.ceiling')
	const ctx = canvas?.getContext('2d')
	const still = matchMedia('(prefers-reduced-motion: reduce)').matches
	const readLines = document.querySelector('[data-read="lines"]')
	const readFound = document.querySelector('[data-read="found"]')
	const COLS = 65
	const ROWS = 36
	const PERIOD = 8000 // ms: a sweep, then a rest in the dark
	const SWEEP = 5000
	const MARK = ['oklch(78% 0.15 155)', 'oklch(78% 0.15 155)', 'oklch(72% 0.17 288)', 'oklch(70% 0.18 25)'] // red = a finding
	const marks = new Map() // dot index → { color, born }
	let w = 0
	let h = 0
	let lines = 0
	let found = 0
	let lastRow = -1
	let lastPhase = 0
	let pointer = { x: 0, y: 0 }
	let eye = { x: 0, y: 0 }
	let visible = true
	let running = false

	const size = () => {
		const dpr = Math.min(devicePixelRatio || 1, 2)
		w = canvas.clientWidth
		h = canvas.clientHeight
		canvas.width = w * dpr
		canvas.height = h * dpr
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
	}

	const draw = (t) => {
		ctx.clearRect(0, 0, w, h)
		// The eye drifts a little toward the pointer, so the room seems to have depth.
		eye.x += (pointer.x - eye.x) * 0.04
		eye.y += (pointer.y - eye.y) * 0.04
		const cx = w * (0.5 + eye.x * 0.04)
		const horizon = h * (0.98 + eye.y * 0.03)
		const spread = Math.max(w, 700) * 0.62
		// The band moves down the screen at an even pace, so it doesn't rush through the near rows.
		const phase = t % PERIOD
		const band = phase < SWEEP ? (phase / SWEEP) * (horizon + 120) - 60 : -1e4
		if (phase < lastPhase) lastRow = -1
		lastPhase = phase
		if (band > 0 && band < horizon) {
			// A soft strip of light under the band, as wide as the ceiling is at that height.
			const half = spread * (1 - band / horizon)
			const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 50)
			g.addColorStop(0, 'oklch(72% 0.17 288 / 0.26)')
			g.addColorStop(1, 'oklch(72% 0.17 288 / 0)')
			ctx.save()
			ctx.translate(cx, band)
			ctx.scale(half / 50, 1)
			ctx.fillStyle = g
			ctx.fillRect(-50, -50, 100, 100)
			ctx.restore()
		}
		for (let r = 0; r < ROWS; r++) {
			const z = 1 + r * 0.26 // depth: row 0 is overhead, later rows recede toward the horizon
			const y = horizon - horizon / z
			if (r > lastRow && y < band) {
				// The band has just read this row.
				lastRow = r
				lines++
				for (let c = 0; c < COLS; c++) {
					if (Math.random() > 0.004) continue
					const color = MARK[Math.floor(Math.random() * MARK.length)]
					if (color === MARK[3]) found++
					marks.set(r * COLS + c, { color, born: t })
				}
				if (readLines) readLines.textContent = String(lines).padStart(4, '0')
				if (readFound) readFound.textContent = String(found).padStart(2, '0')
			}
			const fog = (1 - r / ROWS) ** 1.3
			const glow = Math.max(0, 1 - Math.abs(y - band) / 44)
			const s = Math.max(1.2, 3.6 / z)
			for (let c = 0; c < COLS; c++) {
				const x = cx + ((c - (COLS - 1) / 2) / ((COLS - 1) / 2)) * (spread / z)
				if (x < -4 || x > w + 4) continue
				const mark = marks.get(r * COLS + c)
				const age = mark ? (t - mark.born) / 6000 : 1
				if (mark && age >= 1) marks.delete(r * COLS + c)
				let d = s
				if (mark && age < 1) {
					ctx.globalAlpha = Math.max(0.15, fog * (1 - age))
					ctx.fillStyle = mark.color
					d = s * 1.8
				} else if (glow > 0) {
					ctx.globalAlpha = Math.min(1, 0.35 + glow)
					ctx.fillStyle = glow > 0.6 ? 'oklch(94% 0.05 288)' : 'oklch(74% 0.17 288)'
					d = s * (1 + glow * 0.8)
				} else {
					ctx.globalAlpha = 0.08 + 0.42 * fog
					ctx.fillStyle = 'oklch(90% 0.01 285)'
				}
				ctx.fillRect(x - d / 2, y - d / 2, d, d)
			}
		}
		ctx.globalAlpha = 1
	}

	const loop = (t) => {
		running = visible && !document.hidden
		if (!running) return
		draw(t)
		requestAnimationFrame(loop)
	}
	const start = () => running || ((running = true), requestAnimationFrame(loop))

	if (ctx) {
		size()
		addEventListener('resize', () => (size(), still && draw(SWEEP * 0.45)))
		if (still) draw(SWEEP * 0.45)
		else {
			const hero = canvas.closest('.hero')
			hero.addEventListener('pointermove', (e) => {
				pointer = { x: (e.clientX / innerWidth) * 2 - 1, y: (e.clientY / innerHeight) * 2 - 1 }
			})
			// Only animate while the hero is on screen and the tab is open.
			new IntersectionObserver(([e]) => {
				visible = e.isIntersecting
				if (visible) start()
			}).observe(hero)
			document.addEventListener('visibilitychange', () => !document.hidden && visible && start())
			start()
		}
	}
}
