// The home page: theme switch, navigation, the download dialog, the install tabs and the sample review.
// Nothing here calls a network. The sample review lives in memory, and the dialog only links to GitHub Releases.
function byId(id) {
	return document.getElementById(id)
}
const root = document.documentElement
const theme = byId('theme')
const menu = byId('menu')
const resources = byId('resources')
const modal = byId('modal')
const modalContent = byId('modal-content')

function icon(name) {
	return '<svg aria-hidden="true" class="ico"><use href="#i-' + name + '"></use></svg>'
}
function escapeHtml(text) {
	const node = document.createElement('span')
	node.textContent = text
	return node.innerHTML
}

function setTheme(value) {
	root.dataset.theme = value
	theme.setAttribute('aria-label', 'Switch to ' + (value === 'dark' ? 'light' : 'dark') + ' mode')
}
function switchTheme() {
	setTheme(root.dataset.theme === 'dark' ? 'light' : 'dark')
}
function setMenu(open) {
	menu.setAttribute('aria-expanded', String(open))
	byId('navigation').classList.toggle('open', open)
	if (!open) resources.open = false
}
function toggleMenu() {
	setMenu(menu.getAttribute('aria-expanded') === 'false')
}
function dismissNavigation(event) {
	if (!resources.contains(event.target) || event.target.closest('a')) resources.open = false
	if (!event.target.closest('header') || event.target.closest('a, [data-pick]')) setMenu(false)
}
function handleEscape(event) {
	if (event.key !== 'Escape') return
	if (resources.open) {
		resources.open = false
		resources.querySelector('summary').focus()
	} else if (menu.getAttribute('aria-expanded') === 'true') {
		setMenu(false)
		menu.focus()
	}
}
theme.addEventListener('click', switchTheme)
menu.addEventListener('click', toggleMenu)
document.addEventListener('click', dismissNavigation)
document.addEventListener('keydown', handleEscape)

function showDialog(title, html) {
	byId('modal-title').textContent = title
	modalContent.innerHTML = html
	if (!modal.open) modal.showModal()
	else byId('close').focus()
}
function closeDialog() {
	modal.close()
}
function lightDismiss(event) {
	if (event.target !== modal) return
	const rect = modal.getBoundingClientRect()
	if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) modal.close()
}
byId('close').addEventListener('click', closeDialog)
modal.addEventListener('click', lightDismiss)

// Downloads. The installer links are in the page, so they work without this script; the dialog is built from them.
const PLATFORMS = {
	mac: { name: 'macOS', icon: 'Apple', description: 'Apple silicon or Intel' },
	windows: { name: 'Windows', icon: 'Windows', description: 'Windows 10 and 11' },
	linux: { name: 'Linux', icon: 'Terminal', description: 'Linux x64 · AppImage' },
}
const installers = Array.from(document.querySelectorAll('[data-platform]'))
// The visitor's installer: 'mac-arm64', 'mac-x64', 'windows' or 'linux'. Stays null on phones and when the browser doesn't say.
let detected = null

// Browsers can't always tell Apple silicon from Intel; Chromium can, others get Apple silicon (every Mac sold since 2023).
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
function osOf(key) {
	return key.split('-')[0]
}
// One system's installers, or every system's when `os` is null.
function showDownloads(os) {
	const groups = (os ? [os] : Object.keys(PLATFORMS))
		.map(function platformGroup(id) {
			const links = installers
				.filter((link) => osOf(link.dataset.platform) === id)
				.map(function downloadLink(link) {
					const yours = link.dataset.platform === detected ? '<span class="recommended">Recommended</span>' : ''
					return '<a class="package" href="' + link.href + '"><span>' + link.dataset.label + yours + '</span>' + icon('Download') + '</a>'
				})
				.join('')
			return '<section class="package-group"><h3>' + icon(PLATFORMS[id].icon) + PLATFORMS[id].name + '</h3>' + links + '</section>'
		})
		.join('')
	const all = os ? '<button data-pick="all" class="all">See all platforms</button>' : ''
	showDialog(
		'Download Review',
		'<p>Choose an installer from GitHub Releases. Git is required.</p>' +
			groups +
			all +
			'<p class="guide"><a href="#first-launch">First launch instructions</a> · <a href="https://github.com/hamedghaderi/review/releases">Release notes</a></p>',
	)
}
// A download button opens the chooser on the visitor's system when it is known; nothing downloads until they pick a file.
function handleDownload(event) {
	const trigger = event.target.closest('[data-os],[data-pick]')
	if (!trigger || !modal.showModal) return
	event.preventDefault()
	showDownloads(trigger.dataset.os || (detected && trigger.dataset.pick !== 'all' ? osOf(detected) : null))
}
function revealFirstLaunch(event) {
	if (!event.target.closest('a[href="#first-launch"]')) return
	if (modal.open) modal.close()
	byId('first-launch').open = true
}
// A link straight to #first-launch, from another page or typed into the address bar, opens the instructions too.
function openLinkedFirstLaunch() {
	if (location.hash === '#first-launch') byId('first-launch').open = true
}
document.addEventListener('click', handleDownload)
document.addEventListener('click', revealFirstLaunch)
addEventListener('hashchange', openLinkedFirstLaunch)
openLinkedFirstLaunch()

