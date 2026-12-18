# P0-3 Control Study: Premature Refusal & LLM Static Code Review vs. Executable E2E Verification

## 1. Research Question (Addressing the Reviewer Counter-Argument)

When a code-aware test generator sees a defective implementation alongside the expected outcome and refuses with an explanation such as *"The code renders an 8-digit phone prompt, so the 11-digit expectation cannot be verified"*, a sharp reviewer may ask:

> **Reviewer question:** *The model already read the buggy code and correctly identified the bug—why count that refusal as a failure? Isn't premature refusal (or LLM static code review) simply another way of finding the bug?*

To evaluate this rigorously, [evals/eval-static-review.mjs](../evals/eval-static-review.mjs) evaluates an LLM static code reviewer on **both the Buggy build (24 mutants) and the matched Clean/Fixed build (24 negative controls)** across all 24 `online-mall/web` tasks ([evals/mall-mutants-24.json](../evals/mall-mutants-24.json)), using the exact same `R2 pinned` source context budget (`mutatedLineVisible = 24/24`) as the 2×2 experiment, across two frontier models (`codex/gpt-6.2-sol` and `antigravity/gemini-4-hydrogen-sonar`; **96 static reviews total**).

---

## 2. Main Quantitative Comparison (24 Clean/Buggy Pairs × 2 Frontier Models)

| Method | Model | Buggy Caught ↑<br>(`BUG_FOUND` / `FAIL`) | Clean Certified ↑<br>(`PASS`) | Clean `UNCERTAIN` ↓<br>(Cannot Certify Fix) | Clean False Alarm ↓<br>(`FP`) | **Paired Discrimination ↑**<br>(`Clean PASS & Buggy FAIL`) | Executable Tests ↑ | Auto `--recheck` ↑ |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **LLM Static Code Review** ([log](../runs/exp-static-review-gpt62sol.json)) | `codex/gpt-6.2-sol` | **24/24** (100.0%) | **4/24** (16.7%) | **20/24 (83.3%)** | 0/24 (CI₉₅ ≤ 14.3%) | **4/24 (16.7%)** | **0/24** | **0/24** |
| **LLM Static Code Review** ([log](../runs/exp-static-review-gemini4.json)) | `gemini-4-hydrogen` | **24/24** (100.0%) | **10/24** (41.7%) | **14/24 (58.3%)** | 0/24 (CI₉₅ ≤ 14.3%) | **10/24 (41.7%)** | **0/24** | **0/24** |
| **Original Coupled Refusal (`A`)** | `codex/gpt-6.2-sol` | 20/24 *(refusal)* + 3/24 *(test)* | 3/24 *(test only)* | — | — | **3/24 (12.5%)** *(executable)* | 3/24 | 3/24 |
| **Picidae (`D` / `E2`)** | `codex/gpt-6.2-sol` | 22/24 (91.7%) | **22/24 (91.7%)** | **0/24** | 0/24 | **22/24 (91.7%)** | **22/24** | **22/24** |
| **Picidae (`D` / `E2`)** | `gemini-4-hydrogen` | 23/24 (95.8%) | **23/24 (95.8%)** | **0/24** | 0/24 | **23/24 (95.8%)** | **23/24** | **23/24** |

---

## 3. Key Empirical Finding: The Asymmetry of Static Falsification vs. Runtime Certification

The paired Clean/Buggy control reveals a fundamental structural asymmetry between static inspection (including premature refusal) and executable E2E verification:

1. **Buggy falsification is local (`24/24` static TP under pinned R2):** When the mutated line is pinned directly inside the source excerpt, a frontier model can often falsify the buggy build locally from a single contradictory line (e.g., an altered literal copy `"请填写 8 位短号"` or `false && failure`).
2. **Fix certification is global (`20/24` = 83.3% GPT and `14/24` = 58.3% Gemini `UNCERTAIN` on Clean):** Once the bug is fixed (Clean build), the exact same static reviewer **cannot certify that the requirement actually passes** on the vast majority of tasks. Representative clean-build responses from the raw logs:
   - **`RM01`–`RM03` (GPT & Gemini Clean → `UNCERTAIN`):** Both models observe `sendCode()` calling `normalizePhone(draft.phone)`, but cannot verify end-to-end compliance because `normalizePhone`'s implementation, form state hooks, and transport layer sit outside the local page excerpt.
   - **`RM04` (GPT Clean → `UNCERTAIN`):** Observes `set("agreed")` on the checkbox handler, but cannot verify statically that `set` updates `draft.agreed` and triggers the expected checked DOM state.
   - **`RM05`–`RM07` (GPT Clean → `UNCERTAIN`):** Cannot certify `loginTarget()` validation, shared `request()` URL prefixing (`/api/...`), or runtime HTTP/navigation behavior from static page excerpts alone.
3. **Zero regression artifacts (`0/24` executable tests, `0/24` automated `--recheck`):** Even on the subset where static review succeeds (`4/24` GPT, `10/24` Gemini), it yields no runnable browser test and cannot serve as a deterministic CI regression gate or automated post-fix verification (`--recheck`).
4. **Executable E2E verification closes the loop:** Using the **exact same source excerpt budget** that leaves static review `UNCERTAIN` on 58%–83% of clean builds, Picidae only needs the excerpt to anchor entry routes and UI controls—delegating full behavioral, helper, network, and DOM certification to real browser execution—achieving **22/24 (91.7%)** on GPT and **23/24 (95.8%)** on Gemini paired discrimination with **zero clean `UNCERTAIN` outcomes** and reusable regression plans.

---

## 4. Reproduction

```bash
node evals/eval-static-review.mjs --provider openai --model codex/gpt-6.2-sol --out runs/exp-static-review-gpt62sol.json
node evals/eval-static-review.mjs --provider openai --model antigravity/gemini-4-hydrogen-sonar --out runs/exp-static-review-gemini4.json
```
