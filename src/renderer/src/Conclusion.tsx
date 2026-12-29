import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { ChangeConclusion } from '../../shared/types.ts'
import { BlockMark } from './BlockMark.tsx'
import { speakable, speaker, useAnnounceNew, useAnnounceWait } from './announce.ts'
import { tabKey } from './tabKey.ts'
import { ago } from './branches.ts'
import { Markdown } from './Markdown.tsx'
import { scrollBehavior } from './motion.ts'
import { SpeakerHeading } from './SpeakerHeading.tsx'
import { FlagWrong } from './FlagWrong.tsx'
import { CitationNote } from './CitationNote.tsx'

interface Props {
	conclusion: ChangeConclusion | null
	busy: 'writing' | 'asking' | null // what the AI is doing for this review; nothing can be sent meanwhile
	asked: string | null // the question being answered, shown until the answer is saved
	error: string | null
	disabled: string | null // why it can't be written now (no model for questions, no finished run…)
	askDisabled: string | null // why nothing can be asked now (no model for questions…)
	stale: boolean // a newer run finished after this conclusion was written
	late: number // findings a member the run didn't wait for raised after this conclusion was written
	modelPicker: ReactNode
	elsewhere: ReactNode // where the AI review is, when another snapshot has it and this one has none
	score: ReactNode // the merge score, under the conclusion's heading (issue #328)
	paths: ReadonlySet<string> // the changed files' paths, which open from the text
	onOpenPath(path: string): void
	onWrite(): void
	onAsk(question: string): Promise<boolean> // false: not sent, so the box keeps the text
	onHide(): void
	onFlag(textId: string, flag: { note: string | null } | null): Promise<string | null>
}

/**
 * The AI's conclusion on the whole change, shown where the code is, and the conversation about it. Its text is the
 * model's Markdown; it reads the code but can still be wrong.
 */