const installTabs = Array.from(document.querySelectorAll('.install-tabs button'))
const instruction = byId('instruction')
const brewMarkup = instruction.innerHTML
let messageTimeout
function chooseTab(button) {
	for (const tab of installTabs) {
		tab.setAttribute('aria-selected', String(tab === button))
		tab.tabIndex = tab === button ? 0 : -1
	}
	instruction.setAttribute('aria-labelledby', button.id)
	byId('copied').textContent = ''
	const os = button.id.replace('tab-', '')
	const platform = PLATFORMS[os]
	instruction.innerHTML = platform
		? '<span>' + platform.description + '</span><button data-os="' + os + '">Get ' + platform.name + ' build</button>'
		: brewMarkup
}
function navigateTabs(event) {
	const index = installTabs.indexOf(event.currentTarget)
	const next = {
		ArrowRight: (index + 1) % installTabs.length,
		ArrowLeft: (index + installTabs.length - 1) % installTabs.length,
		Home: 0,
		End: installTabs.length - 1,
	}[event.key]
	if (next === undefined) return
	event.preventDefault()
	installTabs[next].focus()
	chooseTab(installTabs[next])
}
async function copyCommand(event) {
	const button = event.target.closest('#copy')
	if (!button) return
	const command = instruction.querySelector('code').lastChild
	try {
		await navigator.clipboard.writeText(command.textContent.trim())
		button.innerHTML = '<span class="copied">' + icon('Check') + '</span>'
		byId('copied').textContent = 'Copied command'
		button.title = 'Copied'
		clearTimeout(messageTimeout)
		messageTimeout = setTimeout(function resetCopy() {
			button.innerHTML = icon('Copy')
			button.title = 'Copy command'
			byId('copied').textContent = ''
		}, 1800)
	} catch {
		// No clipboard access: select the command so the visitor can copy it themselves.
		const range = document.createRange()
		range.selectNodeContents(command)
		const selection = window.getSelection()
		selection.removeAllRanges()
		selection.addRange(range)
		button.title = 'Command selected. Copy it with your keyboard.'
		byId('copied').textContent = button.title
	}
}
for (const tab of installTabs) {
	tab.addEventListener('click', () => chooseTab(tab))
	tab.addEventListener('keydown', navigateTabs)
}
instruction.addEventListener('click', copyCommand)
// Homebrew is the first tab; a Windows or Linux visitor starts on their own.
detect().then(function recommend(key) {
	detected = key
	if (key && osOf(key) !== 'mac') chooseTab(byId('tab-' + key))
})

