import { z } from 'zod'
import { FINDING_LEVELS, RAISED_OUTCOMES, REACH_VERDICTS, REACHES, REVIEW_RULES, TEST_PATTERNS } from '../../shared/types.ts'

// Runtime validation schema. Length, content and budget limits are enforced afterwards in findings.ts.
// `default` is stripped from the wire schema (strict modes reject it); it only lets validation accept answers without the field.
// Endpoints that don't enforce the schema (JSON mode, some gateways) drop fields, so a missing null or empty list is
// read as one rather than failing the whole answer.
export const modelFindingSchema = z.object({
	excerpt_id: z.string().describe('Identifier of the supplied excerpt that contains the problem, e.g. "E3".'),
	file_path: z.string().describe('Path of the file on the chosen side, exactly as shown in the excerpt header.'),
	side: z.enum(['old', 'new']).describe('"new" for added or unchanged lines in the head version, "old" for deleted lines.'),
	start_line: z.int().describe('First line number on the chosen side (inclusive).'),
	end_line: z.int().describe('Last line number on the chosen side (inclusive).'),
	category: z
		.enum([
			'bug',
			'invariant',
			'security',
			'error-handling',
			'performance',
			'resilience',
			'breaking-change',
			'file-split',
			'over-engineered',
			'explained-not-fixed',
			'convention',
			'misleading-name',
			'test-value',
			'residue',
			'drift',
		])
		.describe('The one rule this finding falls under.'),
	signature: z.int().nullable().default(null).describe('For category "residue": the signature number 1-6. Otherwise null.'),
	test_pattern: z
		.enum(TEST_PATTERNS)
		.nullable()
		.default(null)
		.describe('For category "test-value": how the test fails to protect what it claims. Otherwise null.'),
	severity: z.enum(FINDING_LEVELS).describe('One of the levels the instructions allow.'),
	title: z.string().describe('Concise summary, at most about 12 words.'),
	body: z
		.string()
		.describe(
			'The comment a reviewer would post: the result someone can see first, then a plain explanation, the evidence, and one question or change.',
		),
	reasoning: z.string().describe('One sentence: why this was flagged.'),
	disproof: z
		.string()
		.nullable()
		.default(null)
		.describe('For severity "blocking": the smallest concrete check that would prove this concern false. Otherwise null.'),
	reach: z
		.object({
			path: z
				.enum(REACHES)
				.describe(
					'"pr-case": it breaks what this change is for. "common-path": a path its callers commonly use. "rare-path": a rare path or another case.',
				),
			note: z
				.string()
				.describe(
					'One sentence: the case or caller it breaks, or for "rare-path" the condition it needs. Say what you took the purpose of the change to be when the description does not state it.',
				),
			loses_data: z.boolean().describe('True when the problem loses, corrupts or leaks data.'),
		})
		.nullable()
		.default(null)
		.describe('For severity "blocking": who the problem reaches. Otherwise null.'),
	background: z
		.string()
		.nullable()
		.default(null)
		.describe(
			'Plain-text context (max ~80 words) only when the finding needs a domain term, code outside the excerpts, or removed behavior. Otherwise null.',
		),
	evidence: z.string().describe('Verbatim source text copied from the cited lines, without line numbers or diff markers.'),
	raised_before: z
		.object({
			thread_id: z
				.string()
				.describe('The thread that raised the same problem: "T2" on this pull request, "O1" on the pull request it takes over.'),
			outcome: z
				.enum(RAISED_OUTCOMES)
				.describe(
					'What the thread decided: "agreed" (they accepted it should change), "rejected" (they answered that it is fine, intended or not worth it), "unanswered" (no answer yet), "unclear".',
				),
			why_again: z
				.string()
				.describe('One sentence: what is new since that thread, such as the claim it was answered with that the code shows false.'),
		})
		.nullable()
		.default(null)
		.describe('Set when a thread in the conversation already raised this problem. Otherwise null.'),
	reviewer_note: z
		.object({
			note_id: z.string().describe('The reviewer note that covers this finding, e.g. "N1".'),
			why_anyway: z.string().describe('One sentence: why the note does not settle it here.'),
		})
		.nullable()
		.default(null)
		.describe('Set when a reviewer note covers this finding and you report it anyway. Otherwise null.'),
})

