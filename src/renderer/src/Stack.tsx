import { useEffect, useRef, useState } from 'react'
import type { PrGraphNode } from '../../shared/types.ts'
import type { MyReview, StackGuide, StackMember } from '../../shared/prStack.ts'

// Your own review, in words: a bare ✓ reads as "approved" even when you only commented. Nothing when you're not involved.
const MINE: Record<MyReview, { label: string; title: string }> = {
	'needs-you': { label: '● Needs you', title: 'Your review is requested, or there are new commits since you reviewed' },
	approved: { label: '✓ You approved', title: 'You approved it; no new commits since. Others may still need to review.' },
	'changes-requested': { label: '✕ You requested changes', title: 'You requested changes; no new commits since' },
	commented: { label: 'You commented', title: 'You reviewed it without approving; no new commits since' },
}

/** "2/6", for rows and pills: where a PR sits in its stack, in review order. */
export function stackPosition(g: StackGuide): string {
	return `${g.index + 1}/${g.members.length}`
}

/** Whether `number` is the bottom of its stack: every other PR is built on it, so it merges first (or last, when it collects them). */
export function isStackBase(g: StackGuide, number: number): boolean {
	return g.bottom.node.number === number
}

/** The bottom PR's pill: "Merge first", or "Merge last" when the PRs on it merge into its branch. */
export function mergeLabel(g: StackGuide): string {
	return g.collects ? 'Merge last' : 'Merge first'
}

/** The merge-order tooltip, from the bottom PR's side or from a PR built on it. */
export function mergeFirstTitle(g: StackGuide, number: number): string {
	const into = g.base ? ` into ${g.base}` : ''
	const bottom = g.bottom.node.number
	if (g.collects)
		return isStackBase(g, number)
			? `PRs have already been merged into this PR's branch, so it collects the PRs on it: merge those into it first, then this one${into}.`
			: `#${bottom} collects the PRs on it: merge this one into #${bottom}'s branch first, then #${bottom}${into}. You can still review this one now.`
	return isStackBase(g, number)
		? `Every other PR in this stack is built on this one: merge it${into} first. You can still review the others in any order.`
		: `This stack is built on #${g.bottom.node.number}: merge that${into} first, then the rest. You can still review this one now.`
}

/** Whether `number` is the PR to review next in its stack (and isn't the only one left to review there). */
export function isStackStart(g: StackGuide, number: number): boolean {
	return g.next?.node.number === number
}

/**
 * The whole stack in review order, bottom first, with your status on each PR and the one to review next marked.
 * `onPick` opens or selects a PR; the current one is shown, not linked.
 */
export function StackList({ guide, current, onPick }: { guide: StackGuide; current: number; onPick(n: PrGraphNode): void }) {
	// Said once when every PR is a draft, rather than on every row.
	const allDraft = guide.members.every((m) => m.node.draft)
	// Under an integration branch, PRs stacked on another PR wait for it: only the indent would say so otherwise.
	const waits = guide.collects
		? guide.members
				.filter((m) => m.parent !== null && m.parent !== guide.bottom.node.number)
				.map((m) => `#${m.node.number} waits for #${m.parent}`)
		: []
	return (
		<div className="stack-list">
			<div className="stack-list-head muted small">
				{guide.collects
					? `Review and merge in this order: the PRs on #${guide.bottom.node.number} merge into it first, then it merges${guide.base ? ` into ${guide.base}` : ''} last.`
					: `Review bottom up: each PR's changes build on the one below. Merge #${guide.bottom.node.number}${guide.base ? ` into ${guide.base}` : ''} first; the rest wait for it.`}
				{waits.length ? ` ${waits.join('; ')}.` : ''}
				{allDraft ? ' All are drafts.' : ''}
			</div>
			<ol>
				{guide.members.map((m, i) => (
					<StackItem
						key={m.node.number}
						m={m}
						i={i}
						draft={m.node.draft && !allDraft}
						current={m.node.number === current}
						next={guide.next === m}
						base={guide.bottom === m ? { label: mergeLabel(guide), title: mergeFirstTitle(guide, m.node.number) } : null}
						onPick={onPick}
					/>
				))}
			</ol>
		</div>
	)
}