// The sample review: made-up files and comments, kept in this tab's memory only.
const files = [
	{
		name: 'cart.ts',
		path: 'src/cart.ts',
		start: 17,
		lines: [
			' export function total(items: Item[]) {',
			'   const subtotal = items.reduce(',
			'     (sum, item) => sum + item.price, 0',
			'   )',
			'-  return subtotal',
			'+  const fee = subtotal > 50 ? 0 : 5',
			'+  return subtotal + fee',
			' }',
		],
	},
	{
		name: 'item.ts',
		path: 'src/item.ts',
		start: 5,
		lines: [' export type Item = {', '   id: string', '   price: number', '+  quantity: number', ' }'],
	},
	{
		name: 'cart.test.ts',
		path: 'tests/cart.test.ts',
		start: 31,
		lines: [
			" test('shipping fee', () => {",
			'   const mug = {',
			"     id: 'mug',",
			'     price: 20,',
			'+    quantity: 1,',
			'   }',
			'-  expect(total([mug])).toBe(20)',
			'+  expect(total([mug])).toBe(25)',
			' })',
		],
	},
]
const firstComment = { file: 0, line: 5, body: 'Does free shipping start at €50? If so, use >= so an order of exactly €50 qualifies.' }
const finding = {
	file: 0,
	line: 2,
	body: 'The subtotal ignores quantity. Two €20 mugs still count as €20. Multiply the price by item.quantity before adding it.',
}
let comments = [firstComment]
let active = 0
let panel = 'comments'
let editing = null
const drafts = new Map()