export const ruleEvaluationSchema = z.object({
	rule: z.enum(REVIEW_RULES),
	near_misses: z
		.array(
			z.object({
				excerpt_id: z.string().nullable().default(null),
				line: z.int().nullable().default(null),
				note: z.string().describe('What you saw and did not report, in one sentence.'),
			}),
		)
		.default([])
		.describe('Cases you looked at under this rule and did not report. Empty if none.'),
	why: z.string().describe('One sentence: why nothing more was reported under this rule ("none observed" is fine).'),
})

export const reviewOutputSchema = z.object({
	findings: z.array(modelFindingSchema).default([]),
	evaluation: z.array(ruleEvaluationSchema).describe('Exactly one entry for every rule, in the order given, even when nothing was found.'),
	unexplained_files: z
		.array(z.object({ file_path: z.string(), why: z.string() }))
		.default([])
		.describe('Changed files in this request whose change you could not connect to the purpose of the change. Empty if none.'),
	limitations: z
		.array(z.string())
		.default([])
		.describe(
			'Missing context that kept you from deciding a rule and points at no specific problem on a changed line. A suspected problem you can place on a changed line is a "question" finding instead, when that level is allowed. Empty if none.',
		),
	outdated_docs: z
		.array(z.object({ doc_path: z.string(), line: z.int().nullable().default(null), why: z.string() }))
		.default([])
		.describe(
			'Project docs (.review/*.md, or the notes for AI agents sent as project context) that this change makes wrong without updating them. Empty if none.',
		),
	outdated_notes: z
		.array(z.object({ note_id: z.string().describe('The label, e.g. "N2".'), why: z.string() }))
		.default([])
		.describe('Reviewer notes sent with this request that this change makes false. Empty if none.'),
	reaches_outside: z
		.array(
			z.object({
				file_path: z.string(),
				line: z.int().describe('The added line, in the new version.'),
				direction: z.enum(['reads', 'writes']),
				what: z.string().describe('What it reaches, in a few words: "the system clock", "the orders table".'),
			}),
		)
		.default([])
		.describe('Places where a changed line starts reading or writing something outside its own arguments and return value. Empty if none.'),
	dropped_behaviour: z
		.array(
			z.object({
				original_path: z.string().describe('The file in the pull request this one takes over, as its change list names it.'),
				original_line: z.int().describe('The line in that pull request\'s head (version "original") that did it.'),
				what: z.string().describe('One sentence: what that pull request did there that this change no longer does.'),
			}),
		)
		.default([])
		.describe(
			'Only with the fact "What #N changed": behaviour the pull request this one takes over set out to deliver that this change drops. Empty if none.',
		),
	thread_replies: z
		.array(
			z.object({
				thread: z.string().describe('A label under "Threads to answer", e.g. "T3" or "C".'),
				stance: z.enum(['agree', 'answer']).describe('agree: the code shows they are right. answer: a question answered.'),
				reply: z.string().describe('Your comment, in Markdown, as the reviewer.'),
				closes: z.array(z.string()).default([]).describe('For "C": the T threads you agreed on. Otherwise empty.'),
			}),
		)
		.default([])
		.describe('Only for threads under "Threads to answer"; disagreeing is a finding. Empty if none.'),
})

/**
 * A narrating review (issue #299): the reviewer noted what it suspected with note_suspicion while it worked, and the
 * answer closes each one, as a finding that names it or under "suspicions". Only sent when narration is on, so the
 * answer of a run without it is unchanged.
 */
export const narratedFindingSchema = modelFindingSchema.extend({
	suspicion_id: z
		.string()
		.nullable()
		.default(null)
		.describe('The id note_suspicion gave the suspicion this finding settles, e.g. "S1". Null when you noted none for it.'),
})

export const settledSuspicionSchema = z.object({
	id: z.string().describe('The id note_suspicion gave it, e.g. "S2".'),
	outcome: z
		.enum(['cleared', 'near_miss'])
		.describe(
			'"cleared": the code shows it is not a problem. "near_miss": you could not show it either way; it is also under near_misses, or a "question" finding when that level is allowed.',
		),
	reason: z.string().describe('One sentence: what settled it, or what you could not see.'),
	evidence: z
		.string()
		.nullable()
		.default(null)
		.describe('For "cleared": the path:line of the code that shows it is fine, from code you were given or read. Otherwise null.'),
})

