import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commentsMarkdown, findingCommentBody, findingsMarkdown } from '../src/shared/findings.ts'
import type { Anchor, Finding } from '../src/shared/types.ts'

const at = (over: Partial<Anchor>): Anchor =>
	({ fileKey: 'k', oldPath: 'src/old.ts', newPath: 'src/a.ts', side: 'new', startLine: 12, endLine: 14, excerpt: '', ...over }) as Anchor

test('findingsMarkdown: a section per finding with its location and the comment text it would post', () => {
	const f = { id: 'f1', title: 'Cache not cleared', severity: 'should_fix', body: 'The count goes stale.', anchor: at({}) } as Finding
	assert.equal(findingsMarkdown([f]), `# Findings\n\n## Cache not cleared\n\n\`src/a.ts:12-14\`\n\n${findingCommentBody(f)}\n`)
})

test('commentsMarkdown: file comments show the path, old-side comments say so, single lines have no range', () => {
	const md = commentsMarkdown([
		{ anchor: at({ side: null, startLine: null, endLine: null }), body: ' Whole file. ' },
		{ anchor: at({ side: 'old', startLine: 3, endLine: 3 }), body: 'Removed line.' },
	])
	assert.equal(md, '# Comments\n\n## `src/a.ts`\n\nWhole file.\n\n## `src/old.ts:3 (old)`\n\nRemoved line.\n')
})
