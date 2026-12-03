import { useState, type ReactNode } from 'react'

export interface QueuedAction {
	key: string
	text: ReactNode
	actions: ReactNode
}

/**
 * The things in the PR view that need you to act, as one banner (issue #357): the most urgent shows, the rest wait behind
 * "N more to do". The caller passes them most urgent first; a falsy entry is one that isn't waiting.
 */
export function ActionQueue({ items }: { items: ReadonlyArray<QueuedAction | false | null | undefined> }) {
	const [all, setAll] = useState(false)
	const waiting = items.filter((a): a is QueuedAction => !!a)
	if (!waiting.length) return null
	return (
		<>
			{(all ? waiting : waiting.slice(0, 1)).map((a, i) => (
				<div key={a.key} className="banner" role="status">
					<span>{a.text}</span>
					<span className="spacer" />
					{a.actions}
					{i === 0 && waiting.length > 1 && (
						<button className="btn small ghost nowrap" aria-expanded={all} onClick={() => setAll((x) => !x)}>
							{all ? 'Show less' : `${waiting.length - 1} more to do`}
						</button>
					)}
				</div>
			))}
		</>
	)
}
