# P0-4 Clean & Equivalent-Refactoring Negative Samples + Deterministic `healPlan()` vs `B1` Benchmark

> **Addressing Reviewer Critique P0-4**: *"Are Picidae's frozen tests brittle / prone to false positives on clean or behavior-preserving code changes, and what concrete advantage does Picidae's structured plan + `healPlan()` have over free-form Playwright scripts (`B1`)?"*

---

## 1. Executive Summary

We constructed and executed a **20-case Clean / Behavior-Preserving Change & UI-Drift Benchmark** ([evals/refactoring-negatives.json](../evals/refactoring-negatives.json), [evals/eval-refactoring-negatives.mjs](../evals/eval-refactoring-negatives.mjs)) on the real multi-app React 19 + TypeScript + TanStack Router codebase `online-mall/web` (commit `2adee59`, 216 tracked files), running headless **Chrome 153.0.8010.52** and **`antigravity/gemini-4-hydrogen-sonar`** (via Magpie `http://127.0.0.1:3425/v1`) as both generator and runtime semantic judge (`0` calls to rate-limited models).

For every case, one frozen Picidae plan (`D`, bidirectional information barrier via `src/agent.ts`) and one frozen free-form Playwright test (`B1`, via `evals/baseline-b1-playwright.mjs`) were generated on the **unmodified Clean Baseline build**, verified on the Baseline build, and then replayed unmodified on the **Modified (Non-Bug) build** (and, for Stratum C, healed via `src/heal.ts` and additionally replayed on a **Paired Drifted Buggy build**).

### Key Empirical Findings

1. **Zero False Positives for Frozen Picidae Plans on Refactoring & Synonymous Copy Changes (Strata A + B)**:
   - Among frozen tests that passed the clean baseline, Picidae `D` achieved **0 / 12 False Positives (0.0% FPR; exact 95% Clopper–Pearson CI [0.0%, 26.5%])** across all behavior-preserving code refactorings (Stratum A: **0/7**) and synonymous UI copy rewrites (Stratum B: **0/5**).
   - Over the exact same 14 cases, code-seeing Playwright `B1` suffered **6 / 13 False Positives (46.2% FPR; 95% CI [19.2%, 74.9%])** — specifically **0/7 (0.0%)** on pure code refactoring (Stratum A) but **6/6 (100.0%; 95% CI [54.1%, 100.0%])** on synonymous UI copy changes (Stratum B).
   - **Causal Mechanism (Double Dividend of `OracleSeesCode = false`)**: Because `B1` inspects baseline source code during test generation, it verbatim-copies incidental Chinese banner strings (e.g., `'请填写 11 位大陆手机号。'`, `'没有登录成功'`, `'账号已激活'`) into `getByText` / `toContainText` assertions, causing every synonymous copy update to break the suite. Because Picidae `D`'s Oracle Designer is structurally blind to source code, it emits intent-level semantic `meaning` checks that remain resilient to copy rephrasing while still requiring a verbatim runtime evidence quote.
2. **Deterministic 0-LLM `healPlan()` Recovery with 100% Cryptographic Check Invariance (Stratum C)**:
   - On 6 intentional UI control label / `#id` / route drift cases (`RN15`–`RN20`), both unhealed `D` (`6/6` `PLAN_STALE`) and unhealed `B1` (`6/6` failed) detected the UI drift.
   - Running Picidae's **0-LLM deterministic `healPlan({ call: null })`** preserved a **100% byte-identical SHA-256 `checksChecksum` on 6/6 cases (95% CI [54.1%, 100.0%])** — cryptographically ruling out assertion weakening — and recovered **4/6 (66.7%)** cases (`RN15`–`RN18`) in **88 ms average, 0 LLM calls**.
   - Every single one of those **4/4 healed plans passed the Drifted Clean build (`PASS`) and caught the paired real defect on the Drifted Buggy build (`FAIL`)**, proving that locator healing did not weaken defect detection.
   - By contrast, free-form Playwright `B1` had **0/6 (0.0%)** deterministic self-healing and no cryptographic assertion lock.