export const narratedOutputSchema = reviewOutputSchema.extend({
	findings: z.array(narratedFindingSchema).default([]),
	suspicions: z
		.array(settledSuspicionSchema)
		.default([])
		.describe('Every suspicion you noted that is not settled by a finding with its suspicion_id. Empty if none.'),
})

/** The answer with each finding left unchecked, so one malformed finding is rejected on its own instead of failing the rest. */
export const reviewEnvelopeSchema = reviewOutputSchema.extend({
	findings: z.array(z.unknown()).default([]),
	suspicions: z.array(z.unknown()).default([]),
})

export type ModelFinding = z.infer<typeof modelFindingSchema>
export type NarratedFinding = z.infer<typeof narratedFindingSchema>
export type ReviewOutput = z.input<typeof reviewOutputSchema> // outdated_docs may be missing from older or partial answers

export const SCHEMA_NAME = 'code_review_findings'

/**
 * The wire schema sent to providers: the same shape as `reviewOutputSchema`, restricted to the JSON Schema subset
 * accepted by every supported structured-output implementation (no `$schema`, no numeric bounds, every property
 * required, `additionalProperties: false`).
 */
export const REVIEW_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(reviewOutputSchema, { target: 'draft-7' }))
export const NARRATED_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(narratedOutputSchema, { target: 'draft-7' }))

function portable(node: unknown): Record<string, unknown> {
	if (Array.isArray(node)) return node.map(portable) as unknown as Record<string, unknown>
	if (!node || typeof node !== 'object') return node as Record<string, unknown>
	const out: Record<string, unknown> = {}
	for (const [k, v] of Object.entries(node)) {
		if (k === '$schema' || k === 'default' || k === 'minimum' || k === 'maximum' || k === 'exclusiveMinimum' || k === 'exclusiveMaximum')
			continue
		out[k] = portable(v)
	}
	return out
}

/** The answer to a question about one finding. */
export const answerSchema = z.object({
	answer: z.string().describe('The reply to the question, in plain words, citing the code where it helps.'),
	verdict: z
		.enum(['holds', 'wrong', 'unsure'])
		.describe(
			'"holds": the finding is still right. "wrong": the question or the code shows it is not a problem. "unsure": it cannot be settled from the supplied code.',
		),
	level: z.enum(FINDING_LEVELS).nullable().describe('The level you would give the finding now, or null if it is wrong.'),
})
export type ModelAnswer = z.infer<typeof answerSchema>
export const ANSWER_SCHEMA_NAME = 'finding_answer'
export const ANSWER_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(answerSchema, { target: 'draft-7' }))

/** The answer to a question about lines of code you selected. */
export const explainSchema = z.object({
	answer: z.string().describe('The reply to the question, in plain words, citing the code by line number where it helps.'),
})
export const EXPLAIN_SCHEMA_NAME = 'code_answer'
export const EXPLAIN_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(explainSchema, { target: 'draft-7' }))

/** The conclusion on a whole change, or an answer in the conversation about it. */
const mergeVerdictSchema = z.object({
	score: z.number().describe('Your final merge score, 0 to 100: how safe it is to merge as it is.'),
	why: z.string().describe('Why, in one to three short sentences: what you saw in the code that the data score does or does not capture.'),
})
export const conclusionSchema = z.object({
	markdown: z.string().describe('The conclusion, or the answer to the follow-up question, in Markdown.'),
	merge: mergeVerdictSchema
		.nullable()
		.describe('The conclusion only, when it was given a data merge score: your final score. Null in answers.'),
})
// Parsed leniently: a model that leaves `merge` out, or gets it wrong, still gives a conclusion, only without a score.
export const conclusionParseSchema = conclusionSchema.extend({ merge: mergeVerdictSchema.nullable().catch(null) })
export const CONCLUSION_SCHEMA_NAME = 'change_conclusion'
export const CONCLUSION_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(conclusionSchema, { target: 'draft-7' }))