function syntax(text) {
	return text
		.split(/('[^']*'|\b(?:export|function|const|return|type|Item|number|string|\d+)\b)/g)
		.map(function token(value, index) {
			if (index % 2 === 0) return escapeHtml(value)
			const style = /^\d/.test(value)
				? 'number'
				: /^(Item|number|string)$/.test(value)
					? 'type'
					: value.startsWith("'")
						? 'string'
						: 'keyword'
			return '<span class="' + style + '">' + escapeHtml(value) + '</span>'
		})
		.join('')
}
function lineNumber(file, index) {
	const { start, lines } = files[file]
	const omit = lines[index][0] === '-' ? '+' : '-'
	return start + lines.slice(0, index).filter((line) => line[0] !== omit).length
}
function titleFor(note) {
	return (
		files[note.file].name +
		' · ' +
		(files[note.file].lines[note.line][0] === '-' ? 'old ' : '') +
		'line ' +
		lineNumber(note.file, note.line)
	)
}
function renderFiles() {
	byId('files').innerHTML = files
		.map(function fileButton(file, index) {
			const count = comments.filter((note) => note.file === index).length
			const detail = count ? '<span class="badge">' + count + '</span>' : ''
			return (
				'<button data-file="' +
				index +
				'" aria-pressed="' +
				(index === active) +
				'"><span class="ts">TS</span>' +
				file.name +
				detail +
				'</button>'
			)
		})
		.join('')
}
function composer(index) {
	return (
		'<form id="composer"><label for="draft">Comment on line ' +
		lineNumber(active, index) +
		'</label><textarea id="draft" placeholder="Write a comment…" required maxlength="1000" rows="2"></textarea><div><button type="button" id="cancel">Cancel</button><button type="submit" class="btn primary">Add comment</button></div></form>'
	)
}
function renderDiff() {
	const file = files[active]
	function count(mark) {
		return file.lines.filter((line) => line[0] === mark).length
	}
	byId('filepath').textContent = file.path
	byId('counts').innerHTML = '<span>+' + count('+') + '</span><span>−' + count('-') + '</span>'
	byId('code').innerHTML = file.lines
		.map(function lineMarkup(line, index) {
			const mark = line[0]
			const style = { '+': 'add', '-': 'remove' }[mark] || ''
			const number = lineNumber(active, index)
			const label = 'Comment on ' + (mark === '-' ? 'old ' : '') + 'line ' + number
			const row =
				'<div class="line ' +
				style +
				'" id="line-' +
				index +
				'"><button aria-label="' +
				label +
				'" title="' +
				label +
				'" data-line="' +
				index +
				'">' +
				number +
				'</button><span class="mark">' +
				mark +
				'</span><code>' +
				syntax(line.slice(1)) +
				'</code></div>'
			const discussion = panel === 'comments' ? comments : [finding]
			const notes = discussion
				.filter((note) => note.file === active && note.line === index)
				.map(function annotation(note) {
					const user = note === finding ? icon('Sparkles') + 'Sample AI finding' : icon('MessageSquare') + 'You · Draft'
					// What a visitor typed goes in as text, never as markup.
					return '<div class="annotation"><strong>' + user + '</strong><p>' + escapeHtml(note.body) + '</p></div>'
				})
				.join('')
			return row + notes + (index === editing ? composer(index) : '')
		})
		.join('')
}
function renderPanel() {
	byId('comments').querySelector('span').textContent = comments.length
	byId('comments').setAttribute('aria-pressed', String(panel === 'comments'))
	byId('findings').setAttribute('aria-pressed', String(panel === 'findings'))
	const notes = panel === 'comments' ? comments : [finding]
	byId('threads').innerHTML = notes
		.map(function thread(note) {
			return (
				'<button data-jump="' +
				note.file +
				',' +
				note.line +
				'"><strong>' +
				titleFor(note) +
				'</strong><span>' +
				escapeHtml(note.body) +
				'</span></button>'
			)
		})
		.join('')
}
function renderDemo() {
	renderFiles()
	renderDiff()
	renderPanel()
}
function highlightLine(index) {
	const line = byId('line-' + index)
	line.classList.add('target')
	line.scrollIntoView({ block: 'nearest' })
	setTimeout(() => line.classList.remove('target'), 1600)
}
function draftKey() {
	return active + ':' + editing
}
function selectFile(event) {
	const button = event.target.closest('[data-file]')
	if (!button) return
	active = Number(button.dataset.file)
	editing = null
	renderDemo()
	byId('files').querySelector('[aria-pressed=true]').focus({ preventScroll: true })
}
function navigateThread(event) {
	const button = event.target.closest('[data-jump]')
	if (!button) return
	const [file, line] = button.dataset.jump.split(',').map(Number)
	active = file
	editing = null
	renderDemo()
	highlightLine(line)
}
function changePanel(tab) {
	editing = null
	panel = tab
	if (tab === 'findings') active = finding.file
	renderDemo()
}
function startComment(event) {
	if (event.target.closest('#cancel')) {
		const previous = editing
		drafts.delete(draftKey())
		editing = null
		renderDiff()
		byId('line-' + previous)
			.querySelector('button')
			.focus()
		return
	}
	const button = event.target.closest('[data-line]')
	if (!button) return
	editing = Number(button.dataset.line)
	renderDiff()
	byId('draft').value = drafts.get(draftKey()) || ''
	byId('draft').focus()
}
function saveDraft(event) {
	drafts.set(draftKey(), event.target.value)
	event.target.setCustomValidity('')
}
function addComment(event) {
	event.preventDefault()
	const draft = byId('draft')
	if (!draft.value.trim()) {
		draft.setCustomValidity('Write a comment before adding it.')
		draft.reportValidity()
		return
	}
	comments.push({ file: active, line: editing, body: draft.value.trim() })
	const line = editing
	drafts.delete(draftKey())
	editing = null
	panel = 'comments'
	renderDemo()
	highlightLine(line)
}
function previewComments() {
	const list = comments
		.map(function item(note) {
			return '<div class="review-comment"><strong>' + titleFor(note) + '</strong><p>' + escapeHtml(note.body) + '</p></div>'
		})
		.join('')
	showDialog(
		'Review preview',
		'<p>Update cart totals · Sample PR #42</p>' +
			list +
			'<p class="guide">In Review, you can send drafts to a pending GitHub review. This demo never posts to GitHub.</p>',
	)
}
function resetDemo() {
	comments = [firstComment]
	active = 0
	editing = null
	drafts.clear()
	panel = 'comments'
	renderDemo()
	byId('reset').textContent = 'Reset done'
	setTimeout(function restore() {
		byId('reset').innerHTML = icon('RotateCcw') + 'Reset'
	}, 1400)
}
byId('files').addEventListener('click', selectFile)
byId('threads').addEventListener('click', navigateThread)
byId('comments').addEventListener('click', () => changePanel('comments'))
byId('findings').addEventListener('click', () => changePanel('findings'))
byId('code').addEventListener('click', startComment)
byId('code').addEventListener('input', saveDraft)
byId('code').addEventListener('submit', addComment)
byId('preview').addEventListener('click', previewComments)
byId('reset').addEventListener('click', resetDemo)
renderDemo()
