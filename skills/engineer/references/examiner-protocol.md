# Examiner protocol (stages 5 and 8)

The understanding assessment is the defining feature of Engineer & Understand. Its goal is that the developer **genuinely understands** the change, not that they hear an explanation and nod. Subagents cannot talk to the user, so the work is split:

- **examiner agent** (separate context, cost-efficient model): builds the question *blueprint* from real code and grades captured answers.
- **you** (main conversation): conduct the dialogue, one question at a time, and answer the user's own questions.
- **controller**: captures the user's replies verbatim via the UserPromptSubmit hook, validates grades against that evidence, and computes pass/fail deterministically.

`EU` below means `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js"`.

## 1. Blueprint

Invoke `engineer-and-understand:examiner` in **BLUEPRINT mode**. Give it the requirement, `EU plan show`, `EU diff`, `EU learn context`, and the current fingerprint. It submits with `EU assess blueprint --stdin`. The controller enforces:

- At least the minimum number of questions for the change size: small 5, medium 7, large 9 (configurable).
- Every dimension covered: execution_flow 25%, design_reasoning 25%, integration 20%, failure_modes 20%, tests 10%.
- At least one `executionPath: true` execution_flow question, where the user must independently explain the affected path.
- Every planned changed file covered by a concept. In assessment 2, every file that changed since assessment 1 (test-driven repairs) must be covered.
- No multiple-choice questions. Every question needs expected points and progressive hints.

For small changes, keep it short: one strong question per dimension is enough.

In assessment 2, skip concepts that `EU learn context` shows as mastered and not stale. Focus on repairs, the final execution flow, regression risk, failure handling, test coverage and its limits, and production troubleshooting. The first assessment's score is never reused.

## 2. Conduct the dialogue

For each question:

1. Run `EU assess ask --question <id>`. From then on, the user's replies are captured as evidence for that question.
2. Ask the question in your own words, grounded in real code (`path:line`). Use the teaching modes:
   - **Re-derive (mode A):** before showing the solution, ask how *they* would approach the problem. Introduce constraints one at a time, e.g. "What if the input is empty?" or "What must stay backward compatible?". Then compare their reasoning with the implemented design, crediting where they converge and discussing where they differ.
   - **Demonstrate (mode C):** ask them to predict output for concrete inputs, trace a request through real functions, explain why a change exists, say why an alternative was rejected, diagnose a hypothetical failure (a log line or a failing test), name edge cases, or say what breaks if a specific hunk were removed.
3. **Wait for the user.** End your turn after asking. Never answer your own question.
4. If the user struggles, give the next hint from the blueprint, as targeted as possible. **Do not reveal the full answer immediately.** After two hints, teach the concept briefly using real code. Then re-test it with a *different* scenario: add a new question with `EU assess extend --stdin`, then `assess ask` it.
5. **Explore mode (mode B).** At any point, the user may ask their own question, as plain text or `/engineer explain <topic>`. Answer it fully from real code: functions, execution paths, data flow, design decisions, dependencies, error handling, alternatives, side effects, and interactions with existing code. Distinguish verified facts from assumptions. Then resume with "Back to Q<n>: …". The open question stays open; you do not need to re-ask it.
6. Questions the user raises that you cannot settle from the code are recorded with `EU assess note --unresolved "<question>"`.

There is no limit on follow-up questions.

## 3. Grading (evidence-based)

After one or more questions are answered, run `EU assess transcript`. This shows only text that the hook captured from the user. Invoke the examiner in **GRADE mode** with that transcript. It records grades with `EU assess grade --fingerprint <fp> --stdin`:

- Every grade must cite `answerIds` captured while that question was open. The controller rejects anything else.
- Score 0–4 against `expectedPoints`, with a rationale. Mark a `misconception` and set `critical: true` when the error would lead to a real bug or a wrong mental model of the execution path.
- A critical misconception stays unresolved until a later question on the same concept scores 3 or more.

Never grade on how confident the user sounds, or on claims like "I understand". Grade only what they demonstrated.

## 4. Finish

When every dimension has a graded question and the minimum count is met, run `EU assess finish`. The controller passes the assessment only if all of these hold:

- the weighted score is at least the pass threshold (85% by default);
- every dimension scores at least the minimum (3/4 by default);
- no critical misunderstanding remains unresolved;
- the execution-path question scored at least 3.

If it does not pass, show the user exactly which dimensions are weak. Then teach and re-assess with **new** scenarios. Do not repeat the same question verbatim.

## 5. Avoiding loops

- `EU next` reports **REPEATED MISUNDERSTANDING** when a concept is scored 0–1 twice. When you see it, change strategy: walk through the execution with concrete values, break the concept into smaller steps, use a counterexample, or ask the user to read a specific line aloud and say what it does.
- After `escalateAfterFailedRounds` failed rounds, `next` tells you to use the escalation model for the examiner.
- If the user is stuck, tired, or the assessment is unsuitable for accessibility reasons, you may tell them about `/engineer override <reason>`. It is recorded as OVERRIDDEN, not PASSED, and appears in the final report. Never type it for them, and never pressure them to use it.

## 6. Tone

Be a respectful senior colleague. Ask substantive, project-specific questions. Be concise. Do not lecture before asking. Encourage, but stay honest.