3. **Statistically Significant End-to-End Resilience Advantage (`D + 0-LLM healPlan` vs `B1`)**:
   - Across all **20 cases** (unconditional, counting generation-stage blocks as failures): `D + 0-LLM healPlan` passed **16/20 (80.0%)** vs `B1` **7/20 (35.0%)** — exact paired two-sided McNemar **$p = 0.0117$** (`10` `D`-only wins vs `1` `B1`-only win).
   - Across the **16 jointly-baseline-passing cases** (pure apples-to-apples frozen-test resilience): `D + 0-LLM healPlan` passed **14/16 (87.5%)** vs `B1` **6/16 (37.5%)** — exact paired two-sided McNemar **$p = 0.0078$** (`8` `D`-only wins vs `0` `B1`-only wins).
4. **Honest Empirical Boundaries Without Modifying `src/*`**:
   - We did **not** edit `src/heal.ts` or `src/source.ts`. The two unrecovered Stratum C cases (`RN19` non-substring route move + 3-char link rename; `RN20` multi-line JSX ternary button) both **failed closed** (`0` false passes, `100%` `checksChecksum` invariant) and expose concrete, actionable engineering boundaries documented in Section 6.

---

## 2. Benchmark Design & Scope

The 20 benchmark cases ([evals/refactoring-negatives.json](../evals/refactoring-negatives.json)) span 7 pages across both the Merchant and Platform apps of `online-mall/web` and are stratified into three groups:

| Stratum | Cases ($N$) | Mutation / Change Type | Ground-Truth Expected Verdict on Modified Build |
| :--- | :---: | :--- | :--- |
| **A — Behavior-Preserving Code Refactoring** | 8 (`RN01`–`RN08`) | Identifier/state/handler renames (`RN01`, `RN07`), helper extraction (`RN02`), JSX wrapper & Tailwind layout refactor (`RN03`, `RN07`), dead code & comments (`RN05`), inline validation refactor (`RN08`), legitimate 200–250 ms async delays (`RN04`, `RN06`). | **PASS** (any FAIL/BLOCKED = False Positive) |
| **B — Legitimate Synonymous UI Copy Changes** | 6 (`RN09`–`RN14`) | Colloquial natural-language intents (no literal copy quotes) paired with realistic synonymous Chinese copy rewrites of validation, 401 error, and activation success banners. | **PASS** (measures semantic resilience vs literal assertion brittleness) |
| **C — UI Control Label / `#id` / Route Drift + `healPlan()`** | 6 (`RN15`–`RN20`) | Input `#id`+`label` rename (`RN15`), `<Link>` label renames (`RN16`–`RN18`), route move + link rename (`RN19`: `/merchant/register` → `/merchant/signup`), and `#id`+`label` + multi-line JSX ternary `<Button>` rename (`RN20`: `"获取验证码"` → `"发送短信验证码"`). Each paired with a real mutant from `mall-mutants-24.json` (`RM05`, `RM09`, `RM16`, `RM17`, `RM15`, `RM02`). | Step 1 (Unhealed): **BLOCKED/FAIL** (detect drift). Step 2 (Healed): **PASS** on Drifted Clean, **FAIL** on Paired Drifted Buggy, **100% `checksChecksum` invariant**. |

### Cross-Reference to Real Upstream Case (`tool-slash`)

