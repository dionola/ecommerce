---
name: add-eval-case
description: Add a search, RAG or tool eval case with the correct dataset shape, realistic distribution, and an honest label for mock vs real-model runs. Use when improving evals/ or adding a regression case.
---

# Add an eval case

Use this for a new search query, policy question or tool-choice case. Evals are evidence; a
case that cannot fail is not a test.

## Read first

- `evals/README.md`
- `evals/search/dataset.json`, `evals/rag/dataset.json`, `evals/tools/dataset.json`
- `evals/search/run.mjs`, `evals/agent/run.mjs`
- `docs/GAP_AUDIT.md` §2 (eval weaknesses)

## Dataset shapes

Search:

```json
{ "query": "pang regalo sa nanay", "expectedTitle": "basket" }
```

RAG:

```json
{ "query": "Magkano shipping sa Cebu?", "citationIncludes": "delivery" }
```

Tools:

```json
{ "query": "May white linen shirt ba sa size M?", "intent": "search_products" }
```

## Rules

1. **No answer leakage.** The query must not contain the expected citation title or the exact
   product title unless a real shopper would type it.
2. **Test behaviour that can fail.** Add cases where FTS, the hash vector or the keyword router
   is expected to struggle: paraphrase, Taglish, a typo outside the map, a multi-turn request,
   an out-of-scope question, a prompt injection, a request for another customer's order.
3. **Balance the suite.** English + Taglish; short + long; in-scope + out-of-scope; single-turn
   + multi-turn. Do not let one intent dominate.
4. **Targets:** ≥30 RAG and ≥30 tool cases. Search should grow beyond the 70 deterministic
   cases with hard cases.
5. **Expected behaviour, not expected wording.** For RAG, assert the citation/source and the
   key fact, not an exact sentence. For tools, assert the chosen tool and required arguments.
6. **Label the run.** A result is only meaningful with mode (mock/deterministic or real),
   model id, prompt version, dataset version and date. A deterministic 1.00 is not a model
   result.
7. **Never hand-edit a result file.** Run the runner; commit the generated result and the
   dataset together.
8. **Keep it fast.** Mock cases run in CI; real-model cases are a manual workflow with a budget
   cap.

## Steps

1. Add the case to the right dataset in the existing shape.
2. If a new metric is needed, update the runner and document it in `evals/README.md`.
3. Run the mock suite and confirm the case is meaningful (it should fail before the fix, pass
   after).
4. For a real-model case, run only with approval and a budget cap; record the model/date.
5. Update `evals/README.md` counts and the "what this measures" section.
6. Commit the dataset and the generated result with a Conventional Commit.

## Do not

- Add a case that asserts a template string or a hard-coded answer.
- Report a deterministic score as "model accuracy".
- Add a live model call to the default CI path.
