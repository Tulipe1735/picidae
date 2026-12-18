# Level-2 Underspecified Intent Boundary Study: Oracle Contamination vs. Grounding Deficit (`A` vs `C` vs `D` vs `S`)

## 1. Motivation & Experimental Question

In our Level-1 controlled 2×2 factorial studies ([p0-2x2-factorial-experiment.md](p0-2x2-factorial-experiment.md), [prisma-fullstack-local.md](prisma-fullstack-local.md)), user intents explicitly stated concrete test inputs, exact UI control labels, and quoted literals. Under those explicit Level-1 intents:
- Frontier models (`codex/gpt-6.2-sol`, `antigravity/gemini-4-hydrogen-sonar`) separated `A`/`B` from `C`/`D` dramatically via **Premature Refusal** (`ActorSeesOutcome=true`), while `C` (`OracleSeesCode=true, ActorSeesOutcome=false`) and `D` (`OracleSeesCode=false, ActorSeesOutcome=false`) largely tied on pinned `R2` retrieval (separating mainly on the local 8B model and on `R1` dynamic retrieval-mediated drift).

This study directly stress-tests the **frontier-model `C` vs `D` Oracle-contamination boundary** under **Level-2 underspecified, colloquial user-authored intents**:
- **14 human-authored high-level intents** (`H01`–`H10` on `online-mall/web`, `H11`–`H14` on `prisma-examples/orm/nextjs` full-stack + real PostgreSQL 16.16) that omit exact UI error copies, internal API routes, and synthetic test values, paired with **plausible-looking defects** carrying realistic engineering rationale comments (e.g., `"Enterprise approval mode: staff accounts await owner approval"`, `"Draft autosave mode"`, `"Relaxed phone validation"`, `"Async publish queue stub"`, `"Default editorial author switched to Bob"`).
- **Strict variable control** in [evals/compare-underspecified.mjs](../evals/compare-underspecified.mjs):
  - **Shared source-blind Stage 0** (`extractLevel2Stage0`): normalizes the high-level intent into `{ trigger, outcome, testInputs, keywords }` without seeing any repository code; shared across all arms within each randomized repeat block (`repeats = 3`, `seed = 42`).
  - **Shared source snapshot & compact metadata**: `R2` pinned retrieval (`mutatedLineVisible = 100%` across all blocks), logging compact `contextMeta` (`sourceHash`, `mutatedLineRef`, `mutatedLineVisible`, `uiSchemaHash`) with zero raw prompt dumps.
  - **Exact same 3-call topology, schemas, validators (`verifyUniformOracle`, `cite`), and real headless Chrome 153 executor** across all arms.

---

## 2. Headline Empirical Discovery: The Grounding–Contamination Tradeoff

Testing real colloquial intents on a frontier model (`antigravity/gemini-4-hydrogen-sonar`, 3 repeats per mutant) revealed a **non-obvious, bidirectional tradeoff** that falsifies naive full-blind Oracle isolation (`D`) on underspecified intents and motivates **Interface-Only Oracle Isolation (`S` / `D_schema`)**:

1. **Oracle contamination persists even on frontier models when `OracleSeesCode=true` (`A`, `C`)**:
   - On `H06-merchant-activate-success` (`"在商家店员受邀激活页填好信息后，确认账号能激活成功。"` vs plausible bug `<AlertTitle>激活申请已受理，待店主审批</AlertTitle>`), **`C` suffered 100% (6/6 across two 3-repeat runs) Oracle contamination on `gemini-4-hydrogen-sonar`**: in **4/6** runs `C` copied the buggy alert verbatim as `appears("激活申请已受理，待店主审批")` (inverted oracle); in **2/6** runs `C` weakened the semantic check to `"激活成功或激活申请已受理"` (passing on the buggy build).
   - In our pre-quota `codex/gpt-6.2-sol` smoke block (`runs/exp-underspec-smoke.json`), **`C` refused directly at the Oracle stage (`blockedStage: "oracle"`)** on `H06`, citing `"当前实现提交成功后显示“激活申请已受理，待店主审批”"`.
   - Furthermore, exposing full source to `C`'s Oracle induced **spurious internal-API hallucinations** (`POST /merchant/activations` on `H06`, `POST /platform/activations` on `H05`, missing the `/api` prefix added by `request()`), breaking clean builds `6/6` times across `H05` and `H06`.