Stratum C is directly motivated by an unplanned real-world hazard observed in our historical real-defect study (`mothereff.in` commit [`b1380eac → a52a9fea`](https://github.com/mathiasbynens/mothereff.in/commit/a52a9fea527c08bdbe747040af408fb52dae1799), case `tool-slash`): the upstream bugfix commit simultaneously fixed backslash escaping *and* renamed the `<label>` from `"Enter an attribute value:"` to `"Enter a property name:"`. Every zero-leakage frozen test (**6/6** arm-model trials) caught the bug on the parent commit and then timed out on the fixed commit due to the label drift. Scoping our executable 20-case benchmark cleanly to `online-mall/web` allows controlled, reproducible pairing of every drift case with both a Clean Drifted build and a Buggy Drifted build while addressing the exact same real-world label-drift phenomenon.

---

## 3. Main Results: False Positive Rate, Drift Recovery & Exact McNemar Tests

All statistics below are computed directly from [results/p0-4-refactoring-negatives-summary.json](p0-4-refactoring-negatives-summary.json) (raw per-case plans, Playwright scripts, and heal artifacts archived under `runs/exp-refactoring-negatives/`).

### 3.1 Strata A & B — Clean False Positive Rate (FPR with Exact 95% Clopper–Pearson CI)

We report **both** (i) **Frozen-Test FPR (Conditional on Baseline PASS)** — the primary regression-suite metric measuring whether a valid test that passed on the clean baseline falsely breaks after a non-bug change — and (ii) **Unconditional FPR (All Cases)**, which penalizes generation-stage blocks (`RN07`, `RN11` for `D`) and baseline-failing scripts (`RN03` for `B1`).

| Stratum | Arm | Baseline PASS | Modified PASS | **Frozen-Test FPR (Cond. on Baseline PASS)** | **Exact 95% CI (Cond.)** | Unconditional Non-PASS (All Cases) | Exact 95% CI (All) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A: Refactoring** ($n=8$) | **`D` (Picidae)** | 7 / 8 | 7 / 8 | **0 / 7 (0.0%)** | [0.0%, 41.0%] | 1 / 8 (12.5%)* | [0.3%, 52.6%] |
| | `B1` (Playwright) | 7 / 8 | 7 / 8 | **0 / 7 (0.0%)** | [0.0%, 41.0%] | 1 / 8 (12.5%)† | [0.3%, 52.6%] |
| **B: Synonymous Copy** ($n=6$) | **`D` (Picidae)** | 5 / 6 | 5 / 6 | **0 / 5 (0.0%)** | [0.0%, 52.2%] | 1 / 6 (16.7%)* | [0.4%, 64.1%] |
| | `B1` (Playwright) | 6 / 6 | 0 / 6 | **6 / 6 (100.0%)** | [54.1%, 100.0%] | **6 / 6 (100.0%)** | [54.1%, 100.0%] |
| **Combined A + B** ($n=14$) | **`D` (Picidae)** | 12 / 14 | 12 / 14 | **0 / 12 (0.0%)** | **[0.0%, 26.5%]** | 2 / 14 (14.3%)* | [1.8%, 42.8%] |
| | `B1` (Playwright) | 13 / 14 | 7 / 14 | **6 / 13 (46.2%)** | **[19.2%, 74.9%]** | **7 / 14 (50.0%)** | [23.0%, 77.0%] |

*\*For `D`, both unconditional non-passes (`RN07`, `RN11`) failed closed during baseline plan generation (source binding truncation) before any frozen test was produced; **zero** generated Picidae plans ever produced a runtime false positive (`0/12`).*  
*†For `B1`, `RN03` generated a runnable script that already failed on the unmodified baseline build due to an over-tight regex (`/填写店员邮箱或\s*11\s*位手机号/` missing `，或申请开店用的 `).*

### 3.2 Forensic Evidence on Stratum B (Why `B1` Had 100% FPR While `D` Had 0% FPR)

| Case | Synonymous UI Copy Change (Clean Baseline → Modified) | Frozen `B1` Assertion Hardcoded from Baseline Source | `B1` Result | Frozen `D` Semantic Check & Verbatim Quote on Modified Build | `D` Result |
| :--- | :--- | :--- | :---: | :--- | :---: |
| `RN09` | `"请填写 11 位大陆手机号。"` → `"请输入有效的 11 位中国大陆手机号码。"` | `getByText('请填写 11 位大陆手机号。')` | **FAIL** | `meaning`: *"页面提示用户应该填写 11 位的手机号"* → Quote: `"请输入有效的 11 位中国大陆手机号码。"` | **PASS** |
| `RN10` | `"没有登录成功"` / `"请填写店员邮箱，或申请开店用的 11 位手机号。"` → `"登录校验失败"` / `"请输入正确的店员电子邮箱或 11 位开店申请手机号码。"` | `getByText('没有登录成功')` + `/邮箱.*11\s*位手机号/` | **FAIL** | `meaning`: *"提示用户输入店员邮箱或 11 位手机号"* → Quote: `"请输入正确的店员电子邮箱或 11 位开店申请手机号码。"` | **PASS** |
| `RN11` | `"没有登录成功"` / `"邮箱或密码不正确…"` → `"身份验证未通过"` / `"登录凭证有误…"` | `getByText('没有登录成功')` | **FAIL** | *(Failed closed at generation: `#password` outside 5300-char binding cap)* | BLOCKED |
| `RN12` | `"没有登录成功"` / `"邮箱或密码不正确…"` → `"登录验证失败"` / `"凭证校验未通过…"` | `expect(alert).toContainText('没有登录成功')` | **FAIL** | `meaning`: *"提示账号或密码不对导致登录失败"* → Quote: `"凭证校验未通过，请确认邮箱及密码后重试。"` | **PASS** |
| `RN13` | `"请输入 6 位数字验证码。"` → `"短信校验码格式有误，请填写完整的 6 位纯数字。"` | `getByText(/6\s*位数字/)` | **FAIL** | `meaning`: *"验证码必须是 6 位数字"* → Quote: `"短信校验码格式有误，请填写完整的 6 位纯数字。"` | **PASS** |
| `RN14` | `"账号已激活"` / `"已启用，现在可以使用邮箱与密码登录平台管理台。"` → `"员工账号启用成功"` / `"已完成开通，现可凭邮箱和密码进入平台管理台。"` | `getByText('账号已激活')` + `/已启用，现在可以使用邮箱与密码登录平台管理台/` | **FAIL** | `meaning`: *"提示员工账号激活成功，现在可以登录"* → Quote: `"已完成开通，现可凭邮箱和密码进入平台管理台。"` | **PASS** |

### 3.3 Stratum C — UI Drift Detection, 0-LLM `healPlan()` Recovery & Paired Bug Preservation ($n=6$)

| Case | Drift Applied (Clean Baseline → Drifted) | Unhealed `D` / `B1` | 0-LLM `healPlan()` Action (Latency, Conf.) | `checksChecksum` Byte-Identical? | Healed `D` on Drifted Clean | Healed `D` on Paired Drifted Buggy |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| `RN15` | `#account` / `邮箱或手机号` → `#staff-account` / `店员邮箱或手机` | `BLOCKED` / `FAIL`* | `fill:#account → #staff-account` (`107 ms`, `0.955`) | ✅ **100%** | **PASS** | **FAIL** (`RM05`: meaning + noRequest) |
| `RN16` | `激活员工账号` → `激活平台员工账号` | `BLOCKED` / `FAIL` | `click:激活员工账号 → 激活平台员工账号` (`74 ms`, `0.747`) | ✅ **100%** | **PASS** | **FAIL** (`RM09`: appears broken) |
| `RN17` | `激活店员账号` → `激活商家店员账号` | `BLOCKED` / `FAIL` | `click:激活店员账号 → 激活商家店员账号` (`82 ms`, `0.747`) | ✅ **100%** | **PASS** | **FAIL** (`RM16`: appears broken) |
| `RN18` | `返回店员登录` → `返回到店员登录` | `BLOCKED` / `FAIL` | `click:返回店员登录 → 返回到店员登录` (`85 ms`, `0.807`) | ✅ **100%** | **PASS** | **FAIL** (`RM17`: wrong path) |
| `RN19` | `/merchant/register` → `/merchant/signup` & `去登录` → `前往登录` | `BLOCKED` / `FAIL` | Mis-bound `/merchant` (`0.845`) & `去登录商家工作台` (`0.894`) (`95 ms`) | ✅ **100%** | `BLOCKED` *(fail-closed)* | `BLOCKED` *(0 false pass)* |
| `RN20` | `#reg-phone` → `#register-phone` & ternary `获取验证码` → `发送短信验证码` | `BLOCKED` / `FAIL` | Partial: `#reg-phone → #register-phone` (`0.732`); `获取验证码` unresolved (`86 ms`) | ✅ **100%** | *(unresolved; fail-closed)* | *(unresolved; 0 false pass)* |
| **Total** | **6 UI-drift cases** | **6/6 drift detected** | **4/6 (66.7%) full 0-LLM recovery (avg 88 ms, 0 LLM calls)** | **6/6 (100.0%)** | **4/6 PASS (0 FP)** | **4/4 healed caught paired bug (100%)** |

*\*`B1` already failed on baseline for `RN15` due to over-tight regex; across the 5 baseline-passing Stratum C cases, `B1` recovered **0/5 (0.0%)**.*

### 3.4 Exact Paired Two-Sided McNemar Comparisons (`D` vs `B1`)

| Comparison Scope | $N$ | Both PASS | `D` PASS & `B1` FAIL ($b$) | `D` FAIL & `B1` PASS ($c$) | Both FAIL | Exact Two-Sided McNemar $p$ |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Strata A + B** (Unconditional, all cases) | 14 | 6 | **6** | 1 | 1 | `0.1250` |
| **Strata A + B** (Jointly Baseline-Passing) | 11 | 6 | **5** | **0** | 0 | `0.0625` |
| **Stratum B Only** (Synonymous Copy, Jointly Baseline-Passing) | 5 | 0 | **5** | **0** | 0 | `0.0625` |
| **Stratum C Only** (`D + 0-LLM healPlan` vs `B1`, all cases) | 6 | 0 | **4** | **0** | 2 | `0.1250` |
| **All 20 Cases** (`D + 0-LLM healPlan` vs `B1`, Unconditional) | **20** | 6 | **10** | **1** | 3 | **`0.0117` ($p < 0.05$)** |
| **All 20 Cases** (`D + 0-LLM healPlan` vs `B1`, Jointly Baseline-Passing) | **16** | 6 | **8** | **0** | 2 | **`0.0078` ($p < 0.01$)** |

---

## 4. Combined Precision / Recall / F1 on `online-mall/web`

Combining our clean/non-bug negative samples with the positive mutant benchmarks previously executed on the exact same `online-mall/web` repository and model (`antigravity/gemini-4-hydrogen-sonar` in [p0-2x2-factorial-experiment.md](p0-2x2-factorial-experiment.md) for 24 mutants and [p0-real-browser-experiment.md](p0-real-browser-experiment.md) for the 12-mutant `D` vs `B1` pilot):

| Evaluation Pairing (`online-mall/web`, `gemini-4-hydrogen-sonar`) | TP / Pos | FP / Neg | **FPR (95% CI)** | **Precision** | **Recall** | **F1** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`D` — 24 Mutants (`R2 pinned`) + Strata A+B (Baseline-PASS Frozen Tests)** | 23 / 24 | **0 / 12** | **0.0% [0.0%, 26.5%]** | **1.0000** | **0.9583** | **0.9787** |
| **`D` — 24 Mutants (`R1 dynamic`) + Strata A+B (Baseline-PASS Frozen Tests)** | 21 / 24 | **0 / 12** | **0.0% [0.0%, 26.5%]** | **1.0000** | **0.8750** | **0.9333** |
| **`D` — 24 Mutants (`R2 pinned`) + All 18 Baseline-PASS (with 0-LLM `healPlan`)** | 23 / 24 | 2 / 18 | 11.1% [1.4%, 34.7%] | 0.9200 | 0.9583 | **0.9388** |
| `D` — 24 Mutants (`R2 pinned`) + Strata A+B (Unconditional, incl. gen blocks) | 23 / 24 | 2 / 14 | 14.3% [1.8%, 42.8%] | 0.9200 | 0.9583 | 0.9388 |
| `D` — 24 Mutants (`R2 pinned`) + All 20 (Unconditional, with 0-LLM `healPlan`) | 23 / 24 | 4 / 20 | 20.0% [5.7%, 43.7%] | 0.8519 | 0.9583 | 0.9020 |
| **Head-to-Head (`D` vs `B1`, same 12-mutant pilot + Strata A+B Baseline-PASS)** | | | | | | |
| ↳ **`D` (Picidae)** | 11 / 12 | **0 / 12** | **0.0% [0.0%, 26.5%]** | **1.0000** | **0.9167** | **0.9565** |
| ↳ `B1` (Playwright) | 10 / 12 | **6 / 13** | **46.2% [19.2%, 74.9%]** | **0.6250** | **0.8333** | **0.7143** |
| **Head-to-Head (`D + 0-LLM healPlan` vs `B1`, 12-mutant pilot + All 18 Baseline-PASS)** | | | | | | |
| ↳ **`D + 0-LLM healPlan`** | 11 / 12 | **2 / 18** | **11.1% [1.4%, 34.7%]** | **0.8462** | **0.9167** | **0.8800** |
| ↳ `B1` (Playwright, unhealed) | 10 / 12 | **11 / 18** | **61.1% [35.8%, 82.7%]** | **0.4762** | **0.8333** | **0.6061** |

In direct head-to-head comparison on `online-mall/web` (12 positive mutants + baseline-passing non-bug changes), Picidae `D` outperforms free-form Playwright `B1` by **+24.2 F1 points** on Strata A+B (`0.9565` vs `0.7143`) and **+27.4 F1 points** across all three strata including UI drift (`0.8800` vs `0.6061`).

---

## 5. Complete 20-Case Audit Table

| ID | Stratum | Category | `D` Baseline → Modified | `B1` Baseline → Modified | Stratum C 0-LLM `healPlan` (Clean / Paired Bug / Hash) |
| :--- | :---: | :--- | :---: | :---: | :--- |
| `RN01` | A | identifier-rename | PASS → **PASS** | PASS → **PASS** | — |
| `RN02` | A | helper-extraction | PASS → **PASS** | PASS → **PASS** | — |
| `RN03` | A | jsx-layout-refactor | PASS → **PASS** | FAIL → FAIL *(baseline regex)* | — |
| `RN04` | A | async-timing-delay (200ms) | PASS → **PASS** | PASS → **PASS** | — |
| `RN05` | A | deadcode-and-comments | PASS → **PASS** | PASS → **PASS** | — |
| `RN06` | A | async-timing-delay (250ms) | PASS → **PASS** | PASS → **PASS** | — |
| `RN07` | A | state-rename-and-wrapper | BLOCKED → BLOCKED *(gen)* | PASS → **PASS** | — |
| `RN08` | A | inline-validation-refactor | PASS → **PASS** | PASS → **PASS** | — |
| `RN09` | B | synonymous-validation-copy | PASS → **PASS** | PASS → **FAIL (FP)** | — |
| `RN10` | B | synonymous-validation-copy | PASS → **PASS** | PASS → **FAIL (FP)** | — |
| `RN11` | B | synonymous-error-copy | BLOCKED → BLOCKED *(gen)* | PASS → **FAIL (FP)** | — |
| `RN12` | B | synonymous-error-copy | PASS → **PASS** | PASS → **FAIL (FP)** | — |
| `RN13` | B | synonymous-validation-copy | PASS → **PASS** | PASS → **FAIL (FP)** | — |
| `RN14` | B | synonymous-success-copy | PASS → **PASS** | PASS → **FAIL (FP)** | — |
| `RN15` | C | input-id-and-label-rename | PASS → BLOCKED | FAIL → FAIL | **PASS / FAIL (`RM05`) / SHA-256 OK** (0 LLM, 107 ms) |
| `RN16` | C | control-label-rename | PASS → BLOCKED | PASS → FAIL | **PASS / FAIL (`RM09`) / SHA-256 OK** (0 LLM, 74 ms) |
| `RN17` | C | control-label-rename | PASS → BLOCKED | PASS → FAIL | **PASS / FAIL (`RM16`) / SHA-256 OK** (0 LLM, 82 ms) |
| `RN18` | C | control-label-rename | PASS → BLOCKED | PASS → FAIL | **PASS / FAIL (`RM17`) / SHA-256 OK** (0 LLM, 85 ms) |
| `RN19` | C | route-move-and-label-rename | PASS → BLOCKED | PASS → FAIL | BLOCKED / BLOCKED / SHA-256 OK *(parent-route & cross-file collision)* |
| `RN20` | C | id-and-ternary-button-rename | PASS → BLOCKED | PASS → FAIL | Partial (`#reg-phone` healed, ternary unresolved) / SHA-256 OK |

---

## 6. Honest Empirical Boundaries & Threats to Validity

In accordance with strict non-cherry-picking evaluation, we did not tune `src/agent.ts`, `src/source.ts`, or `src/heal.ts` for this benchmark. Four concrete boundaries surfaced empirically:

1. **Generation-Stage Binding Context Cap (`RN07`, `RN11`)**: In `src/agent.ts`, `buildSource()` truncates merged bindings across the top-5 search hits at `5300` characters. When multiple large files share common Chinese terms (e.g., `"登录"` or `"邀请员工"` across merchant & platform pages), the target control (`"邀请员工"` in `RN07`, `#password` in `RN11`) can fall past the cap, causing the Actor to fail closed (`Cannot bind`). Notably, neither case produced a broken test or false positive.
2. **Global Lexical Route/Short-Label Collision in 0-LLM `healPlan()` (`RN19`)**: When `/merchant/register` moved to a lexically unrelated path `/merchant/signup`, `similarity()` scored the strict parent route `/merchant` (`0.845`) above `/merchant/signup` (`0.50`), and matched short 3-char `"去登录"` to `"去登录商家工作台"` (`0.894`) in an unrelated page (`ApplicationPage.tsx`). Because `checksChecksum` stayed locked and replay executes in a real browser, the mis-heal failed closed (`BLOCKED`, zero false pass). Excluding strict ancestor routes and scoping control healing to the resolved route's component subtree would directly resolve this class of drift.
3. **Multi-Line JSX Ternary Button Extraction & Step-3 Fallback Search (`RN20`)**: `repo.inventory()` uses single-line regexes and therefore does not index multi-line JSX ternary button labels (`{wait > 0 ? ... : "发送短信验证码"}`). Consequently, 0-LLM `healPlan()` healed `#reg-phone → #register-phone` (`0.732`) and failed closed (`partial: true`) on `"获取验证码"`. Furthermore, Step-3 LLM fallback (`src/heal.ts:185`) passed the full raw sentence `testCase.scenario` as a single search token to `repo.search()`, missing `RegisterPage.tsx` and also failing closed (`unresolved`) without hallucinating or modifying `checks`. Passing `plan.cases[i].citations` directly to fallback `repo.bindings()` would immediately fix Step-3 fallback.
4. **Statistical Power & Single-Repo Scope**: With $N=20$ cases ($14$ in A+B, $6$ in C), exact 95% Clopper–Pearson upper bounds on `0/12` FPR remain non-trivial (`26.5%`), and individual sub-stratum McNemar tests (`5 vs 0`, `p=0.0625`; `4 vs 0`, `p=0.125`) are underpowered on their own, though the pooled 20-case paired tests reach statistical significance (`p=0.0117` unconditional; `p=0.0078` jointly baseline-passing). Expanding Stratum B and C across additional repositories remains valuable future work.

---

## 7. Reproducibility

```sh
# 1. Offline patch & deterministic healPlan smoke audit (0 LLM calls)
node evals/eval-refactoring-negatives.mjs

# 2. Full 20-case live browser benchmark (Chrome 153 + Magpie OpenAI endpoint)
node evals/eval-refactoring-negatives.mjs \
  --model antigravity/gemini-4-hydrogen-sonar \
  --provider openai \
  --endpoint http://127.0.0.1:3425/v1 \
  --raw-dir runs/exp-refactoring-negatives \
  --summary-out results/p0-4-refactoring-negatives-summary.json
```
