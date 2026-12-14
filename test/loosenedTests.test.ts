import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FileSource } from '../src/main/ai/context.ts'
import { loosenedTestFacts, reachTestedCode } from '../src/main/ai/loosenedTests.ts'
import type { DiffLine, FileStatus } from '../src/shared/types.ts'

function source(path: string, lines: Array<[DiffLine['kind'], string]>, status: FileStatus = 'modified'): FileSource {
	let next = 1
	const rows: Array<DiffLine> = lines.map(([kind, text]) => ({ kind, text, oldNo: null, newNo: kind === 'del' ? null : next++ }))
	return {
		file: {
			key: path,
			status,
			oldPath: path,
			newPath: status === 'deleted' ? null : path,
			additions: 1,
			deletions: 0,
			binary: false,
			similarity: null,
		},
		patch: { kind: 'text', bytes: 0, hunks: [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: rows.length, section: '', lines: rows }] },
		fullText: null,
	}
}

test('loosened tests: removed test, removed assertions, changed value and skip marker in one file', () => {
	const result = loosenedTestFacts([
		source('test/cart.test.ts', [
			['ctx', "it('adds an item', () => {"],
			['del', '	expect(total).toBe(90)'],
			['add', '	expect(total).toBe(100)'],
			['del', '	expect(items).toHaveLength(2)'],
			['ctx', '})'],
			['del', "it('rejects an empty cart', () => {"],
			['del', '	expect(() => checkout([])).toThrow()'],
			['del', '})'],
			['add', "it.skip('applies the discount', () => {"],
			['del', "it('applies the discount', () => {"],
		]),
	])
	assert.ok(result)
	assert.equal(result.facts.length, 1)
	assert.equal(result.facts[0].kind, 'loosened')
	assert.deepEqual(result.facts[0].fileKeys, ['test/cart.test.ts'])
	assert.equal(
		result.facts[0].text,
		[
			'test/cart.test.ts:',
			'- 1 test removed: "rejects an empty cart"',
			'- 2 fewer assertions than before; removed:',
			'  - expect(items).toHaveLength(2)',
			'  - expect(() => checkout([])).toThrow()',
			'- a literal value changed in 1 assertion (old → new):',
			'  - line 2: expect(total).toBe(90) → expect(total).toBe(100)',
			'- 1 skip marker added:',
			"  - line 4: it.skip('applies the discount', () => {",
		].join('\n'),
	)
	assert.equal(
		result.summary,
		'1 test removed, 2 assertions removed, 1 assertion value changed and 1 skip marker added in 1 test file; the reviewer was pointed at them.',
	)
})

test('loosened tests: a test moved to another file is not listed, a deleted file names its tests', () => {
	const moved = loosenedTestFacts([
		source(
			'tests/test_old.py',
			[
				['del', 'def test_total(self):'],
				['del', '    assert total == 90'],
			],
			'deleted',
		),
		source(
			'tests/test_new.py',
			[
				['add', 'def test_total(self):'],
				['add', '    assert total == 90'],
			],
			'added',
		),
	])
	assert.equal(moved, null)

	const deleted = loosenedTestFacts([
		source(
			'tests/CartTest.php',
			[
				['del', '    /** @test */'],
				['del', '    public function it_rejects_an_empty_cart()'],
				['del', '        $this->assertSame(90, $total);'],
				['del', '    public function test_total()'],
				['del', '        $this->assertTrue($ok);'],
			],
			'deleted',
		),
	])
	assert.equal(deleted?.facts[0].text, 'tests/CartTest.php (deleted):\n- 2 tests removed: "it_rejects_an_empty_cart", "test_total"')
})

test('loosened tests: quiet for rewrites, renames, comments and files that are not tests', () => {
	// Same number of assertions, one test renamed, an assertion commented out counts as removed.
	assert.equal(
		loosenedTestFacts([
			source('src/a.test.ts', [
				['del', "it('adds', () => {"],
				['add', "it('adds two numbers', () => {"],
				['del', '	expect(a).toBe(1)'],
				['add', '	expect(sum).toEqual(one)'],
				['add', '	const skipped = list.skip(2)'],
			]),
			source('src/cart.ts', [
				['del', 'assert(total > 0)'],
				['add', "it.skip('x')"],
			]),
		]),
		null,
	)
	const commented = loosenedTestFacts([
		source('a_test.go', [
			['del', '	require.Equal(t, 90, total)'],
			['add', '	// require.Equal(t, 90, total)'],
		]),
	])
	assert.match(commented!.facts[0].text, /1 fewer assertion than before; removed:\n {2}- require\.Equal\(t, 90, total\)/)
})

test('loosened tests: skip markers in other languages, annotated test names', () => {
	const skips = loosenedTestFacts([
		source('tests/test_a.py', [
			['add', '@pytest.mark.skip(reason="flaky")'],
			['add', '    model.fit(x)'],
		]),
		source('a_test.go', [['add', '	t.Skip("later")']]),
		source('src/test/java/ATest.java', [
			['add', '@Disabled'],
			['del', '@Test'],
			['del', 'void rejectsEmpty() {'],
		]),
	])
	assert.deepEqual(
		skips!.facts.map((f) => f.text),
		[
			'tests/test_a.py:\n- 1 skip marker added:\n  - line 1: @pytest.mark.skip(reason="flaky")',
			'a_test.go:\n- 1 skip marker added:\n  - line 1: t.Skip("later")',
			'src/test/java/ATest.java:\n- 1 test removed: "rejectsEmpty"\n- 1 skip marker added:\n  - line 1: @Disabled',
		],
	)
})

test('loosened tests: the fact also reaches the changed code the test imports', () => {
	const fact = { kind: 'loosened' as const, title: 't', text: 'x', fileKeys: ['test/cart.test.ts'] }
	const other = { kind: 'coverage' as const, title: 't', text: 'x', fileKeys: ['src/a.ts'] }
	const importers = [
		{ fileKey: 'src/cart.ts', path: 'src/cart.ts', importers: [], tests: ['test/cart.test.ts'], stale: [] },
		{ fileKey: 'src/other.ts', path: 'src/other.ts', importers: [], tests: ['test/other.test.ts'], stale: [] },
	]
	assert.deepEqual(reachTestedCode([fact, other], importers), [{ ...fact, fileKeys: ['test/cart.test.ts', 'src/cart.ts'] }, other])
})