/** One commit's diff read against its message. */
export const commitCheckSchema = z.object({
	verdict: z
		.enum(['matches', 'partly', 'differs'])
		.describe(
			'"matches": the diff does what the message says and nothing else of note. "partly": mostly, with gaps or extras. "differs": the message and the diff tell different stories.',
		),
	summary: z.string().describe('One or two plain sentences on how the diff compares with the message.'),
	notes: z
		.array(
			z.object({
				kind: z
					.enum(['missing', 'unmentioned', 'other'])
					.describe(
						'"missing": the message says it but the diff does not do it. "unmentioned": the diff does it but the message does not say. "other": anything else worth knowing.',
					),
				text: z.string().describe('What it is, in one or two plain sentences.'),
				path: z.string().nullable().describe('The changed file it is about, as listed; null when it is about the commit as a whole.'),
				line: z.number().int().nullable().describe('A line number in the new version of that file, from the diff; null when none fits.'),
			}),
		)
		.describe('Up to eight differences between the message and the diff, most important first. Empty when it matches.'),
})
export const COMMIT_CHECK_SCHEMA_NAME = 'commit_check'
export const COMMIT_CHECK_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(commitCheckSchema, { target: 'draft-7' }))

export const overviewSchema = z.object({
	purpose: z
		.string()
		.describe('What problem the change solves and how, in two to four plain sentences. Say who or what it is for when that is known.'),
	source: z
		.enum(['stated', 'inferred', 'unclear'])
		.describe(
			'"stated": the description, an issue or the commits say it. "inferred": worked out from the code. "unclear": neither settles it.',
		),
	changes: z
		.array(z.object({ what: z.string().describe('One behavior that is different after the change.'), files: z.array(z.string()) }))
		.describe('Two to seven changes in behavior, most important first, each with the changed files (paths as listed) that do it.'),
	readingOrder: z
		.array(z.object({ path: z.string(), why: z.string().describe('Why read it at this point, in one short sentence.') }))
		.describe('Up to six changed files in the order a reviewer should read them, starting where the change begins.'),
	questions: z.array(z.string()).describe('Up to four things only the author can answer, such as intent or a trade-off. Empty when none.'),
})
export const OVERVIEW_SCHEMA_NAME = 'change_overview'
export const OVERVIEW_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(overviewSchema, { target: 'draft-7' }))

export const replySchema = z.object({
	reply: z.string().describe('Your next comment in the thread, in Markdown, written as the reviewer to the person who asked.'),
})
export const REPLY_SCHEMA_NAME = 'thread_reply'
export const REPLY_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(replySchema, { target: 'draft-7' }))

/** How you word review comments, written from your own comments (issue #135). */
export const styleSchema = z.object({
	style: z
		.string()
		.describe('The note: 4 to 12 short Markdown bullet points, in the second person, on how this developer words review comments.'),
})
export const STYLE_SCHEMA_NAME = 'review_style'
export const STYLE_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(styleSchema, { target: 'draft-7' }))

/** The summary at the top of a review you are about to submit (issue #135). */
export const summarySchema = z.object({
	summary: z.string().describe('The review summary, in Markdown, written as the reviewer to the author.'),
})
export const SUMMARY_SCHEMA_NAME = 'review_summary'
export const SUMMARY_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(summarySchema, { target: 'draft-7' }))

/** Your own summary text, rewritten, with what the code says about each reference it cites (issue #191). */
export const rewriteSchema = z.object({
	text: z.string().describe('The rewritten text, in Markdown, still written as the reviewer to the author.'),
	checks: z
		.array(
			z.object({
				ref: z.string().describe('The reference exactly as listed under "Cited code", e.g. "src/a.ts:12-14".'),
				verdict: z
					.enum(['holds', 'wrong', 'unsure'])
					.describe('"holds": the code supports what the text says there. "wrong": it shows otherwise. "unsure": it does not settle it.'),
				note: z.string().describe('One sentence: what the code at that reference shows.'),
			}),
		)
		.describe('One entry per reference listed under "Cited code".'),
})
export const REWRITE_SCHEMA_NAME = 'summary_rewrite'
export const REWRITE_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(rewriteSchema, { target: 'draft-7' }))