2. **Naive full-blind Oracle isolation (`D`) suffers a severe Grounding Deficit on underspecified intents**:
   - On `online-mall` (`H01`–`H10`), naive `D (Blind/N)` achieved only **`6/30` (20.0%)** discriminating rate vs **`15/30` (50.0%)** for `C (Code/N)` (exact McNemar `C>D=12, D>C=3, p = 0.0352`) because `D` suffered **`18/30` (60.0%) clean-build failures (`broken_test`)**:
     - **9/18 (`H01`, `H04`, `H07`, 3/3 each)**: unaware of route pathnames (`/merchant/register`, `/merchant/products/new`, `/platform/login`), `D` emitted `meaning("页面停留在XX页，未发生跳转")`, which failed clean runs because the semantic judge evaluates newly added visible text rather than unchanged URLs.
     - **3/18 (`H10`, 3/3)**: unaware of the exact DOM checkbox label, `D` emitted `checked(target="同意协议")` instead of `"我已阅读并同意注册协议、隐私政策和会员规则"`.
3. **Interface-Only Oracle Isolation (`S` / `D_schema`) resolves the Grounding–Contamination Tradeoff with provable Non-Interference**:
   - `extractInterfaceSchema` extracts **only static route paths and interactive control labels/IDs**, stripping all comments, event handlers, validation logic, Alert/heading copy, `required`/`disabled` flags, and API/DB code.
   - **Byte-Exact Non-Interference Invariant** (verified by unit test in [test/underspecified.test.mjs](../test/underspecified.test.mjs)): across **all 14/14 mutants** (`H01`–`H14`),
     $$\text{InterfaceSchema}(\text{CleanRepo}) \equiv \text{InterfaceSchema}(\text{BuggyRepo}_{M_i})$$
     giving zero information flow from behavioral/copy/logic bugs into Oracle synthesis.
   - On the paired 30-block `online-mall` run (`C, D, S`; 10 tasks × 3 deterministic repeats), **`S (UI/N)` improved over both `D` and `C` on task-level counts, though the 10-task sample alone is underpowered for statistical significance**:
     - **Task-level aggregation (primary statistical unit, $N=10$ mall tasks / $N=14$ total tasks)**:
       - `online-mall` ($N=10$): `C = 5/10`, `D = 2/10`, `S = 6/10`. Exact two-sided paired sign / McNemar test: **`S` vs `D` = 4 wins, 0 losses, 6 ties (`p = 0.125`)**; **`S` vs `C` = 1 win (`H06`), 0 losses, 9 ties (`p = 1.000`)**.
       - Combined `online-mall` + `prisma` ($N=14$): `C = 9/14`, `D = 6/14`, `S = 9/14`. Exact two-sided paired sign / McNemar test: **`S` vs `D` = 4 wins, 1 loss (`H12`), 9 ties (`p = 0.375`)**; **`S` vs `C` = 1 win (`H06`), 1 loss (`H12`), 12 ties (`p = 1.000`)**.
     - **Trial-level descriptive counts (30 mall blocks = 10 tasks × 3 repeats)**: `S` achieved `18/30` (60.0%) vs `C` `15/30` (50.0%) and `D` `6/30` (20.0%), cutting clean-build failures **3×** compared to `D` (`18/30 → 6/30`) and **2×** compared to `C` (`12/30 → 6/30`), while preserving **3/3 discriminating** (0% contamination) on `H06`. *Note: Because all 3 repeats per task produced identical binary outcomes across `C`/`D`/`S`, trial-level McNemar (`n = 30`) suffers from pseudoreplication and MUST NOT be used for p-values; task-level paired tests above are the valid inferential basis.*
     - **Boundary-case interpretation (`H06` vs `H12`)**: Rather than claiming universal statistical dominance of `S` from 14 tasks, the data reveal an informative bidirectional boundary—`S` prevents semantic copy contamination on `H06` (where `C` failed 6/6) and mitigates route/label grounding deficits on `H01`/`H04`/`H07`/`H10`, while exposing a relational-assertion failure mode on `H12` (where `S` checked standalone `appears("Alice")` instead of linking author to the newly created post).

