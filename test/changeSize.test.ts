import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeSize, sizeKind } from '../src/shared/changeSize.ts'

test('sizeKind: tests, generated and docs are told apart from source by path', () => {
	const kinds = {
		'src/billing/invoice.ts': 'source',
		'app/Http/Controllers/OrderController.php': 'source',
		'src/styles.css': 'source',
		Dockerfile: 'source', // a language nobody listed still counts as source
		'test/invoice.test.ts': 'tests',
		'tests/fixtures/orders.json': 'tests', // what a test loads is part of the tests
		'pkg/cart/cart_test.go': 'tests',
		'package-lock.json': 'other',
		'package.json': 'other',
		'docs/guide.md': 'other',
		'.github/workflows/ci.yml': 'other',
		'.gitignore': 'other',
		'vendor/lib/thing.php': 'other',
		'test/__snapshots__/app.test.ts.snap': 'other', // generated wins over its folder
	}
	for (const [path, kind] of Object.entries(kinds)) assert.equal(sizeKind(path), kind, path)
})

test('changeSize: sums lines by kind; a binary file has none and a deleted file counts by its old path', () => {
	const size = changeSize([
		{ oldPath: 'src/a.ts', newPath: 'src/a.ts', additions: 200, deletions: 30 },
		{ oldPath: null, newPath: 'test/a.test.ts', additions: 1000, deletions: 0 },
		{ oldPath: 'test/old.test.ts', newPath: null, additions: 0, deletions: 12 },
		{ oldPath: null, newPath: 'package-lock.json', additions: 40, deletions: 0 },
		{ oldPath: null, newPath: 'build/icon.png', additions: null, deletions: null },
	])
	assert.deepEqual(size, {
		source: { additions: 200, deletions: 30 },
		tests: { additions: 1000, deletions: 12 },
		other: { additions: 40, deletions: 0 },
	})
})