/** What the pull request author's replies do about another reviewer's concern (issue #195). */
export const authorReplySchema = z.object({
	kind: z
		.enum(['addressed', 'deferred', 'disagreed', 'asked', 'unrelated'])
		.describe(
			'"addressed": fixed, changed or answered, or the reviewer has since said it is fine. "deferred": agreed but put off for later. "disagreed": pushed back, not settled. "asked": asked the reviewer something not yet answered. "unrelated": anything else.',
		),
	reason: z.string().describe('One sentence quoting or naming what in the replies decides it.'),
})
export const AUTHOR_REPLY_SCHEMA_NAME = 'author_reply'
export const AUTHOR_REPLY_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(authorReplySchema, { target: 'draft-7' }))

/** Whether the pull request author's question on a posted finding asks what the comment means (issue #428). */
export const authorAskSchema = z.object({
	asked: z.boolean().describe('true when the question asks what the comment means, which case breaks, or what to change.'),
	reason: z.string().describe('One sentence quoting or naming what in the reply decides it.'),
})
export const AUTHOR_ASK_SCHEMA_NAME = 'author_ask'
export const AUTHOR_ASK_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(authorAskSchema, { target: 'draft-7' }))

/** Whether a later commit fixed a problem a merged pull request brought in, and how serious it was (issue #328). */
export const mergeFixSchema = z.object({
	level: z
		.enum(['blocking', 'should_fix', 'minor', 'not-a-fix'])
		.describe(
			'"blocking": the problem broke what the pull request was for or a path callers commonly use, was a security problem, or lost, corrupted or leaked data. "should_fix": a real problem, but on a rare path or with limited harm. "minor": no effect on what the code does, or close to none. "not-a-fix": a refactor, a new feature, or a fix for something the pull request did not bring in.',
		),
	why: z.string().describe('One or two sentences: what the problem was and why it is that level, naming the file.'),
})
export const MERGE_FIX_SCHEMA_NAME = 'merge_fix'
export const MERGE_FIX_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(mergeFixSchema, { target: 'draft-7' }))

/** The double-check of one blocking finding. */
export const verifySchema = z.object({
	verdict: z
		.enum(['holds', 'wrong', 'unsure'])
		.describe('"holds": traced through the code. "wrong": the code shows it cannot happen. "unsure": the code read does not settle it.'),
	reason: z.string().describe('One to three sentences naming the files and lines that decide it.'),
	level: z.enum(FINDING_LEVELS).nullable().describe('The level you would give the finding now, or null if it is wrong.'),
	checked: z.array(z.string()).describe('Files and line ranges read to decide, like "src/cart.ts:12-30".'),
	reach: z
		.object({
			verdict: z
				.enum(REACH_VERDICTS)
				.describe(
					'"confirmed": you traced that it hits the case the change is for, or a path its callers commonly use. "rare": it only happens on a rare path or another case. "unsure": the code read does not settle it.',
				),
			note: z.string().describe('One sentence naming the case, the caller or the condition, with file and line.'),
		})
		.nullable()
		.default(null)
		.describe('Only when the instructions ask about reach. Otherwise null.'),
})
export type ModelVerification = z.infer<typeof verifySchema>
export const VERIFY_SCHEMA_NAME = 'finding_verification'
export const VERIFY_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(verifySchema, { target: 'draft-7' }))

/** One reviewer's turn when two of a run answered a thread differently (issue #403). */
export const debateSchema = z.object({
	stance: z.enum(['holds', 'concedes']).describe('holds: the code shows you are right. concedes: the code shows the other reviewer is.'),
	reason: z.string().describe('One to three sentences: what in the code decides it, with file and line.'),
})
export const DEBATE_SCHEMA_NAME = 'reviewer_debate'
export const DEBATE_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(debateSchema, { target: 'draft-7' }))

/** Whether a finding repeats an earlier thread on its lines, asked of the reviewer that raised it (issue #403). */
export const repeatCheckSchema = z.object({
	thread: z.string().nullable().describe('The label of the thread that raised the same problem, e.g. "T3". Null when none did.'),
	outcome: z
		.enum(RAISED_OUTCOMES)
		.describe('What that thread decided: "agreed", "rejected" (answered as fine, intended or not worth it), "unanswered", "unclear".'),
	why_again: z.string().describe('One sentence: what is new since that thread. Empty when nothing is, or when no thread raised it.'),
	reply: z
		.string()
		.describe(
			'When you name a thread and something is new: your finding rewritten as your next comment in that thread, in Markdown. Otherwise empty.',
		),
})
export const REPEAT_SCHEMA_NAME = 'repeat_check'
export const REPEAT_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(repeatCheckSchema, { target: 'draft-7' }))