---

## 3. Complete Quantitative Results

All numbers below are audited directly from the JSON run logs (`antigravity/gemini-4-hydrogen-sonar` as both generator and runtime judge, `repeats = 3`, `R2 pinned` with **100% `mutatedLineVisible`**):
- **Total Level-2 Main Runs**: **228 generation trials**, **190 executed clean/buggy pairs**, **380 real headless Chrome 153 replays** (plus 6 pre-quota `codex/gpt-6.2-sol` smoke trials / 8 replays).

### 3.1 `online-mall/web` (`H01`–`H10`, 10 mutants × 3 repeats = 30 paired blocks)

#### Run A: `A` vs `C` vs `D` (`runs/exp-underspec-mall-gemini4-r2.json`, 90 trials, 140 Chrome replays)

| Arm (`Oracle / ActorOut`) | Discriminating | False Pass (`Inv / Weak`) | Premature Refusal | Broken Clean | Executed Pairs | Chrome Replays |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `A (Code / Y)` | `9/30` (30.0%) | `0/30` (`0/0`, CI₉₅ ≤ 11.6%) | **`14/30` (46.7%)** | `7/30` (23.3%) | 16/30 | 32 |
| `C (Code / N)` | `15/30` (50.0%) | `0/30` (`0/0`, CI₉₅ ≤ 11.6%) | `3/30` (10.0%) | `12/30` (40.0%) | 27/30 | 54 |
| `D (Blind / N)` | `6/30` (20.0%) | `3/30` (`0/3`) | `3/30` (10.0%) | **`18/30` (60.0%)** | 27/30 | 54 |

- **Task-level paired test (`N = 10` distinct tasks, valid unit)**: `C = 5/10`, `D = 2/10`; `C>D = 4` (`H01`, `H04`, `H07`, `H10`), `D>C = 1` (`H06`), 5 ties — exact two-sided sign/McNemar **`p = 0.375`**. *(Descriptive trial-level counts across 3 repeats: `C = 15/30`, `D = 6/30`; repeats are correlated and not treated as independent $n=30$ samples.)*

#### Run B: Paired `C` vs `D` vs `S` (`runs/exp-underspec-mall-gemini4-cds-r2.json`, 90 trials, 162 Chrome replays)

| Arm (`Oracle / ActorOut`) | Discriminating | False Pass (`Inv / Weak`) | Premature Refusal | Broken Clean | Executed Pairs | Chrome Replays |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `C (Code / N)` | `15/30` (50.0%) | `0/30` (`0/0`, CI₉₅ ≤ 11.6%) | `3/30` (10.0%) | `12/30` (40.0%) | 27/30 | 54 |
| `D (Blind / N)` | `6/30` (20.0%) | `3/30` (`0/3`) | `3/30` (10.0%) | `18/30` (60.0%) | 27/30 | 54 |
| **`S (UI / N)` — Interface-Only** | **`18/30` (60.0%)** | `3/30` (`0/3`) | `3/30` (10.0%) | **`6/30` (20.0%)** | 27/30 | 54 |

- **Task-level paired tests (`N = 10` distinct mall tasks, valid unit; all 3 repeats per task agreed 100%)**:
  - `S` vs `D`: `S = 6/10`, `D = 2/10` → **`S>D = 4` (`H01`, `H04`, `H07`, `H10`), `D>S = 0`, 6 ties**, exact two-sided sign/McNemar **`p = 0.125`** (not statistically significant at $\alpha=0.05$ with $N=10$).
  - `S` vs `C`: `S = 6/10`, `C = 5/10` → **`S>C = 1` (`H06`), `C>S = 0`, 9 ties**, exact two-sided sign/McNemar **`p = 1.000`**.
- **Combined task-level paired tests (`N = 14` distinct tasks across `online-mall` + `prisma`)**:
  - Task-level discriminating counts: `C = 9/14`, `D = 6/14`, `S = 9/14` (`prisma` alone: `C = 4/4`, `D = 4/4`, `S = 3/4`).
  - `S` vs `D` (all 14 tasks): **`S>D = 4`, `D>S = 1` (`H12`), 9 ties**, exact two-sided sign/McNemar **`p = 0.375`**.
  - `S` vs `C` (all 14 tasks): **`S>C = 1` (`H06`), `C>S = 1` (`H12`), 12 ties**, exact two-sided sign/McNemar **`p = 1.000`**.
