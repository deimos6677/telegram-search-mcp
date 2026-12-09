# Eval

There are two evaluations. Both run on the synthetic demo dataset (`npm run demo`) and are fully reproducible.

## 1. Verifier stress test: deterministic, no AI

```bash
npx tsx eval/perturb.ts
```

The script samples a real quote from every message in the demo index (CJK and Latin; long enough to prove something).
For each quote it builds the variants a careless model tends to produce, then checks that `verify_citations` labels each one correctly.

| case | n | handled as expected |
|---|---|---|
| real: curly quotes / case / spacing | 117 | 117/117 (100.0%) |
| real: ellipsis join | 20 | 20/20 (100.0%) |
| real: exact | 117 | 117/117 (100.0%) |
| too short to prove anything (2 words) | 117 | 117/117 (100.0%) |
| wrong: misattributed sender | 102 | 102/102 (100.0%) |
| wrong: negation inserted | 90 | 90/90 (100.0%) |
| wrong: number changed | 16 | 16/16 (100.0%) |
| wrong: one word changed | 75 | 75/75 (100.0%) |
| wrong: right quote, wrong message id | 47 | 47/47 (100.0%) (found_in points to the right message: 46/47) |
| wrong: 不 inserted (CJK negation) | 27 | 27/27 (100.0%) |

- **0 false rejects** on 254 real quotes, including curly quotes, upper case, doubled spaces and `…` joins.
- **100 % caught** across 5 kinds of plausible-but-wrong quotes (357 cases).
- In the one `found_in` miss, the quoted text appears in 5 identical messages and `found_in` lists 3 of them.

## 2. Agent eval: real MCP, fresh agents

- **Subjects.** Claude Sonnet and Claude Haiku, run as fresh agents with no prior context.
- **Tools.** Only the Receipts MCP tools. Calls go through `scripts/mcp-call.ts`, which speaks real stdio MCP and logs every call.
- **Conditions.** `on` gives the full [AGENTS.md](../AGENTS.md) protocol. `off` gives the same protocol without step 4: `verify_citations` is disabled and the agent is not told to verify. Both conditions are told to read threads and to quote in the original language.
- **Questions.** [`questions.json`](questions.json), with traps:
  - a superseded number (q2);
  - a reassigned owner (q3);
  - an opinion that looks like a decision (q1);
  - a promise with no follow-up (q6);
  - a changed deadline (q8);
  - cross-language questions (q9–q11): Chinese questions over English chats, and the reverse.
- **Grading.** [`grade.ts`](grade.ts) does not use `src/verify.ts`. It checks every quote shown against the raw stored text with its own simpler matcher, then reports raw counts.
- **Key facts.** Each answer is scored on regex "key facts".

The key-fact patterns were widened once, *after* reading the first run's answers. The original patterns marked correct answers as wrong: one flagged a superseded quote that appeared in the Receipts list, and another missed "Not that I can find". All raw answers and MCP call logs are in [`runs/`](runs/), so anyone can re-grade them.

```bash
npx tsx eval/grade.ts eval/runs/*.json
```

**Results (2026-12-09, 8 runs, 22 answers per model, 118 quotes shown):**

| condition | answers with all key facts | key facts covered | quotes shown | exact in cited msg | wrong sender | wrong msg id (quote exists elsewhere) | not in any message | tool calls (search / read / verify) |
|---|---|---|---|---|---|---|---|---|
| sonnet-off | 8/8 | 16/16 | 21 | 21 | 0 | 0 | 0 | 12 / 7 / 0 |
| sonnet-on | 8/8 | 16/16 | 18 | 18 | 0 | 0 | 0 | 19 / 7 / 2 |
| haiku-off | 8/8 | 16/16 | 19 | 18 | 0 | 1 | 0 | 19 / 19 / 0 |
| haiku-on | 7/8 | 15/16 | 17 | 17 | 0 | 0 | 0 | 28 / 9 / 1 |
| sonnet-off-xl | 3/3 | 8/8 | 11 | 11 | 0 | 0 | 0 | 6 / 3 / 0 |
| sonnet-on-xl | 3/3 | 8/8 | 10 | 10 | 0 | 0 | 0 | 4 / 3 / 1 |
| haiku-off-xl | 3/3 | 8/8 | 11 | 11 | 0 | 0 | 0 | 10 / 5 / 0 |
| haiku-on-xl | 3/3 | 8/8 | 11 | 11 | 0 | 0 | 0 | 10 / 4 / 1 |

**What this shows, and what it doesn't:**

- **The protocol already prevents most failures.** Across all 8 runs, no answer fell for a trap: superseded numbers, a reassigned owner and a changed deadline were all handled. Of 118 quotes shown, 117 were exact.
- **The single bad citation is the kind `verify_citations` exists for.** In Haiku with verification off, the words were real but attributed to the wrong message id. In the stress test the verifier flags this case 47/47 times, and in 46 of them `found_in` points to the right message.
- **With verification on, the verifier flagged nothing.** It confirmed all 55 quotes it was given, and one more quote reached a final answer without being re-checked. So on this small, clean dataset, these runs show **no measurable improvement from verification**. They do show that verification costs one tool call and raises no false alarms. The eval is too small (22 answers per model) to claim an error-rate reduction, and we don't claim one.
- One answer (haiku-on q1) left out one of the two documented reasons, which counts as an incomplete answer, not a citation error.
