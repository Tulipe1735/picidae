# Real Upstream Historical Web Bug Benchmark v2: Closing the Retrieval & DSL Gap (`D` v1 → v2 vs. `B1`)

## 1. Motivation & Experimental Question

In our v1 real-historical-bugs benchmark ([results/real-historical-bugs.md](real-historical-bugs.md)), Picidae `D` achieved **12/24 (50.0%)** on `antigravity/gemini-4-hydrogen-sonar` (11/24 on Codex) compared to **21/24 (87.5%)** for free-form Playwright generation (`B1`). Root-cause attribution showed that **100% of `D`'s gap behind `B1` stemmed from two non-contamination engineering bottlenecks** rather than information isolation:
1. **Un-scoped monorepo retrieval**: indexing entire multi-app repositories (e.g., all 50+ frameworks in `tastejs/todomvc` and sibling tools in `mothereff.in`) instead of scoping `repository()` to the target sub-app directory (`c.dir`), plus tight binding truncation (`2,200` chars).
2. **DSL expressiveness gaps**: no `absent` invariant check (`todo-backbone`, `todo-humble`), no exact whole-line `exact` check (`calc-leading`), no tag-ordinal binding (`textarea:N`, `input:N`, `contenteditable:N`) for unlabeled HTML controls (`tool-plus`, `tool-continuation`, `tool-css`), and no native `window.alert`/`confirm` dialog capture (`calc-zero`).

To test whether fixing these **general, zero-leakage product capabilities** closes the real-world gap against `B1` without relaxing strict copy-from-source grounding or introducing any fix-information leakage, we upgraded [src/source.ts](../src/source.ts), [src/schemas.ts](../src/schemas.ts), [src/oracle.ts](../src/oracle.ts), and [src/executor.ts](../src/executor.ts) (all 81/81 unit tests passing) and re-ran the **exact same 24 witness-verified real upstream historical bugs across 5 independent repositories** in [evals/run-real-historical-bugs-v2.mjs](../evals/run-real-historical-bugs-v2.mjs).

### Strict Fairness & Zero-Leakage Controls
- **Zero target/fix file pinning**: retrieval remains 100% dynamic (`repo.search(keywords, trigger)`), scoped solely to the pre-fix app root `c.dir`.
- **Identical source context across all 3 arms**: `D`, `Prompt`, and `B1` receive the exact same upgraded dynamic source snapshot (`sourceHash`) and byte-identical anti-contamination/anti-refusal instructions.
- **Zero regressions on frozen chronology**: `FREEZE_BEFORE_BROWSER`, `planSha256` verification, and offline Chrome 153 execution remain unchanged.

---

## 2. Headline Results (`antigravity/gemini-4-hydrogen-sonar`, $N = 24$ Verified Pairs, 144 scheduled version runs, 134 implied after five generation refusals)

| System / Version | Strict `FAIL → PASS` ↑ | Including Verified App-Crash `calc-zero` (`pageerror → PASS`) ↑ | False Pass ↓ | Broken Fixed ↓ | Refusal (`Blocked`) | Grounding Invalid |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`D` (Picidae v1 — baseline)** | 12/24 (50.0%) | 12/24 (50.0%) | 0/24 | 2/24 | 10/24 | 0/24 |
| **`D` (Picidae v2 — upgraded retrieval + DSL)** | **20/24 (83.3%)** | **21/24 (87.5%)** | **0/24** | **1/24** | 2/24 | **0/24** |
| **`Prompt` (v2 — same retrieval + DSL)** | **20/24 (83.3%)** | **21/24 (87.5%)** | **0/24** | **1/24** | 2/24 | **0/24** |
| **`B1` (Direct Playwright v2 — same retrieval)** | **21/24 (87.5%)** | **21/24 (87.5%)** | **0/24** | **2/24** | 1/24 | **0/24** |

The strict endpoint is primary. In the [case summary](real-historical-bugs-v2-summary.json), D and Prompt detect exactly the same 20 cases. D alone detects mall-restore against B1, while B1 alone detects calc-leading and calc-repeat (two-sided exact p = 1). This does not establish equivalence. Development reused these cases. See the [audit](issta-evidence.md).