/** The helper model's answer to one question about the repository (issue #408). */
export const helperAnswerSchema = z.object({
	found: z.boolean().describe('True when the code you read answers the question.'),
	answer: z.string().describe('A few sentences, each fact with the file and line that shows it; or, when not found, what you looked at.'),
})
export const HELPER_SCHEMA_NAME = 'helper_answer'
export const HELPER_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(helperAnswerSchema, { target: 'draft-7' }))

/** The double-check of a near miss: was the reviewer right to let it go? */
export const nearMissCheckSchema = z.object({
	verdict: z
		.enum(['safe', 'problem', 'unsure'])
		.describe(
			'"safe": the code shows it is fine on every path. "problem": traced a real problem. "unsure": the code read does not settle it.',
		),
	reason: z.string().describe('One to three sentences naming the files and lines that decide it.'),
	checked: z.array(z.string()).describe('Files and line ranges read to decide, like "src/cart.ts:12-30".'),
	finding: modelFindingSchema.nullable().describe('With "problem": the problem as one review finding. Otherwise null.'),
})
export type ModelNearMissCheck = z.infer<typeof nearMissCheckSchema>
export const NEAR_MISS_SCHEMA_NAME = 'near_miss_check'
export const NEAR_MISS_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(nearMissCheckSchema, { target: 'draft-7' }))

/** A test that fails on the head commit while the finding holds, written on demand. */
export const reproducerSchema = z.object({
	path: z
		.string()
		.nullable()
		.describe("Where the test file goes, relative to the repository root, following the project's layout; null when no test can show it."),
	code: z.string().nullable().describe('The whole test file, ready to save; null when no test can show it.'),
	asserts: z
		.string()
		.describe(
			'One or two sentences: what the test does and why it fails now and passes once the problem is fixed. When no test can show it, why not.',
		),
})
export type ModelReproducer = z.infer<typeof reproducerSchema>
export const REPRODUCER_SCHEMA_NAME = 'finding_reproducer'
export const REPRODUCER_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(reproducerSchema, { target: 'draft-7' }))

/** Findings that describe the same underlying problem. */
export const mergeSchema = z.object({
	groups: z.array(
		z.object({
			findings: z.array(z.string()).describe('The ids of the findings in this group, e.g. ["F2", "F5"].'),
			primary: z.string().describe('The id of the finding that explains the problem best.'),
			reason: z.string().describe('One sentence naming the shared cause.'),
		}),
	),
})
export type ModelGroups = z.infer<typeof mergeSchema>
export const MERGE_SCHEMA_NAME = 'finding_groups'
export const MERGE_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(mergeSchema, { target: 'draft-7' }))

/** Pairs of findings that quote the same lines: which ones are one problem (see sameCause.ts). */
export const sameSchema = z.object({
	same: z.array(z.string()).describe('The ids of the pairs that are the same problem, e.g. ["P1", "P4"]; [] for none.'),
})
export type ModelSame = z.infer<typeof sameSchema>
export const SAME_SCHEMA_NAME = 'same_problem_pairs'
export const SAME_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(sameSchema, { target: 'draft-7' }))

/** Dismissed findings grouped by the problem they are about, each group with a drafted reviewer note (issue #278). */
export const noteGroupsSchema = z.object({
	groups: z
		.array(
			z.object({
				group: z.string().nullable().describe('An existing group this is, e.g. "G2"; null for a new group.'),
				dismissals: z.array(z.string()).describe('The dismissed findings in this group, e.g. ["D1", "D4"].'),
				problem: z.string().describe('What the findings are about, at most 8 words.'),
				note: z.string().describe('The note for the AI reviewer: a fact about this repository, under 300 characters.'),
				paths: z.array(z.string()).describe('Glob patterns from the repository root that cover the files of the group; [] for anywhere.'),
			}),
		)
		.default([]),
})
export const NOTE_GROUPS_SCHEMA_NAME = 'reviewer_note_groups'
export const NOTE_GROUPS_JSON_SCHEMA: Record<string, unknown> = portable(z.toJSONSchema(noteGroupsSchema, { target: 'draft-7' }))
