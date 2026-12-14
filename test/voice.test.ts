import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askInstructions } from '../src/main/ai/ask.ts'
import { conclusionInstructions } from '../src/main/ai/conclusion.ts'
import { EXPLAIN_INSTRUCTIONS } from '../src/main/ai/explain.ts'
import { nearMissInstructions } from '../src/main/ai/nearMiss.ts'
import { SKEPTIC_STANCE } from '../src/main/ai/prompt.ts'
import { botClaimInstructions, verifyInstructions } from '../src/main/ai/verify.ts'

// The reviewer's voice (docs/architecture.md): every prompt that answers a developer's question puts the answer first.
test('every answer to a question starts with the answer', () => {
	const prompts = {
		'finding question': askInstructions(true),
		'finding question, no lookups': askInstructions(false),
		'code question': EXPLAIN_INSTRUCTIONS,
		conclusion: conclusionInstructions(true),
	}
	for (const [name, text] of Object.entries(prompts)) {
		assert.match(text, /starts? with the direct answer, then the reason/i, name)
		assert.match(text, /no filler/i, name)
	}
})

// The Skeptic: every second look at another reviewer's work is told not to agree for the sake of it.
test('every second look judges as the Skeptic: only code counts, and its reasons are blunt', () => {
	const prompts = {
		'finding double-check': verifyInstructions(true),
		'finding double-check, no lookups': verifyInstructions(false, 'should_fix'),
		'check it is fixed': verifyInstructions(true, 'blocking', 'abc123'),
		'bot thread': botClaimInstructions(true, 'coderabbitai'),
		'near miss': nearMissInstructions(true, ['blocking', 'should_fix']),
	}
	for (const [name, text] of Object.entries(prompts)) assert.ok(text.includes(SKEPTIC_STANCE), name)
	assert.match(SKEPTIC_STANCE, /Only code counts/)
	assert.match(SKEPTIC_STANCE, /a claim to check against the code, never evidence/)
	assert.match(SKEPTIC_STANCE, /How sure a text sounds tells you nothing/)
	assert.match(SKEPTIC_STANCE, /No softening words/)
	assert.match(SKEPTIC_STANCE, /never about a person/)
	// A finding it raises can be posted to a colleague's pull request, so the blunt voice stops at its own reasons.
	assert.match(prompts['near miss'], /The blunt voice is for "reason" only/)
})