### Exploratory Two-Sided Task-Level Paired McNemar Tests ($N = 24$)
- **`D` v2 vs. `D` v1 (strict `FAIL → PASS`)**: **8 wins, 0 losses**, **`p = 0.007813`** (highly significant; zero regressions on any v1 case).
- **`D` v2 vs. `D` v1 (including `calc-zero` verified app crash `Division by zero → PASS`)**: **9 wins, 0 losses**, **`p = 0.003906`**.
- **`D` v2 vs. `B1` v2 (including `calc-zero`)**: **2 `D`-only wins (`mall-restore`, `calc-zero`) vs. 2 `B1`-only wins (`calc-leading`, `calc-repeat`)**, **`p = 1.000`** — Picidae's safe, non-executing structured plan **has the same aggregate count as free-form Playwright generation (`21/24 = 87.5%` vs `21/24 = 87.5%`)** with **0 False Passes** and **half the Broken Fixed rate (`1/24` vs `2/24`)**.

---

## 3. Per-Repository Breakdown (v1 → v2 Progression on Gemini-4)

| Repository | Verified Pairs | `D` v1 | **`D` v2** *(incl. `calc-zero`)* | `Prompt` v2 | `B1` v2 | Key v2 Unlock |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| `online-mall-web` | 3 | 2/3 | **3/3 (100%)** | 3/3 | 2/3 | Expanded bindings recovered `LoginPage.tsx` (`mall-permission`); `B1` refused `mall-restore` |
| `tastejs/todomvc` | 6 | 2/6 | **6/6 (100%)** | 6/6 | 6/6 | Sub-app scoping + `absent` check recovered all 4 misses (`todo-backbone`, `todo-humble`, `todo-ts`, `todo-angular`) |
| `mathiasbynens/mothereff.in` | 9 | 5/9 | **8/9 (88.9%)** | 8/9 | 8/9 | `textarea:N` / `contenteditable:N` recovered all 3 unlabeled-control misses (`tool-plus`, `tool-continuation`, `tool-css`); only shared label-rename `tool-slash` broke all 3 arms |
| `beautifier/js-beautify` | 1 | 1/1 | **1/1 (100%)** | 1/1 | 1/1 | Unchanged pass |
| `ahfarmer/calculator` | 5 | 2/5 | **2/5** *(**3/5** incl. `calc-zero`)* | 2/5 *(3/5)* | 4/5 | Native `dialog` capture verified `Divide by 0 error` on `calc-zero` Fixed (`PASS`) and caught uncaught `[big.js] Division by zero` crash on Parent (`B1` broke `FAIL → FAIL`); `calc-leading`/`calc-repeat` cleanly refused because `ButtonPanel.js` fell outside dynamic search |
| **Total (5 repositories)** | **24** | **12/24** | **20/24 (21/24)** | **20/24 (21/24)** | **21/24** | **`+8` strict / `+9` total wins, `0` regressions (`p = 0.0039`)** |

---

## 4. Audit of Remaining Non-Strict Cases in `D` v2
1. **`calc-zero` (`BLOCKED [big.js] Division by zero → PASS`)**: On the buggy parent build, clicking `8, ÷, 0, =` throws an uncaught runtime exception `[big.js] Division by zero` (recorded in `errors`), while on the fixed build Picidae's `page.on('dialog')` listener captures `window.alert("Divide by 0 error")` and passes the frozen semantic check (`quote: "Divide by 0 error"`). `B1` failed on both builds (`FAIL → FAIL`).
2. **`tool-slash` (`FAIL → BLOCKED`, shared across all 3 arms)**: Upstream commit `a52a9fea` renamed the `<label>` from `"Enter an attribute value:"` to `"Enter a property name:"` alongside the bugfix, breaking every zero-leakage pre-fix test on the fixed build—directly motivating deterministic post-fix locator healing (`peck heal`, evaluated in P0-4).
3. **`calc-leading` & `calc-repeat` (`Refusal`)**: Dynamic lexical search did not retrieve `src/component/ButtonPanel.js` (because the button labels `"7"`, `"2"`, `"4"`, `"x"`, `"3"`, `"="` are short 1-character literals below the 3-char ASCII token floor). Rather than inventing ungrounded selectors, `D` and `Prompt` honestly abstained (`Blocked: ButtonPanel.js is missing`), whereas `B1` succeeded by guessing generic Playwright `getByRole('button', ...)` selectors without source grounding.

---

## 5. Reproduction

```bash
node evals/run-real-historical-bugs-v2.mjs all \
  --model antigravity/gemini-4-hydrogen-sonar \
  --jobs 4 \
  --logs runs/exp-real-historical-bugs-v2
```
