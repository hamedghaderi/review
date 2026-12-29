import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Disagreement } from './Disagreement.tsx'
import type {
	FileReach,
	Anchor,
	BotThreadCheck,
	ChangedFile,
	CodeQuestion,
	CommentDraft,
	Comparison,
	DiscussionThread,
	FileLinesResult,
	Finding,
	MyLastReview,
	PatchResult,
	ReviewComment,
	Side,
} from '../../shared/types.ts'
import { CommentCard, Composer, DraftStub, QuestionCard, type PostedState } from './Comment.tsx'
import { FindingAskSection } from './FindingAsk.tsx'
import { ThreadCard, type DraftFn, type ReplyFn } from './Discussion.tsx'
import type { SuggestHandlers } from './suggestions.ts'
import { reachFact, useSymbolLinks, isMod, type SymbolRequest } from './SymbolNav.tsx'
import { describeHiddenChars, hiddenInHunks } from '../../shared/hiddenChars.ts'
import { CodeText } from './CodeText.tsx'
import { scrollBehavior } from './motion.ts'
import { languageFor, sideLines } from './syntax.ts'
import { useSyntax } from './useSyntax.ts'
import { folderParts } from './tree.ts'
import { keyLabel } from './keymap.ts'
import {
	anchorRow,
	buildRows,
	computeGaps,
	excerpt,
	jumpContext,
	lineNo,
	linesToReveal,
	normalizeSpan,
	rangeLabel,
	snippet,
	snippetLabel,
	searchLines,
	type Range,
	type Row,
} from './diffModel.ts'
import { FindBar } from './FindBar.tsx'
import { countLabel, findMatches, firstFrom, scrollToRange, textRanges } from './findInFile.ts'
import { isKey } from './keymap.ts'
import { announce } from './announce.ts'
import { changedLines, isMarkdownPath } from './markdownBlocks.ts'
import { MarkdownSwitch, RenderedMarkdown, useMarkdownView } from './RenderedMarkdown.tsx'

const SQUEEZE_AT = 24 // px scrolled before the file header squeezes

const EXPAND_STEP = 20
const FIND = 'code-find'
const FIND_CURRENT = 'code-find-current'
const FIND_CONTEXT = 3 // unchanged lines opened on each side of a match found in collapsed lines

// What you last looked for. Each file gets its own view, so this is what ⌘F starts with in the next file.
let lastFind = { query: '', matchCase: false }

export interface RevealRequest {
	fileKey: string
	itemId: string | null
	anchor: Anchor | null
	nonce: number
	mark?: boolean // a go-to-definition target: the line is marked until the next reveal
	scrollTop?: number // back and forward: restores this scroll position instead
}

interface Props {
	comparison: Comparison
	file: ChangedFile
	viewed: boolean
	comments: Array<ReviewComment>
	drafts: Array<CommentDraft>
	activeDraftId: string | null
	reveal: RevealRequest | null
	highlight: Anchor | null // an AI finding's source range, shown while the finding is selected
	threads: Array<DiscussionThread> // this file's existing GitHub threads (PR reviews)
	published: ReadonlyMap<string, PostedState> // comment id → its state on GitHub (PR reviews only)
	questions: Array<CodeQuestion> // your questions to the AI about this file's code
	asking: ReadonlySet<string> // question ids waiting for an answer, plus "new" while a first question is sent
	askDisabled: string | null // why a question can't be sent now
	askModel: string | null // the model that answers, shown on the button
	askModelPicker: React.ReactNode // picks that model
	onAskCode(anchor: Anchor, text: string, questionId: string | null): Promise<string | null>
	onDeleteQuestion(id: string): void
	discussed(anchor: Anchor, commentId: string | null): Array<DiscussionThread>
	onToggleViewed?(): void // absent: no Viewed checkbox (a commit's view, where only part of the file's change shows)
	// Where the file sits in the Changed files list, and the next one there (issue #371); absent in a commit's view.
	place?: { index: number; total: number; next: string | null; onNext(): void }
	refuseAnchor?(anchor: Anchor): string | null // why a comment can't go on these lines, shown instead of starting it
	onStartDraft(anchor: Anchor): void
	onUpdateDraft(id: string, patch: { body?: string; anchor?: Anchor }): void
	onActivateDraft(id: string | null): void
	onSubmitDraft(id: string): void
	onDiscardDraft(id: string): void
	onEditComment(id: string): void
	onDeleteComment(id: string): void
	onShowFinding?(findingId: string): void // opens the finding a comment was made from in the Findings tab
	findingFor?(
		findingId: string,
	): { finding: Finding; disabled: string | null; who: (memberId: string | null, model: string) => string } | null // that finding, for Ask AI in the card
	onAskFinding?(finding: Finding, question: string): Promise<string | null> // returns why it failed, or null
	onReply?: ReplyFn // reply to / resolve a GitHub thread (PR reviews)
	suggest?: SuggestHandlers // replies the latest run suggests, offered in their threads (issue #373)
	onDraftReply?: DraftFn // an AI draft of your reply in a GitHub thread
	mine?: MyLastReview | null // your last review on the PR, to mark the replies since
	botChecks?: ReadonlyMap<string, BotThreadCheck> // the newest run's checks of bot threads, by thread id
	onLookup(r: SymbolRequest): void // ⌘/Ctrl-click on a name
	// What the file reaches outside itself: null while searching and when it reaches nothing; absent in a commit's view.
	reach?: FileReach | null
	reachOpen?: boolean
	onReach?(at: { x: number; y: number } | null): void // opens the list there, or closes it
	placeRef: React.RefObject<(() => number) | null> // reads the scroll position, for back and forward
}

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'done'; value: T }

type Item =
	| { kind: 'comment'; c: ReviewComment }
	| { kind: 'draft'; d: CommentDraft }
	| { kind: 'thread'; t: DiscussionThread }
	| { kind: 'question'; q: CodeQuestion }

