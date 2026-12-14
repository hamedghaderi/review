import type { ContextFact, FileSource } from './context.ts'
import { clip, type MarkerFacts } from './coverageMarkers.ts'
import type { FileImporters } from './imports.ts'
import { fileKind } from './risk.ts'

/**
 * Checks a change takes away from its tests (issue #434): tests removed, assertions removed, literal values edited
 * inside an assertion, and skip markers added. A change can stay green this way while the behaviour the old check
 * protected breaks. Found by matching text in the diff of test files; the reviewer is told where they are, and a
 * loosened test alone is never a finding.
 */
const COMMENT = /^(?:\/\/|\/\*|\*|#(?!\[)|--)/
const ASSERT =
	/\bexpect\s*\(|\bassert\w*\s*[.(!]|\bassert\s|\.should\b|\bshould\.|\.to(?:Be|Equal|Have|Match|Throw|Contain|StrictEqual)\w*\(|\bverify\s*\(|\brequire\.\w+\(t\b|\bt\.(?:Error|Fatal)f?\(/i
const SKIP =
	/\b(?:it|test|describe|context|suite)\.(?:skip|todo|only)\b|(?<![.\w])[xf](?:it|describe|context)\s*\(|(?<![.\w])xtest\s*\(|@(?:pytest\.mark\.|unittest\.)?(?:skip|skipif|skipIf|skipUnless|xfail)\b|\b(?:pytest|unittest)\.skip\w*\(|\bself\.skipTest\(|\bmarkTest(?:Skipped|Incomplete)\(|->(?:skip|todo)\(|\bt\.Skip(?:f|Now)?\(|@(?:Disabled|Ignore)\b|\[Ignore\b|\(Skip\s*=|#\[ignore\b/
// A test named by a string (it('…'), test "…" do) or by a test-prefixed function (def test_x, func TestX).
// shortcut: test.each tables and Kotlin backtick names are not recognised, add them when a repo that uses them needs it.
const NAMED =
	/(?<![.\w])(?:it|test|specify|scenario)(?:\.(?!describe)\w+)*\s*\(?\s*(['"`])(.+?)\1|\b(?:def|func|function|fn|fun|void)\s+(test\w*)\s*\(/i
const ANNOTATED =
	/^(?:@(?:Test|ParameterizedTest)\b|#\[(?:\w+::)?test\b|\[(?:Fact|Theory|Test|TestMethod|TestCase)\b|(?:\/\*\*?|\*)\s*@test\b)/i
const LITERAL = /(['"`])(?:\\.|(?!\1).)*\1|\b\d[\d_.]*\b|\b(?:true|false|null|nil|none|undefined)\b/gi
const MAX_PER_FILE = 10

interface Line {
	text: string // trimmed
	no: number | null // new line number; null on removed lines
	hunk: number
}

function testNames(lines: ReadonlyArray<Line>): Set<string> {
	const out = new Set<string>()
	lines.forEach(({ text }, i) => {
		const named = NAMED.exec(text)
		if (named) return void out.add(named[2] ?? named[3])
		const mark = ANNOTATED.exec(text)
		if (!mark) return
		// The name is after the annotation on its own line, or on one of the next few (@Test, then the method).
		const rest = text.slice(mark[0].length).replace(/^\([^)]*\)/, '')
		for (const next of [rest, ...lines.slice(i + 1, i + 4).map((l) => l.text)]) {
			const name = /^(?![@#[*/]).*?(\w+)\s*\(/.exec(next)
			if (name) return void out.add(name[1])
		}
	})
	return out
}

const isAssert = (l: Line): boolean => !COMMENT.test(l.text) && ASSERT.test(l.text)
const skeleton = (text: string): string => text.replace(LITERAL, '§')
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
const capped = (rows: Array<string>): Array<string> =>
	rows.length > MAX_PER_FILE ? [...rows.slice(0, MAX_PER_FILE), `  - and ${rows.length - MAX_PER_FILE} more`] : rows

export function loosenedTestFacts(sources: ReadonlyArray<FileSource>): MarkerFacts | null {
	const files = sources.flatMap((s) => {
		const path = s.file.newPath ?? s.file.oldPath ?? s.file.key
		if (s.patch.kind !== 'text' || fileKind(path) !== 'test') return []
		const { hunks } = s.patch
		const side = (kind: 'add' | 'del'): Array<Line> =>
			hunks.flatMap((h, hunk) => h.lines.filter((l) => l.kind === kind).map((l) => ({ text: l.text.trim(), no: l.newNo, hunk })))
		const del = side('del')
		const add = side('add')
		// An assertion edited in place: same line once the literals are blanked, in the same hunk.
		const addAsserts = add.filter(isAssert)
		const edited: Array<{ from: Line; to: Line }> = []
		const delAsserts = del.filter(isAssert).filter((from) => {
			const at = addAsserts.findIndex((to) => to.hunk === from.hunk && to.text !== from.text && skeleton(to.text) === skeleton(from.text))
			if (at < 0) return true
			edited.push({ from, to: addAsserts.splice(at, 1)[0] })
			return false
		})
		return [{ s, path, del, add, delNames: testNames(del), addNames: testNames(add), delAsserts, addAsserts, edited }]
	})
	// A test or assertion that is added anywhere in the change was moved, not removed.
	const addedNames = new Set(files.flatMap((f) => [...f.addNames]))
	const addedAsserts = new Set(files.flatMap((f) => f.addAsserts.map((l) => l.text)))
	const total = { tests: 0, asserts: 0, edited: 0, skips: 0 }
	const facts: Array<ContextFact> = []
	for (const f of files) {
		const rows: Array<string> = []
		const gone = [...f.delNames].filter((n) => !addedNames.has(n))
		const tests = Math.min(f.delNames.size - f.addNames.size, gone.length)
		if (tests > 0) {
			const names = gone
				.slice(0, MAX_PER_FILE)
				.map((n) => `"${clip(n)}"`)
				.join(', ')
			const more = gone.length > MAX_PER_FILE ? ` and ${gone.length - MAX_PER_FILE} more` : ''
			rows.push(
				tests === gone.length
					? `- ${count(tests, 'test', 'tests')} removed: ${names}${more}`
					: `- ${count(tests, 'fewer test', 'fewer tests')}; removed or renamed: ${names}${more}`,
			)
			total.tests += tests
		}
		// shortcut: matched by exact text, so removing an assertion that the change also adds elsewhere is missed; count per text if that shows up.
		const lost = f.delAsserts.filter((l) => !addedAsserts.has(l.text))
		const asserts = Math.min(f.delAsserts.length - f.addAsserts.length, lost.length)
		// A deleted file's removed tests already say its assertions went with them.
		if (asserts > 0 && !(f.s.file.status === 'deleted' && tests > 0)) {
			rows.push(
				`- ${count(asserts, 'fewer assertion', 'fewer assertions')} than before; removed:`,
				...capped(lost.map((l) => `  - ${clip(l.text)}`)),
			)
			total.asserts += asserts
		}
		if (f.edited.length) {
			rows.push(
				`- a literal value changed in ${count(f.edited.length, 'assertion', 'assertions')} (old → new):`,
				...capped(f.edited.map((e) => `  - line ${e.to.no}: ${clip(e.from.text)} → ${clip(e.to.text)}`)),
			)
			total.edited += f.edited.length
		}
		const had = new Set(f.del.map((l) => l.text))
		const skips = f.add.filter((l) => !COMMENT.test(l.text) && SKIP.test(l.text) && !had.has(l.text))
		if (skips.length) {
			rows.push(
				`- ${count(skips.length, 'skip marker', 'skip markers')} added:`,
				...capped(skips.map((l) => `  - line ${l.no}: ${clip(l.text)}`)),
			)
			total.skips += skips.length
		}
		if (!rows.length) continue
		const head = f.s.file.status === 'deleted' ? `${f.path} (deleted):` : `${f.path}:`
		facts.push({ kind: 'loosened', title: 'Tests this change loosens', text: [head, ...rows].join('\n'), fileKeys: [f.s.file.key] })
	}
	if (!facts.length) return null
	const parts = [
		total.tests && count(total.tests, 'test removed', 'tests removed'),
		total.asserts && count(total.asserts, 'assertion removed', 'assertions removed'),
		total.edited && count(total.edited, 'assertion value changed', 'assertion values changed'),
		total.skips && count(total.skips, 'skip marker added', 'skip markers added'),
	].filter((p): p is string => !!p)
	const list = new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(parts)
	return { facts, summary: `${list} in ${count(facts.length, 'test file', 'test files')}; the reviewer was pointed at them.` }
}

/**
 * In a team run a test file goes to whoever checks test value. The members who read the code that test imports need
 * the fact too: the problem a loosened test hides is in that code.
 */
export function reachTestedCode(facts: Array<ContextFact>, importers: ReadonlyArray<FileImporters>): Array<ContextFact> {
	return facts.map((f) => {
		if (f.kind !== 'loosened' || !f.fileKeys) return f
		const test = f.fileKeys[0]
		return { ...f, fileKeys: [test, ...importers.filter((i) => i.tests.includes(test)).map((i) => i.fileKey)] }
	})
}