export function Conclusion({
	conclusion: c,
	busy,
	asked,
	error,
	disabled,
	askDisabled,
	stale,
	late,
	modelPicker,
	elsewhere,
	score,
	paths,
	onOpenPath,
	onWrite,
	onAsk,
	onHide,
	onFlag,
}: Props) {
	const [text, setText] = useState('')
	const end = useRef<HTMLDivElement>(null)
	const [first, ...rest] = c?.messages ?? []
	const count = rest.length + (asked ? 1 : 0)
	useEffect(() => {
		if (count) end.current?.scrollIntoView({ block: 'end', behavior: scrollBehavior() })
	}, [count, busy])
	useAnnounceWait(busy === 'writing', 'Writing the conclusion: reading the whole change and the findings…')
	useAnnounceWait(!!asked, 'Reading the code…')
	useAnnounceNew(
		c?.messages ?? [],
		(m) => m.id,
		(m) =>
			m.role === 'you'
				? null
				: m.error
					? `The AI couldn’t answer: ${m.text}`
					: `${m.id === c?.messages[0]?.id ? `Conclusion by ${m.model}` : `${m.model} answered`}: ${speakable(m.text)}`,
	)
	useAnnounceNew(
		error ? [error] : [],
		(e) => e,
		(e) => e,
	)
	const send = async (): Promise<void> => {
		const q = text.trim()
		if (!q || busy || askDisabled) return
		setText('')
		if (!(await onAsk(q))) setText(q)
	}
	const write = (): void => {
		if (busy) return
		if (rest.length && !window.confirm('Write the conclusion again? This conversation will be replaced.')) return
		onWrite()
	}
	return (
		<section className="conclusion">
			<div className="conclusion-head">
				<b>Conclusion</b>
				{first && (
					<span className="muted small nowrap" title={new Date(first.at).toLocaleString()}>
						{first.model} · {ago(first.at)}
					</span>
				)}
				<span className="spacer" />
				{c && (
					<button
						className="btn small"
						onClick={write}
						disabled={!!busy || !!disabled}
						title={disabled ?? 'Read the change and the findings again'}
					>
						Write again
					</button>
				)}
				<button
					className="btn small conclusion-close"
					onClick={onHide}
					title="Close the conclusion and go back to the code"
					aria-label="Close the conclusion"
				>
					✕ Close
				</button>
			</div>
			<div className="conclusion-scroll">
				<div className="conclusion-body">
					{busy === 'writing' ? (
						<p className="muted conclusion-wait">
							<BlockMark activity="reasoning" size={14} /> Reading the whole change and the findings…
						</p>
					) : first ? (
						<>
							{stale ? (
								<p className="small conclusion-note">
									A newer review run has finished since this was written. Write it again to include its findings.
								</p>
							) : late > 0 ? (
								<p className="small conclusion-note">
									{late} finding{late === 1 ? '' : 's'} arrived after this was written, from a reviewer the run didn't wait for. Write it
									again to include {late === 1 ? 'it' : 'them'}.
								</p>
							) : null}
							<SpeakerHeading>{first.error ? 'The AI couldn’t write the conclusion' : `Conclusion by ${first.model}`}</SpeakerHeading>
							{first.error ? (
								<p className="error-text selectable">{first.text}</p>
							) : (
								<>
									{score}
									<Markdown text={first.text} paths={paths} onOpenPath={onOpenPath} broken={first.citations?.broken} />
									<CitationNote result={first.citations} />
									<div className="conclusion-flag">
										<span className="muted small" aria-hidden>
											{first.model}
										</span>
										<FlagWrong textId={first.textId} flagged={first.flagged} what="conclusion" onFlag={onFlag} />
									</div>
								</>
							)}
							{c && c.omitted.length > 0 && (
								<p className="small muted">
									{c.omitted.length} diff{c.omitted.length === 1 ? ' was' : 's were'} too big to send in full; the AI could read{' '}
									{c.omitted.length === 1 ? 'it' : 'them'} with lookups.
								</p>
							)}
						</>
					) : (
						elsewhere || (
							<div className="conclusion-empty">
								<p>
									<b>Step back and look at the whole change.</b>
								</p>
								<p className="muted">
									The AI reads the change and the review’s findings, then says what the change does, whether the approach was a good one,
									what the findings add up to, and what to follow up. You can keep asking about it.
								</p>
								<button className="btn primary" onClick={write} disabled={!!busy || !!disabled} title={disabled ?? undefined}>
									Write the conclusion
								</button>
								{disabled && <p className="small muted">{disabled}</p>}
							</div>
						)
					)}
					{busy !== 'writing' &&
						rest.map((m) =>
							m.role === 'you' ? (
								<article key={m.id} className="conclusion-q selectable">
									<SpeakerHeading>{speaker(m)}</SpeakerHeading>
									{m.text}
								</article>
							) : m.error ? (
								<article key={m.id}>
									<SpeakerHeading>{speaker(m)}</SpeakerHeading>
									<p className="error-text small selectable">{m.text}</p>
								</article>
							) : (
								<article key={m.id} className="conclusion-a">
									<SpeakerHeading>{speaker(m)}</SpeakerHeading>
									<Markdown text={m.text} paths={paths} onOpenPath={onOpenPath} broken={m.citations?.broken} />
									<CitationNote result={m.citations} />
									<div className="conclusion-flag">
										<span className="muted small" aria-hidden>
											{m.model}
										</span>
										<FlagWrong textId={m.textId} flagged={m.flagged} what="answer" onFlag={onFlag} />
									</div>
								</article>
							),
						)}
					{asked && (
						<>
							<div className="conclusion-q selectable">{asked}</div>
							<p className="muted small conclusion-wait">
								<BlockMark activity="reasoning" size={12} /> Reading the code…
							</p>
						</>
					)}
					{error && <p className="small error-text selectable">{error}</p>}
					<div ref={end} />
				</div>
			</div>
			{first && !first.error && busy !== 'writing' && (
				<div className="ask-box conclusion-ask">
					<textarea
						value={text}
						rows={2}
						placeholder="Ask about the conclusion, e.g. “Would the event approach really be simpler here?”"
						onChange={(e) => setText(e.target.value)}
						onKeyDown={(e) => {
							if (tabKey(e)) return
							if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
								e.preventDefault()
								void send()
							}
						}}
					/>
					<div className="ask-actions">
						<span className="muted small">The AI can read any file in the change · ⌘↵ to send</span>
						<span className="spacer" />
						{modelPicker}
						<button
							className="btn small primary"
							onClick={() => void send()}
							disabled={!text.trim() || !!busy || !!askDisabled}
							title={askDisabled ?? undefined}
						>
							{busy === 'asking' ? 'Asking…' : 'Ask'}
						</button>
					</div>
				</div>
			)}
		</section>
	)
}