export function DiffView(p: Props) {
	const { comparison, file } = p
	const [patch, setPatch] = useState<Load<PatchResult>>({ state: 'loading' })
	const [force, setForce] = useState(false)
	const [lines, setLines] = useState<FileLinesResult | null>(null)
	const [linesError, setLinesError] = useState<string | null>(null)
	const [revealed, setRevealed] = useState<Set<number>>(() => new Set())
	const [pivot, setPivot] = useState<number | null>(null)
	const [extending, setExtending] = useState(false)
	// The comment or draft whose Ask AI is open, in its own card; nonce: focus the box again on each click.
	const [askOpen, setAskOpen] = useState<{ id: string; nonce: number } | null>(null)
	// A comment made from a finding the reviewers still disagree about shows both sides, privately (issue #403).
	// So does one that repeats an earlier thread with nothing new, by its own reviewer's answer.
	const heldFor = (findingId: string | null): { label: string; why: string; body: React.ReactNode } | undefined => {
		const hit = findingId && p.findingFor ? p.findingFor(findingId) : null
		const d = hit?.finding.debate
		if (d && d.outcome === 'split')
			return {
				label: 'Reviewers disagree',
				why: 'The reviewers disagreed about this finding. Read both sides below before you publish.',
				body: <Disagreement d={d} who={hit.who} private />,
			}
		if (hit?.finding.repeat?.outcome === 'nothing-new')
			return {
				label: 'Repeats this thread',
				why: 'Its reviewer says this repeats the thread and nothing changed since. Decide before you publish.',
				body: (
					<p className="repeat-note small">
						<b>Repeats this thread · your call.</b> Asked afterwards, its reviewer said this is the same point and nothing changed since the
						answer. Delete it if that answer settled it. <span className="muted">Only you see this.</span>
					</p>
				),
			}
		return undefined
	}
	const askAbout = (itemId: string, findingId: string | null): { onAskAi?(): void; asking?: React.ReactNode } => {
		const hit = findingId && p.findingFor ? p.findingFor(findingId) : null
		if (!hit || !p.onAskFinding) return {}
		const open = askOpen?.id === itemId ? askOpen : null
		return {
			onAskAi: () => setAskOpen(open ? null : { id: itemId, nonce: Date.now() }),
			asking: open && (
				<FindingAskSection
					finding={hit.finding}
					focus={open.nonce}
					disabled={hit.disabled}
					modelPicker={p.askModelPicker}
					onAsk={(q) => p.onAskFinding!(hit.finding, q)}
					onClose={() => setAskOpen(null)}
					onShowFinding={p.onShowFinding ? () => p.onShowFinding!(hit.finding.id) : undefined}
				/>
			),
		}
	}
	const [notice, setNotice] = useState<string | null>(null)
	const [blockIdx, setBlockIdx] = useState(-1)
	const [toFileComposer, setToFileComposer] = useState(0)
	const [find, setFind] = useState<{ query: string; matchCase: boolean } | null>(null) // null: the find bar is closed
	const [findFocus, setFindFocus] = useState(0)
	const [cur, setCur] = useState<{ key: string; start: number } | null>(null) // the current match
	const scrollToCur = useRef(false)
	const findReturn = useRef<Element | null>(null)
	const scroller = useRef<HTMLDivElement>(null)
	// Scrolled into the code: the file header squeezes to one line, leaving more room for the code.
	const [squeezed, setSqueezed] = useState(false)
	p.placeRef.current = () => scroller.current?.scrollTop ?? 0
	// Removed lines are looked up at the base commit, everything else at the head commit.
	useSymbolLinks(
		scroller,
		(el) => {
			const rowEl = el.closest('.row.line')
			const side: Side = rowEl?.classList.contains('del') ? 'old' : 'new'
			const row = rows[Number(rowEl?.getAttribute('data-row'))]
			return { side, path: side === 'old' ? file.oldPath : file.newPath, line: row ? lineNo(row, side) : null }
		},
		p.onLookup,
	)

	useEffect(() => {
		let live = true
		setPatch({ state: 'loading' })
		setLinesError(null)
		void window.review.loadPatch(comparison.id, file.key, force).then((r) => {
			if (!live) return
			setPatch(r.ok ? { state: 'done', value: r.value } : { state: 'error', message: r.error.message })
			if (r.ok && r.value.kind === 'text' && file.oldPath && file.newPath) {
				void window.review.loadFileLines(comparison.id, file.key).then((l) => {
					if (!live) return
					setLines(l.ok ? l.value : null)
					setLinesError(l.ok ? null : l.error.message)
				})
			}
		})
		return () => {
			live = false
		}
	}, [comparison.id, file.key, file.oldPath, file.newPath, force])

	const hunks = patch.state === 'done' && patch.value.kind === 'text' ? patch.value.hunks : null
	const fileLines = lines?.kind === 'text' ? lines.lines : null
	// Only files with both versions have unchanged lines to expand; added/deleted files are a single full hunk.
	const gaps = useMemo(
		() => (hunks && file.oldPath && file.newPath ? computeGaps(hunks, fileLines ? fileLines.length : null) : null),
		[hunks, fileLines, file],
	)

	// Lines of stored anchors that fall in collapsed context are always shown, so comments render at their source lines.
	const shown = useMemo(() => {
		if (!gaps || !fileLines) return revealed
		const s = new Set(revealed)
		// A line you jumped to opens with what it opens, not alone (issue #244).
		const ja = p.reveal?.mark && p.reveal.fileKey === file.key ? p.reveal.anchor : null
		const jr = ja?.side && ja.startLine ? jumpContext(gaps, fileLines, ja.side, ja.startLine) : null
		const jump = jr && { side: jr.side, startLine: jr.start, endLine: jr.end }
		const ranges: Array<{ side: Side | null; startLine: number | null; endLine: number | null }> = [
			...p.comments.map((c) => c.anchor),
			...p.drafts.map((d) => d.anchor),
			...(p.highlight ? [p.highlight] : []),
			...(jump ? [jump] : []),
			...p.threads.flatMap((t) => (t.placed ? [{ side: t.side, ...t.placed }] : [])),
		]
		for (const a of ranges) {
			if (a.side && a.startLine && a.endLine)
				for (const n of linesToReveal(gaps, { side: a.side, start: a.startLine, end: a.endLine }, fileLines.length)) s.add(n)
		}
		return s
	}, [gaps, fileLines, p.comments, p.drafts, p.highlight, p.threads, p.reveal, file.key, revealed])

	const { rows, blocks } = useMemo(
		() => (hunks ? buildRows(hunks, gaps, shown, fileLines) : { rows: [] as Array<Row>, blocks: [] }),
		[hunks, gaps, shown, fileLines],
	)
	// Each version is coloured whole, so a line inside a multi-line string or comment is coloured as one (issue #237).
	const sides = useMemo(() => (hunks ? sideLines(hunks, fileLines) : null), [hunks, fileLines])
	const oldTokens = useSyntax(file.oldPath, sides && sides.old)
	// A Markdown file can be shown rendered (issue #258): the whole new file, or a deleted one as it was.
	const markdown = isMarkdownPath(file.newPath ?? file.oldPath)
	const mdView = useMarkdownView()
	const rendered = markdown && mdView.view === 'rendered'
	const mdText = useMemo(() => {
		if (!rendered || !hunks || !sides) return null
		if (!file.newPath) return sides.old.join('\n')
		return file.oldPath && !fileLines ? null : sides.new.join('\n') // an edited file needs its whole new version
	}, [rendered, hunks, sides, file.newPath, file.oldPath, fileLines])
	// Only an edited file marks what changed: in a new file every block would be marked.
	const mdChanges = useMemo(() => (rendered && hunks && file.oldPath && file.newPath ? changedLines(hunks) : null), [rendered, hunks, file])
	const [sourceJump, setSourceJump] = useState<{ line: number; nonce: number } | null>(null)
	const newTokens = useSyntax(file.newPath, sides && sides.new)
	// Added lines whose characters change how the code looks (issue #223). Marks that are normal in some text don't count.
	const hidden = useMemo(
		() => (hunks ? hiddenInHunks(file.key, file.newPath ?? file.key, hunks).filter((l) => l.found.some((h) => h.warn)) : []),
		[hunks, file.key, file.newPath],
	)

	// Find in file (issue #241): every line is searched, collapsed ones too, and the one you land on is opened.
	const findOpen = find !== null
	const searchable = useMemo(() => (findOpen && hunks ? searchLines(hunks, gaps, fileLines) : []), [findOpen, hunks, gaps, fileLines])
	const order = useMemo(() => new Map(searchable.map((l, i) => [l.key, i])), [searchable])
	const found = useMemo(
		() => (find ? findMatches(searchable, find.query, find.matchCase) : { matches: [], capped: false }),
		[searchable, find],
	)
	const curIdx = cur ? found.matches.findIndex((x) => x.key === cur.key && x.start === cur.start) : -1
	const rowAt = useMemo(() => new Map(rows.map((r, i) => [r.key, i])), [rows])

	useEffect(() => {
		if (find) lastFind = find
	}, [find])

	// The searched line at the top of the view, so a new search starts where you are reading, as a browser's does.
	const topLine = (): number => {
		const sc = scroller.current
		if (!sc) return 0
		const top = sc.getBoundingClientRect().top
		const els = sc.querySelectorAll<HTMLElement>('[data-row]')
		let lo = 0
		let hi = els.length
		while (lo < hi) {
			const mid = (lo + hi) >> 1
			if (els[mid].getBoundingClientRect().bottom <= top) lo = mid + 1
			else hi = mid
		}
		const row = els[lo] ? rows[Number(els[lo].getAttribute('data-row'))] : undefined
		return row ? (order.get(row.key) ?? 0) : searchable.length
	}

	const goTo = (i: number): void => {
		const hit = found.matches[i]
		setCur(hit ? { key: hit.key, start: hit.start } : null)
		scrollToCur.current = !!hit
	}

	// A new query, or the case switch, keeps the current match while it still matches; else the next one from the view.
	useEffect(() => {
		if (find && curIdx < 0) goTo(firstFrom(found.matches, order, topLine()))
	}, [found]) // eslint-disable-line react-hooks/exhaustive-deps

	const step = (dir: 1 | -1): void => {
		const n = found.matches.length
		if (!n) return
		const from = firstFrom(found.matches, order, topLine())
		const i = curIdx >= 0 ? (curIdx + dir + n) % n : dir === 1 ? from : (from - 1 + n) % n
		goTo(i)
		announce(countLabel(i, n, found.capped), 'result')
	}

	// A match in collapsed lines opens them, with a few lines around it. They stay open after the bar is closed.
	useEffect(() => {
		const hit = curIdx >= 0 ? found.matches[curIdx] : null
		if (!hit || hit.gapLine === null || !fileLines || shown.has(hit.gapLine)) return
		const at = hit.gapLine
		setRevealed((s) => {
			const n = new Set(s)
			for (let i = Math.max(1, at - FIND_CONTEXT); i <= Math.min(fileLines.length, at + FIND_CONTEXT); i++) n.add(i)
			return n
		})
	}, [cur, found]) // eslint-disable-line react-hooks/exhaustive-deps

	// Paint the matches on the lines that are shown, and bring the current one into view once its line is there. The
	// ranges are rebuilt when the code's spans change (syntax colours arrive after the text).
	useLayoutEffect(() => {
		const sc = scroller.current
		const ms = found.matches
		if (!sc || !ms.length) return
		const els = new Map<number, Element>()
		for (const el of sc.querySelectorAll('[data-row]')) els.set(Number(el.getAttribute('data-row')), el)
		const all: Array<AbstractRange> = []
		let current: globalThis.Range | null = null
		for (let i = 0; i < ms.length;) {
			let j = i
			while (j < ms.length && ms[j].key === ms[i].key) j++
			const r = rowAt.get(ms[i].key)
			const code = r === undefined ? null : els.get(r)?.querySelector('.code')
			if (code) {
				const got = textRanges(code, ms.slice(i, j))
				all.push(...got)
				if (curIdx >= i && curIdx < j) current = got[curIdx - i] ?? null
			}
			i = j
		}
		CSS.highlights.set(FIND, new Highlight(...all))
		if (current) {
			const h = new Highlight(current)
			h.priority = 1
			CSS.highlights.set(FIND_CURRENT, h)
			if (scrollToCur.current) {
				scrollToCur.current = false
				const ln = sc.querySelector('.line .ln + .ln')
				scrollToRange(sc, current, ln ? ln.getBoundingClientRect().right - sc.getBoundingClientRect().left : 0)
			}
		}
		return () => {
			CSS.highlights.delete(FIND)
			CSS.highlights.delete(FIND_CURRENT)
		}
	}, [found, cur, curIdx, rowAt, oldTokens, newTokens])

	const openFind = (): void => {
		if (rendered) mdView.show('source') // find searches the source
		if (!find) {
			findReturn.current = document.activeElement
			setFind({ ...lastFind })
		}
		setFindFocus((n) => n + 1)
	}
	const closeFind = (): void => {
		setFind(null)
		setCur(null)
		const back = findReturn.current
		if (back instanceof HTMLElement && back.isConnected && back !== document.body) back.focus({ preventScroll: true })
	}

	// ⌘F/Ctrl+F opens the bar (or puts you back in it) wherever focus is, even while typing; the step shortcuts work
	// while it is open. Only the code on screen answers: a view hidden behind another doesn't.
	const findKeys = useRef<(e: KeyboardEvent) => void>(() => {})
	findKeys.current = (e) => {
		if (e.defaultPrevented || document.querySelector('.modal, .palette')) return
		if (!scroller.current || scroller.current.getClientRects().length === 0) return
		const run = (f: () => void): void => {
			e.preventDefault()
			f()
		}
		if (isKey(e, 'findInFile')) run(openFind)
		else if (find && isKey(e, 'findNext')) run(() => step(1))
		else if (find && isKey(e, 'findPrev')) run(() => step(-1))
	}
	useEffect(() => {
		const on = (e: KeyboardEvent): void => findKeys.current(e)
		window.addEventListener('keydown', on)
		return () => window.removeEventListener('keydown', on)
	}, [])

	const activeDraft = p.drafts.find((d) => d.id === p.activeDraftId) ?? null
	const activeRange: Range | null =
		activeDraft?.anchor.side && activeDraft.anchor.startLine && activeDraft.anchor.endLine
			? { side: activeDraft.anchor.side, start: activeDraft.anchor.startLine, end: activeDraft.anchor.endLine }
			: null

	// Attach comments and drafts to the last rendered row of their range. Unplaceable ones are listed above the diff.
	const { byRow, fileLevel, unplaced, elsewhere } = useMemo(() => {
		const byRow = new Map<number, Array<Item>>()
		const fileLevel: Array<Item> = []
		const unplaced: Array<Item> = []
		const elsewhere: Array<Item> = [] // GitHub threads that can't be shown at a line of this snapshot
		// GitHub threads come first, so a comment sits below the discussion it may be answering. A thread your comment was
		// published as is shown on that comment instead, not twice.
		const mine = new Set([...p.published.values()].flatMap((s) => (s.thread ? [s.thread.id] : [])))
		for (const t of p.threads) {
			if (mine.has(t.id)) continue
			const at = t.placed
			if (!at) elsewhere.push({ kind: 'thread', t })
			else if (at.startLine === null || at.endLine === null || !t.side) fileLevel.push({ kind: 'thread', t })
			else {
				const i = anchorRow(rows, { side: t.side, start: at.startLine, end: at.endLine })
				if (i === null) elsewhere.push({ kind: 'thread', t })
				else byRow.set(i, [...(byRow.get(i) ?? []), { kind: 'thread', t }])
			}
		}
		const items: Array<Item> = [
			// A reply that its GitHub thread already shows is read there, not twice (issue #373).
			...p.comments.filter((c) => !p.published.get(c.id)?.inThread).map((c): Item => ({ kind: 'comment', c })),
			...p.questions.map((q): Item => ({ kind: 'question', q })),
			...p.drafts.filter((d) => d.commentId === null || d.id === p.activeDraftId).map((d): Item => ({ kind: 'draft', d })),
		]
		for (const it of items) {
			if (it.kind === 'thread') continue
			const a = it.kind === 'comment' ? it.c.anchor : it.kind === 'question' ? it.q.anchor : it.d.anchor
			if (!a.side || !a.startLine || !a.endLine) {
				fileLevel.push(it)
				continue
			}
			const i = anchorRow(rows, { side: a.side, start: a.startLine, end: a.endLine })
			if (i === null) unplaced.push(it)
			else byRow.set(i, [...(byRow.get(i) ?? []), it])
		}
		return { byRow, fileLevel, unplaced, elsewhere }
	}, [rows, p.comments, p.drafts, p.activeDraftId, p.threads, p.published, p.questions])

	const commentedLines = useMemo(() => {
		const s = new Set<string>()
		for (const c of p.comments) {
			const a = c.anchor
			if (a.side && a.startLine && a.endLine)
				for (let n = a.startLine; n <= a.endLine && n - a.startLine < 5000; n++) s.add(`${a.side}${n}`)
		}
		return s
	}, [p.comments])

	// Scroll to a requested anchor once its rows are rendered.
	const handled = useRef(0)
	useLayoutEffect(() => {
		const r = p.reveal
		if (!r || r.fileKey !== file.key || handled.current === r.nonce || patch.state !== 'done') return
		const a = r.anchor
		if (r.scrollTop !== undefined) {
			if (gaps && lines === null) return
			handled.current = r.nonce
			if (scroller.current) scroller.current.scrollTop = r.scrollTop
			return
		}
		let target: Element | null = null
		if (a?.side && a.startLine) {
			const n = rows.findIndex((row) => lineNo(row, a.side!) === a.startLine)
			if (n >= 0) target = scroller.current?.querySelector(`[data-row="${n}"]`) ?? null
			else if (gaps && lines === null) return // context lines still loading
		}
		if (!target && r.itemId) target = scroller.current?.querySelector(`[data-item="${CSS.escape(r.itemId)}"]`) ?? null
		handled.current = r.nonce
		const sc = scroller.current
		if (r.mark && target instanceof HTMLElement && sc) {
			// A jump opens the block below the line (issue #244): put the line near the top, a few lines down, so it shows.
			sc.scrollTop += target.getBoundingClientRect().top - sc.getBoundingClientRect().top - 3 * target.offsetHeight
		} else target?.scrollIntoView({ block: 'center' })
	}, [p.reveal, rows, file.key, patch.state, gaps, lines])

	// A changed block clicked in the rendered file: its first line in the source, which the change keeps on screen.
	useLayoutEffect(() => {
		if (!sourceJump || rendered) return
		const n = rows.findIndex((row) => lineNo(row, 'new') === sourceJump.line)
		if (n >= 0) scroller.current?.querySelector(`[data-row="${n}"]`)?.scrollIntoView({ block: 'center' })
		setSourceJump(null)
	}, [sourceJump, rendered, rows])

	// "Comment on file" opens its box at the top of the file, which may be far above where you are reading: bring it
	// into view and put the cursor in it, also when that box was already open (the box itself doesn't refocus then).
	useEffect(() => {
		if (!toFileComposer || !p.activeDraftId) return
		const box = scroller.current?.querySelector<HTMLElement>(`.file-items [data-item="${CSS.escape(p.activeDraftId)}"]`)
		if (!box) return
		box.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() })
		box.querySelector('textarea')?.focus({ preventScroll: true })
	}, [toFileComposer]) // eslint-disable-line react-hooks/exhaustive-deps

	const flash = (msg: string): void => {
		setNotice(msg)
		window.setTimeout(() => setNotice((m) => (m === msg ? null : m)), 2500)
	}

	const makeAnchor = (r: Range | null): Anchor => ({
		repoId: comparison.repoId,
		baseSha: comparison.baseSha,
		headSha: comparison.headSha,
		fileKey: file.key,
		oldPath: file.oldPath,
		newPath: file.newPath,
		side: r?.side ?? null,
		startLine: r?.start ?? null,
		endLine: r?.end ?? null,
		excerpt: r ? excerpt(rows, r) : '',
	})

	const clickLine = (i: number, side: Side, shift: boolean): void => {
		window.getSelection()?.removeAllRanges()
		if ((shift || extending) && activeDraft && activeRange) {
			const m = lineNo(rows[i], activeRange.side)
			if (m === null) {
				flash(`A selection stays in one version. Pick a line number in the ${activeRange.side} column.`)
				return
			}
			const from = pivot ?? activeRange.start
			const r = { side: activeRange.side, start: Math.min(from, m), end: Math.max(from, m) }
			const next = makeAnchor(r)
			const refused = p.refuseAnchor?.(next)
			if (refused) {
				flash(refused)
				return
			}
			if (pivot === null) setPivot(from)
			p.onUpdateDraft(activeDraft.id, { anchor: next })
			setExtending(false)
			return
		}
		const n = lineNo(rows[i], side)
		if (n === null) return
		setPivot(n)
		setExtending(false)
		startDraft(makeAnchor({ side, start: n, end: n }))
	}

	const startDraft = (a: Anchor): void => {
		const refused = p.refuseAnchor?.(a)
		if (refused) flash(refused)
		else p.onStartDraft(a)
	}

	const onMouseUp = (e: React.MouseEvent): void => {
		if ((e.target as Element).closest('.ln') || isMod(e)) return // ⌘/Ctrl-click looks a name up
		const sel = window.getSelection()
		if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
		const range = sel.getRangeAt(0)
		const rowOf = (n: Node): number | null => {
			const el = (n instanceof Element ? n : n.parentElement)?.closest('[data-row]')
			return el && scroller.current?.contains(el) ? Number(el.getAttribute('data-row')) : null
		}
		const start = rowOf(range.startContainer)
		let end = rowOf(range.endContainer)
		if (start === null || end === null) return
		if (end > start && range.endOffset === 0) end-- // triple-click / drag to the start of the next line
		const forward = sel.anchorNode === range.startContainer && sel.anchorOffset === range.startOffset
		const r = forward ? normalizeSpan(rows, start, end) : normalizeSpan(rows, end, start)
		const table = (e.currentTarget as HTMLElement).getBoundingClientRect()
		const last = [...range.getClientRects()].at(-1)
		const sc = scroller.current
		if (!r || !last || !sc) return
		// Below where the selection ends, past the line numbers, and inside the visible width.
		const left = Math.min(Math.max(last.right - table.left, 130), sc.scrollLeft + sc.clientWidth - 300)
		setPicked({ range: r, top: last.bottom - table.top + 4, left: Math.max(130, left), copied: false })
	}

	// Selecting code only selects it (issue #245): a small bar offers a comment on those lines, or a copy with where
	// they're from. It goes when the selection does.
	const [picked, setPicked] = useState<{ range: Range; top: number; left: number; copied: boolean } | null>(null)
	useEffect(() => {
		if (!picked) return
		const gone = (): void => {
			const sel = window.getSelection()
			if (!sel || sel.isCollapsed || !scroller.current?.contains(sel.anchorNode)) setPicked(null)
		}
		const esc = (e: KeyboardEvent): void => {
			if (e.key !== 'Escape') return
			e.preventDefault()
			setPicked(null)
		}
		document.addEventListener('selectionchange', gone)
		window.addEventListener('keydown', esc)
		return () => {
			document.removeEventListener('selectionchange', gone)
			window.removeEventListener('keydown', esc)
		}
	}, [picked])
	const commentOnPicked = (): void => {
		if (!picked) return
		setPicked(null)
		setPivot(picked.range.start)
		setExtending(false)
		startDraft(makeAnchor(picked.range))
	}
	const copyPicked = (): void => {
		if (!picked) return
		const r = picked.range
		const path = (r.side === 'old' ? file.oldPath : file.newPath) ?? file.key
		void navigator.clipboard
			.writeText(
				snippet(
					rows,
					r,
					path,
					languageFor(path, (n) => n),
				),
			)
			.then(
				() => {
					announce(`Copied ${snippetLabel(r, path)}`, 'result')
					setPicked((x) => x && { ...x, copied: true })
					window.setTimeout(() => setPicked((x) => (x?.copied ? null : x)), 1200)
				},
				() => flash('Could not copy to the clipboard.'),
			)
	}

	const expand = (row: Row & { t: 'gap' }, dir: 'up' | 'down' | 'all'): void => {
		if (!fileLines) return
		const to = row.to ?? fileLines.length
		let from = row.from
		let end = to
		if (dir === 'up') end = Math.min(to, row.from + EXPAND_STEP - 1) // lines just below the previous hunk
		if (dir === 'down') from = Math.max(row.from, to - EXPAND_STEP + 1) // lines just above the next hunk
		setRevealed((s) => {
			const n = new Set(s)
			for (let i = from; i <= end; i++) n.add(i)
			return n
		})
	}

	const jump = (dir: 1 | -1): void => {
		const sc = scroller.current
		if (!sc || blocks.length === 0) return
		const tops = blocks.map((b) => (sc.querySelector(`[data-row="${b}"]`) as HTMLElement | null)?.offsetTop ?? 0)
		const cur = sc.scrollTop + 40
		let idx: number
		if (dir === 1) idx = tops.findIndex((t) => t > cur + 1)
		else idx = tops.findLastIndex((t) => t < cur - 1)
		if (idx < 0) idx = dir === 1 ? blocks.length - 1 : 0
		setBlockIdx(idx)
		sc.scrollTo({ top: Math.max(0, tops[idx] - 40) })
	}

	const renderItem = (it: Item): React.ReactNode => {
		if (it.kind === 'thread')
			return (
				<ThreadCard
					key={it.t.id}
					thread={it.t}
					onReply={p.onReply}
					onDraft={p.onDraftReply}
					modelPicker={p.askModelPicker}
					mine={p.mine}
					check={p.botChecks?.get(it.t.id)}
					suggest={p.suggest}
				/>
			)
		if (it.kind === 'question') {
			const q = it.q
			return (
				<QuestionCard
					key={q.id}
					question={q}
					pending={p.asking.has(q.id)}
					disabled={q.id.startsWith('new:') ? 'This question was not saved. Delete it and ask again.' : p.askDisabled}
					modelPicker={p.askModelPicker}
					onAsk={(text) => p.onAskCode(q.anchor, text, q.id)}
					onDelete={() => p.onDeleteQuestion(q.id)}
				/>
			)
		}
		if (it.kind === 'comment') {
			const pending = p.drafts.some((d) => d.commentId === it.c.id)
			if (pending && activeDraft?.commentId === it.c.id) return null
			return (
				<CommentCard
					key={it.c.id}
					comment={it.c}
					posted={p.published.get(it.c.id) ?? null}
					pendingEdit={pending}
					discussed={p.discussed(it.c.anchor, it.c.id)}
					onEdit={() => p.onEditComment(it.c.id)}
					onDelete={() => p.onDeleteComment(it.c.id)}
					{...askAbout(it.c.id, it.c.findingId)}
					onReply={p.onReply}
					onDraft={p.onDraftReply}
					modelPicker={p.askModelPicker}
					mine={p.mine}
					suggest={p.suggest}
					held={heldFor(it.c.findingId)}
				/>
			)
		}
		const d = it.d
		if (d.id === p.activeDraftId) {
			return (
				<Composer
					key={d.id}
					draft={d}
					discussed={p.discussed(d.anchor, d.commentId)}
					extending={extending}
					onChange={(body) => p.onUpdateDraft(d.id, { body })}
					onSubmit={() => p.onSubmitDraft(d.id)}
					onKeep={() => p.onActivateDraft(null)}
					onDiscard={() => p.onDiscardDraft(d.id)}
					onToggleExtend={() => setExtending((x) => !x)}
					{...askAbout(d.id, d.findingId)}
					onAskCode={
						d.commentId === null && d.findingId === null
							? () => {
									// The draft becomes the question card at the same lines, which shows the text and the answer.
									p.onDiscardDraft(d.id)
									void p.onAskCode(d.anchor, d.body.trim(), null)
								}
							: undefined
					}
					askCodeDisabled={p.asking.has('new') ? 'Waiting for the answer to your last question…' : p.askDisabled}
					askCodeModel={p.askModel}
					modelPicker={p.askModelPicker}
				/>
			)
		}
		return (
			<DraftStub
				key={d.id}
				draft={d}
				onResume={() => {
					setPivot(d.anchor.startLine)
					p.onActivateDraft(d.id)
				}}
				onDiscard={() => p.onDiscardDraft(d.id)}
			/>
		)
	}

	// Built only when what a line shows changes, not on every render of the diff: ticking Viewed re-rendered every row,
	// which was slow on long diffs, mostly in the development build (issue #378).
	const clickLineRef = useRef(clickLine)
	clickLineRef.current = clickLine
	const ra = p.reveal?.mark && p.reveal.fileKey === file.key ? p.reveal.anchor : null
	const [selSide, selStart, selEnd] = activeRange ? [activeRange.side, activeRange.start, activeRange.end] : [null, 0, 0]
	const lineEls = useMemo(
		() =>
			rows.map((row, i) => {
				if (row.t !== 'line') return null
				const l = row.line
				const selOld = selSide === 'old' && l.oldNo !== null && l.oldNo >= selStart && l.oldNo <= selEnd
				const selNew = selSide === 'new' && l.newNo !== null && l.newNo >= selStart && l.newNo <= selEnd
				const h = p.highlight
				const hNo = h?.side === 'old' ? l.oldNo : h?.side === 'new' ? l.newNo : null
				const found = h !== null && hNo !== null && hNo >= (h.startLine ?? 0) && hNo <= (h.endLine ?? 0)
				const jumped = !!ra?.side && (ra.side === 'old' ? l.oldNo : l.newNo) === ra.startLine
				const marked =
					(l.oldNo !== null && commentedLines.has(`old${l.oldNo}`)) || (l.newNo !== null && commentedLines.has(`new${l.newNo}`))
				const line = (
					<div
						data-row={i}
						className={`row line ${l.kind} ${selOld || selNew ? 'sel' : ''} ${found ? 'finding-hl' : ''} ${marked ? 'marked' : ''} ${jumped ? 'jump-target' : ''}`}
					>
						<button
							className="ln"
							disabled={l.oldNo === null}
							onClick={(e) => clickLineRef.current(i, 'old', e.shiftKey)}
							title={l.oldNo === null ? undefined : `Old line ${l.oldNo}. Click to select, Shift-click to extend.`}
							tabIndex={-1}
						>
							{l.oldNo ?? ''}
						</button>
						<button
							className="ln"
							disabled={l.newNo === null}
							onClick={(e) => clickLineRef.current(i, 'new', e.shiftKey)}
							title={l.newNo === null ? undefined : `New line ${l.newNo}. Click to select, Shift-click to extend.`}
							tabIndex={-1}
						>
							{l.newNo ?? ''}
						</button>
						<span className="mark" aria-hidden>
							{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}
						</span>
						<span className="code">
							<CodeText
								text={l.text}
								tokens={(l.kind === 'del' ? oldTokens?.[l.oldNo! - 1] : newTokens?.[l.newNo! - 1]) ?? null}
								fileStart={(l.kind === 'del' ? l.oldNo : l.newNo) === 1}
							/>
							{l.noNewline && (
								<span className="eol" title="No newline at end of file">
									{' '}
									⏎̸
								</span>
							)}
						</span>
					</div>
				)
				// The row as it is when no cards sit below it, which is most rows.
				return {
					line,
					alone: (
						<div key={row.key} className="row-wrap">
							{line}
						</div>
					),
				}
			}),
		[rows, selSide, selStart, selEnd, p.highlight, ra, commentedLines, oldTokens, newTokens],
	)

	const renderRow = (row: Row, i: number): React.ReactNode => {
		if (row.t === 'hunk') {
			const h = row.hunk
			return (
				<div key={row.key} className="row hunk-row">
					<span className="hunk-text">
						@@ −{h.oldStart},{h.oldCount} +{h.newStart},{h.newCount} @@ {h.section}
					</span>
				</div>
			)
		}
		if (row.t === 'gap') {
			const count = row.to === null ? null : row.to - row.from + 1
			if (count !== null && count <= 0) return null
			const canExpand = !!fileLines
			return (
				<div key={row.key} className="row gap-row">
					<span className="gap-label">
						{count === null ? 'Unchanged lines' : `${count.toLocaleString()} unchanged line${count === 1 ? '' : 's'}`}
					</span>
					{canExpand ? (
						<span className="gap-actions">
							{count !== null && count > EXPAND_STEP ? (
								<>
									{row.edge !== 'top' && (
										<button className="link" onClick={() => expand(row, 'up')}>
											↓ {EXPAND_STEP} more
										</button>
									)}
									{row.edge !== 'bottom' && (
										<button className="link" onClick={() => expand(row, 'down')}>
											↑ {EXPAND_STEP} more
										</button>
									)}
								</>
							) : null}
							<button className="link" onClick={() => expand(row, 'all')}>
								Show all
							</button>
						</span>
					) : lines && lines.kind !== 'text' ? (
						<span className="muted small">Context unavailable ({lines.kind === 'binary' ? 'binary content' : lines.reason})</span>
					) : null}
				</div>
			)
		}
		const items = byRow.get(i)
		if (!items) return lineEls[i]!.alone
		return (
			<div key={row.key} className="row-wrap">
				{lineEls[i]!.line}
				<div className="inline-items">{items.map(renderItem)}</div>
			</div>
		)
	}

	const renderedBody =
		mdText !== null ? (
			<RenderedMarkdown
				text={mdText}
				changes={mdChanges}
				onShowSource={(line) => {
					mdView.show('source')
					setSourceJump({ line, nonce: Date.now() })
				}}
			/>
		) : linesError ? (
			<div className="state error">Could not load the whole file to render it: {linesError}</div>
		) : lines && lines.kind !== 'text' ? (
			<div className="state">
				It can’t be rendered: {lines.kind === 'binary' ? 'its content is binary' : lines.reason}. The source view shows the change.
			</div>
		) : (
			<div className="state">Loading file…</div>
		)

	const reach = p.reach && reachFact(p.reach)
	const pathLabel =
		file.oldPath && file.newPath && file.oldPath !== file.newPath ? `${file.oldPath} → ${file.newPath}` : (file.newPath ?? file.oldPath)
	const shownPath = (file.newPath ?? file.oldPath) as string
	const fileName = shownPath.slice(shownPath.lastIndexOf('/') + 1)
	// Bold: the folder that tells this file apart from other changed files with the same name, as in the list.
	const folders = useMemo(() => folderParts(comparison.files).get(file.key) ?? [], [comparison.files, file.key])
	const renamedFrom = file.oldPath && file.newPath && file.oldPath !== file.newPath ? file.oldPath : null

	let body: React.ReactNode
	if (patch.state === 'loading') body = <div className="state">Loading diff…</div>
	else if (patch.state === 'error') body = <div className="state error">Could not load this file: {patch.message}</div>
	else if (patch.value.kind === 'binary') body = <div className="state">Binary file. Its content is not shown.</div>
	else if (patch.value.kind === 'too-large') {
		const v = patch.value
		body = (
			<div className="state">
				<p>This diff is too large to display normally: {v.reason}.</p>
				{v.canForce ? (
					<button className="btn" onClick={() => setForce(true)}>
						Load diff anyway
					</button>
				) : (
					<p className="muted">It cannot be shown in this version of Review.</p>
				)}
			</div>
		)
	} else {
		const onlyMeta =
			hunks?.length === 0 ? (
				<div className="state">
					No content changes
					{file.status === 'renamed'
						? ' — the file was only renamed'
						: file.status === 'type-changed'
							? ' — only the file type or mode changed'
							: ''}
					.
				</div>
			) : null
		body = (
			<>
				{onlyMeta}
				<div
					className="diff-table"
					onMouseUp={onMouseUp}
					onMouseDown={(e) => {
						// Shift-click on a line number extends the comment range, not the browser's text selection.
						if (e.shiftKey && (e.target as Element).closest('.ln')) e.preventDefault()
					}}
				>
					{rows.map(renderRow)}
					{picked && (
						<div
							className="sel-bar"
							role="toolbar"
							aria-label="Selected code"
							style={{ top: picked.top, left: picked.left }}
							onMouseDown={(e) => e.preventDefault()} // keeps the selection
							onMouseUp={(e) => e.stopPropagation()}
						>
							<button className="btn small" onClick={commentOnPicked} title="Comment on these lines, or ask the AI about them">
								Comment on {rangeLabel(picked.range)}
							</button>
							<button
								className="btn small ghost"
								onClick={copyPicked}
								title="Copy the lines as a code block, with the file and line numbers above them"
							>
								{picked.copied ? 'Copied' : 'Copy with location'}
							</button>
						</div>
					)}
				</div>
			</>
		)
	}

	if (rendered && hunks && hunks.length > 0) body = renderedBody

	return (
		<div className="diff">
			<div className={`file-head${squeezed ? ' squeezed' : ''}`}>
				<div className="fh-top">
					<svg className="fh-icon" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
						<path d="M5 2.5h6.5l4 4v11H5zM11.5 2.5v4h4" />
					</svg>
					<div className="fh-title">
						<div className="fh-name-row">
							{/* The full path, for when the folders line is cut off: on the text only, not the whole header. */}
							<span className="mono fh-name" title={pathLabel ?? undefined}>
								{fileName}
							</span>
							<span className={`fh-status st-${file.status}`}>{file.status.replace('-', ' ')}</span>
							{file.similarity !== null && file.status === 'renamed' && <span className="muted small">{file.similarity}% similar</span>}
						</div>
						{(folders.length > 0 || renamedFrom) && (
							<span className="mono fh-path" title={pathLabel ?? undefined}>
								{/* rtl: a path too long for the pane loses its start, not the folders nearest the file */}
								<bdi dir="ltr">
									{folders.map((f, i) => (
										<span key={i}>
											{i > 0 && '/'}
											{f.differs ? <b>{f.name}</b> : f.name}
										</span>
									))}
									{renamedFrom && <span> · from {renamedFrom}</span>}
								</bdi>
							</span>
						)}
					</div>
					{markdown && <MarkdownSwitch view={mdView.view} onView={mdView.choose} />}
					<button
						className="btn fh-btn"
						aria-label="Comment on file"
						title="Comment on file"
						onClick={() => {
							startDraft(makeAnchor(null))
							setToFileComposer((n) => n + 1)
						}}
					>
						<svg className="fh-comment-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
							<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
						</svg>
						<span className="fh-label">Comment</span>
					</button>
					{p.onToggleViewed && (
						<label className="viewed-toggle" title={keyLabel('fileViewed') ? `Mark as viewed (${keyLabel('fileViewed')})` : undefined}>
							<input type="checkbox" checked={p.viewed} onChange={p.onToggleViewed} /> Viewed
						</label>
					)}
					{p.place && (
						<button
							className="btn fh-btn fh-next"
							disabled={!p.place.next}
							aria-label="Next file"
							title={p.place.next ? `Next file: ${p.place.next} (${keyLabel('fileNext')})` : 'This is the last file in the list'}
							onClick={p.place.onNext}
						>
							<span className="fh-label">Next file</span>
							<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
								<path d="m6 4 4 4-4 4" />
							</svg>
						</button>
					)}
				</div>
				<div className="fh-sub">
					{!file.binary && (
						<span>
							<span className="plus">+{file.additions}</span> <span className="minus">−{file.deletions}</span>
						</span>
					)}
					{blocks.length > 0 && !rendered && (
						<span className="nav">
							<span>
								{blockIdx >= 0 ? `Change ${blockIdx + 1} of ${blocks.length}` : `${blocks.length} change${blocks.length === 1 ? '' : 's'}`}
							</span>
							<button className="btn small" onClick={() => jump(-1)} aria-label="Previous change" title="Previous change">
								↑
							</button>
							<button className="btn small" onClick={() => jump(1)} aria-label="Next change" title="Next change">
								↓
							</button>
						</span>
					)}
					{reach && (
						<button
							className={`fh-reach${reach.warn ? ' warn' : ''}`}
							aria-haspopup="dialog"
							aria-expanded={!!p.reachOpen}
							title="What this file reaches: who uses it, imports it or writes the same data"
							onMouseDown={(e) => {
								if (p.reachOpen) e.stopPropagation() // else the list closes on this press and the click opens it again
							}}
							onClick={(e) => {
								const box = e.currentTarget.getBoundingClientRect()
								p.onReach?.(p.reachOpen ? null : { x: box.left, y: box.bottom - 8 })
							}}
						>
							{reach.text}
						</button>
					)}
					<span className="spacer" />
					{p.place && (
						<span className="muted">
							File {p.place.index} of {p.place.total}
						</span>
					)}
				</div>
			</div>
			{find && (
				<FindBar
					query={find.query}
					matchCase={find.matchCase}
					count={countLabel(curIdx, found.matches.length, found.capped)}
					focusNonce={findFocus}
					onQuery={(query) => setFind((f) => f && { ...f, query })}
					onMatchCase={(matchCase) => setFind((f) => f && { ...f, matchCase })}
					onStep={step}
					onClose={closeFind}
				/>
			)}
			{notice && <div className="notice">{notice}</div>}
			{hidden.length > 0 && (
				<div className="notice hidden-notice" role="note">
					<b>Check these lines:</b> the change adds {describeHiddenChars(hidden.flatMap((l) => l.found.filter((h) => h.warn)))} on{' '}
					{hidden.length === 1 ? 'line' : 'lines'}{' '}
					{hidden
						.slice(0, 5)
						.map((l) => l.line)
						.join(', ')}
					{hidden.length > 5 ? ` and ${hidden.length - 5} more` : ''}. They change how the code looks, not what it does, and are marked in
					the code.
				</div>
			)}
			<div className="diff-scroll" ref={scroller} onScroll={(e) => setSqueezed(e.currentTarget.scrollTop > SQUEEZE_AT)}>
				{(fileLevel.length > 0 || unplaced.length > 0 || elsewhere.length > 0) && (
					<div className="file-items">
						{fileLevel.map(renderItem)}
						{elsewhere.length > 0 && (
							<>
								<div className="muted small">On GitHub, but not at a line of this snapshot:</div>
								{elsewhere.map(renderItem)}
							</>
						)}
						{unplaced.length > 0 && (
							<>
								<div className="muted small">These comments point at lines that are not currently displayed:</div>
								{unplaced.map(renderItem)}
							</>
						)}
					</div>
				)}
				{body}
			</div>
		</div>
	)
}
