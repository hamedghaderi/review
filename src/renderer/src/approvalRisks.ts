import type { HeadChecks } from '../../shared/ci.ts'

interface Risks {
	ci: HeadChecks | null
	hidden: number
	unviewed: number
	fixups: number
}

/** One key per thing an approval would go out over: each failed or unfinished check, hidden characters, unviewed files, fixups. */
function keys(r: Risks): Array<string> {
	return [
		...(r.ci?.failed.map((f) => `failed:${f.name}`) ?? []),
		...(r.ci?.pending.map((n) => `pending:${n}`) ?? []),
		...(r.hidden ? ['hidden'] : []),
		...(r.unviewed ? ['unviewed'] : []),
		...(r.fixups ? ['fixups'] : []),
	]
}

/**
 * Whether the approval should stop and ask (issue #370): only for what wasn't already on screen under Before approving
 * when you pressed Approve, such as a check that failed since. What you saw and approved over goes out in one click.
 */
export function newApprovalRisk(shown: Risks, fresh: Risks): boolean {
	const seen = new Set(keys(shown))
	return keys(fresh).some((k) => !seen.has(k))
}
