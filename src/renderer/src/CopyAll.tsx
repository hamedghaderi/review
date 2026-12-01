import { useEffect, useState } from 'react'
import { announce } from './announce.ts'

/** Copies the listed items as Markdown (issue #340). `what` names them: "3 findings". */
export function CopyAll({ what, markdown, disabled }: { what: string; markdown: () => string; disabled: boolean }) {
	const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
	useEffect(() => {
		if (!copied) return
		const t = setTimeout(() => setCopied(null), 1500)
		return () => clearTimeout(t)
	}, [copied])
	const copy = (): void => {
		navigator.clipboard.writeText(markdown()).then(
			() => {
				setCopied('yes')
				announce(`Copied ${what}`, 'result')
			},
			() => {
				setCopied('failed')
				announce('Could not copy to the clipboard', 'result')
			},
		)
	}
	return (
		<button className="btn small ghost copy-all" onClick={copy} disabled={disabled} title={`Copy ${what} as Markdown`}>
			{copied === 'yes' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy as Markdown'}
		</button>
	)
}