function StackItem({
	m,
	i,
	draft,
	current,
	next,
	base,
	onPick,
}: {
	m: StackMember
	i: number
	draft: boolean
	current: boolean
	next: boolean
	base: { label: string; title: string } | null // the merge-order pill on the bottom PR
	onPick(n: PrGraphNode): void
}) {
	const body = (
		<>
			<span className="stack-n muted">{i + 1}</span>
			{/* Indented by depth: a PR sits on the nearest row above it that is one step less indented. */}
			<span className="stack-indent" style={{ width: m.depth * 12 }} />
			<span className="mono stack-num">#{m.node.number}</span>
			<span className="ellipsis stack-title">{m.node.title}</span>
			{base && (
				<span className="pill small-pill stack-base" title={base.title}>
					{base.label}
				</span>
			)}
			{draft && <span className="muted small">draft</span>}
			{current && <span className="pill small-pill">This PR</span>}
			{next && <span className="pill small-pill stack-start">Start here</span>}
			{m.mine && (
				<span className={`stack-status ${m.mine}`} title={MINE[m.mine].title}>
					{MINE[m.mine].label}
				</span>
			)}
		</>
	)
	return (
		<li className={`stack-item${current ? ' current' : ''}`}>
			{current ? (
				<div className="stack-row">{body}</div>
			) : (
				<button className="stack-row" title={`${m.node.title}\nOpen #${m.node.number}`} onClick={() => onPick(m.node)}>
					{body}
				</button>
			)}
		</li>
	)
}

/** The review header's stack control: "Stack 3/6" opening the ordered list, and a button to the PR to review next. */
export function StackControl({ guide, number, onOpen }: { guide: StackGuide; number: number; onOpen(n: number): void }) {
	// Where the list opens: under the button, moved left only as far as needed to stay in the window.
	const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)
	const ref = useRef<HTMLSpanElement>(null)
	const button = useRef<HTMLButtonElement>(null)
	const pop = useRef<HTMLDivElement>(null)
	const toggle = (): void => {
		if (pos) return setPos(null)
		const r = button.current!.getBoundingClientRect()
		const width = Math.min(560, window.innerWidth - 24)
		const top = r.bottom + 4
		setPos({ left: Math.max(12, Math.min(r.left, window.innerWidth - width - 12)), top, width, maxHeight: window.innerHeight - top - 12 })
	}
	useEffect(() => {
		if (!pos) return
		// A long stack scrolls; open it at this PR. Only the list scrolls: scrollIntoView would move the page too.
		const list = pop.current
		const here = list?.querySelector<HTMLElement>('.stack-item.current')
		if (list && here) list.scrollTop = Math.max(0, here.offsetTop - list.clientHeight / 2)
		const close = (e: Event): void => {
			if (!(e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node))) return
			if (e instanceof KeyboardEvent) e.preventDefault()
			setPos(null)
		}
		const reset = (): void => setPos(null)
		document.addEventListener('mousedown', close)
		document.addEventListener('keydown', close)
		window.addEventListener('resize', reset)
		return () => {
			document.removeEventListener('mousedown', close)
			document.removeEventListener('keydown', close)
			window.removeEventListener('resize', reset)
		}
	}, [pos])
	const next = guide.next && guide.next.node.number !== number ? guide.next : null
	const below = next ? guide.members.indexOf(next) < guide.index : false
	return (
		<span className="stack-control" ref={ref}>
			<button
				ref={button}
				className="pill small-pill stack-badge nowrap"
				aria-expanded={!!pos}
				onClick={toggle}
				title={`This PR is part of a stack. Click to see the whole stack in review order.\n${mergeFirstTitle(guide, number)}`}
			>
				Stack {stackPosition(guide)} ▾
			</button>
			{isStackBase(guide, number) && (
				<span className="pill small-pill stack-base nowrap" title={mergeFirstTitle(guide, number)}>
					{mergeLabel(guide)}
				</span>
			)}
			{next && (
				<button
					className={`btn small ${below ? 'stack-first' : ''}`}
					onClick={() => onOpen(next.node.number)}
					title={`${next.node.title}\n${below ? (guide.collects ? 'A PR that merges into this one still needs your review; it is easier to follow before this one.' : 'A PR below this one still needs your review; it is easier to follow from the bottom up.') : 'The next PR in this stack that needs your review.'}`}
				>
					{below ? `Review #${next.node.number} first ↓` : `Next: #${next.node.number} →`}
				</button>
			)}
			{pos && (
				<div ref={pop} className="stack-popover" role="dialog" aria-label="Stack" style={pos}>
					<StackList
						guide={guide}
						current={number}
						onPick={(n) => {
							setPos(null)
							onOpen(n.number)
						}}
					/>
				</div>
			)}
		</span>
	)
}