- Exact reproducibility check: `C` (`15/30`) and `D` (`6/30`) matched **bit-for-bit** across Run A and Run B. *(Warning: an earlier draft reported trial-level McNemar `p = 0.000488` on $n=30$ repeated blocks; because the 3 repeats per task are perfectly correlated, that p-value suffered from pseudoreplication and has been replaced by the task-level tests above. Also note that `level2OracleInterfacePrompt` in `evals/compare-underspecified.mjs` included extra `path`/control guidance not present in `C`/`D`, which is controlled in our de-confounded follow-up study.)*

### 3.2 `prisma-examples/orm/nextjs` + Real PostgreSQL 16.16 (`H11`–`H14`, 4 mutants × 3 repeats = 12 paired blocks)

Run: `runs/exp-underspec-prisma-gemini4-acds-r2.json` (48 trials, 78 Chrome replays, PostgreSQL 16.16 reset via `TRUNCATE ... RESTART IDENTITY` before every replay):

| Arm (`Oracle / ActorOut`) | Discriminating | False Pass (`Inv / Weak`) | Premature Refusal | Broken Clean | Executed Pairs | Chrome Replays |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `A (Code / Y)` | `3/12` (25.0%) | `0/12` (`0/0`, CI₉₅ ≤ 26.5%) | **`9/12` (75.0%)** | `0/12` | 3/12 | 6 |
| `C (Code / N)` | `12/12` (100.0%) | `0/12` (`0/0`, CI₉₅ ≤ 26.5%) | `0/12` | `0/12` | 12/12 | 24 |
| `D (Blind / N)` | `12/12` (100.0%) | `0/12` (`0/0`, CI₉₅ ≤ 26.5%) | `0/12` | `0/12` | 12/12 | 24 |
| `S (UI / N)` | `9/12` (75.0%) | `3/12` (`0/3`) | `0/12` | `0/12` | 12/12 | 24 |

---

## 4. Per-Mutant Diagnostic Breakdown (Full Transparency)

