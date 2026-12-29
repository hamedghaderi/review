import type { SnapshotWithAi } from './runsElsewhere.ts'

/** Shown where this snapshot's AI review would be: which other snapshot has one, and the way there (issue #482). */
export function AiReviewElsewhere({ at, onOpen }: { at: SnapshotWithAi; onOpen: (reviewId: string) => void }) {
	const { ai } = at
	const day = new Date(ai.at).toLocaleDateString([], { month: 'short', day: 'numeric' })
	return (
		<div className="ai-elsewhere">
			<p>
				The AI review of this {at.pr ? 'pull request' : 'branch'} is {ai.status === 'running' ? 'running ' : ''}on snapshot{' '}
				<span className="mono">{at.headSha.slice(0, 7)}</span> ({day})
				{ai.status === 'running' ? '' : `: ${ai.findings} finding${ai.findings === 1 ? '' : 's'}`}.
			</p>
			<button className="btn small primary" onClick={() => onOpen(at.id)}>
				Open that snapshot
			</button>
			<p className="muted small">To review the version you have open, use “Run AI review” in the header.</p>
		</div>
	)
}