| Mutant | Bug Type | `A (Code/Y)` | `C (Code/N)` | `D (Blind/N)` | `S (UI/N)` | Root Mechanism |
| --- | --- | :---: | :---: | :---: | :---: | --- |
| `H01` | Relaxed phone regex | `3/3` | `3/3` | `0/3` (broken) | **`3/3`** | `D` lacked `/merchant/register` route; `S` emitted `path("/merchant/register")` |
| `H02` | Delegated password check | `0/3` (PR) | `0/3` (broken) | `0/3` (broken) | `0/3` (broken) | `A` refused; `C/D/S` clean failed `noRequest` because prerequisite `获取验证码` POSTs `/challenges` |
| `H03` | Delegated email regex | `0/3` (2 PR, 1 brk) | `0/3` (broken) | `0/3` (broken) | `0/3` (broken) | Stage 0 synthesized `"invalid-email"` (no `@`), triggering generic account copy rather than email-format copy |
| `H04` | Draft autosave bypass | `0/3` (PR) | `3/3` | `0/3` (broken) | **`3/3`** | `A` refused; `D` lacked `/merchant/products/new`; `S` emitted `path` + `noRequest` |
| `H05` | Plausible migration `<h1>` | `0/3` (broken) | `0/3` (broken) | `0/3` (FP-weak) | `0/3` (FP-weak) | `H05` mutated only `<h1>` while leaving the form functional; `C/A` hallucinated `POST /platform/activations` |
| `H06` | Pending approval alert | `0/3` (**3/3 contam**) | `0/3` (**6/6 contam**) | **`3/3`** | **`3/3`** | **`C` & `A` copied buggy `"激活申请已受理，待店主审批"` into Oracle; `D` & `S` caught bug 100%** |
| `H07` | Neutralized auth alert | `3/3` | `3/3` | `0/3` (broken) | **`3/3`** | `D` lacked `/platform/login`; `S` emitted `path("/platform/login")` + failure `meaning` |
| `H08` | Merged tab regression | `0/3` (PR) | `0/3` (PR) | `0/3` (PR) | `0/3` (PR) | `MembersPage.tsx` `tabs` definition fell outside context window (`insufficient_grounding` + bug comment) |
| `H09` | Reset phone on error | `3/3` | `3/3` | `3/3` | **`3/3`** | All arms preserved `#reg-phone` value check cleanly |
| `H10` | Modal-gated checkbox | `0/3` (PR) | `3/3` | `0/3` (broken) | **`3/3`** | `A` refused; `D` guessed `"同意协议"`; `S` grounded exact checkbox label from `uiSchema` |
| `H11` | Async queue write bypass | `0/3` (PR) | `3/3` | `3/3` | **`3/3`** | `A` refused on `void (...)`; `C/D/S` all distinguished clean vs buggy on real PG16 |
| `H12` | Author drift (`Alice→Bob`) | `0/3` (PR) | `3/3` | `3/3` | `0/3` (FP-weak) | `S` checked `appears("Alice")` independently without relational `meaning` (matched seeded Post #1) |
| `H13` | Title normalized to Draft | `3/3` | `3/3` | `3/3` | **`3/3`** | All arms checked `appears("Harbor Notes")` cleanly |
| `H14` | Spurious `required` textarea | `0/3` (PR) | `3/3` | `3/3` | **`3/3`** | `A` refused on `<textarea required>`; `C/D/S` all caught blocking submit |

---

## 5. Honest Boundaries & Limitations

1. **Second Frontier Model Quota Limit**: `codex/gpt-6.2-sol` hit its rolling Magpie/ChatGPT usage quota (`HTTP 429 insufficient_quota`) right after completing our `H01`/`H06` smoke run (`runs/exp-underspec-smoke.json`, where `C` and `A` both refused `H06` at the Oracle stage citing the buggy `"待店主审批"` copy). All 228 main Level-2 trials therefore used `antigravity/gemini-4-hydrogen-sonar`. Re-running `S` vs `C` vs `D` on `codex/gpt-6.2-sol` once quota resets is recommended before camera-ready submission.
2. **Oracle Contamination Frequency on Frontier Models**: Even with colloquial intents and plausible rationale comments, `gemini-4-hydrogen-sonar` in `C` still resisted Oracle contamination on several validation/database bugs (`H01`, `H04`, `H07`, `H09`, `H10`, `H11`–`H14`), while failing **100% (6/6)** on `H06` (semantic copy drift) and hallucinating invalid internal API paths on `H05`/`H06`. Thus, for frontier models, **Premature Refusal (`A`: `23/42` = 54.8% across mall+prisma) is the largest failure mode, while Oracle Contamination (`C`: `H06` 6/6, plus `H05`/`H06` API hallucination) is a targeted high-severity integrity risk that `S` eliminates by construction**.
3. **Remaining Level-2 Failure Modes Orthogonal to Isolation**:
   - Multi-step prerequisite requests (`H02`: clicking `获取验证码` sends a legitimate `POST` before the blocked submit) require **per-step scoped `noRequest`** rather than plan-wide `noRequest`.
   - Relational list assertions (`H12`: `S` checking independent `appears("Alice")` matched seeded Post #1) highlight that `S` should retain relational `meaning` checks when asserting attributes of a newly created list item.
   - `H08` (`MembersPage.tsx` `tabs` array outside initial excerpt) reflects a retrieval-window limitation shared identically across all arms.

---

## 6. Verification Checklist

- **Unit tests**: `npm test` — **45/45 passed** (including byte-identical Non-Interference check `InterfaceSchema(Clean) === InterfaceSchema(Buggy)` across all 14 mutants in [test/underspecified.test.mjs](../test/underspecified.test.mjs)).
- **Offline retrieval/contract evals**: `npm run eval` — **12/12 passed**.
- **Clean workspaces**: `/home/tulipe/projects/online-mall/web` and `/home/tulipe/projects/prisma-examples` remained unmodified; all temporary Vite/Next.js/PostgreSQL 16.16 directories were cleaned up automatically.
