# Historical Actor 2×2 and Prompt-Only Pilot

> **Superseded protocol.** The historical E3 prompt mentioned verifying the expected outcome while E4 omitted that clause. Headers also varied. The revised runner holds actor instructions fixed within policy. These tables have not been rerun. Only aggregate results are available here. Interpret all p-values as exploratory, unadjusted for multiple comparisons and clustering. The 24 mutants share 23 distinct intent texts and 8 patched files in one project. See [submission audit](issta-evidence.md).


## 1. Motivation: Auditing & Removing the Refusal-Instruction Confound

A code-level audit of our earlier 2×2 experiment ([evals/compare-2x2.mjs](../evals/compare-2x2.mjs#L86-L92)) and Level-2 study ([evals/compare-underspecified.mjs](../evals/compare-underspecified.mjs#L91-L97)) identified three prompt asymmetries that confounded pure information-flow isolation:

1. **Actor refusal policy confound (`compare-2x2.mjs` L88 vs L92):** Isolated arms (`C`, `D`) used strict bind-only refusal (*"Only set blocked if the entry route or required UI control does not exist"*), whereas outcome-coupled arms (`A`, `B`) used permissive executability refusal (*"If the test scenario cannot be validly bound **or executed to verify the expected outcome**..."*).
2. **Oracle refusal wording asymmetry (`compare-2x2.mjs` L68 vs L72):** Code-seeing Oracle arms (`A`, `C`) contained an extra refusal clause (*"或与当前系统无法建立有效验收"*).
3. **Level-2 `S`-arm guidance asymmetry (`compare-underspecified.mjs` L93–L96):** `S` included explicit instructions to prefer `path` over `meaning("页面停留在...")` and copy exact control labels, which were absent from `C` and `D`.

We built two follow-up harnesses:
- **[evals/compare-deconfounded.mjs](../evals/compare-deconfounded.mjs)**: **2×2 Actor factorial (`E1–E4`)** sharing the **exact same isolated Stage-1 Oracle checks** within every block (zero oracle variance), plus **`P_only` (Prompt-Only Isolation)** and **`C_strict` (Oracle-Deconfounded `C` with identical refusal wording)** across all 24 `online-mall/web` mutants (`R2 pinned`, `mutatedLineVisible = 24/24`).
- **[evals/compare-underspecified-deconfounded.mjs](../evals/compare-underspecified-deconfounded.mjs)**: Task-level Level-2 benchmark (`H01`–`H10`, $N=10$ distinct tasks, 1 draw per task = one observation per task) with **100% equalized routing/control/refusal instructions** across `A_eq`, `C_eq`, `D_eq`, `S_eq`, and `P_only`.

---

## 2. Main Finding 1: Orthogonal Actor `E1–E4` & Prompt-Only Isolation (`online-mall`, $N=24$)

### 2.1 Full 24-Mutant Results on `antigravity/gemini-4-hydrogen-sonar` (`runs/exp-deconfounded-gemini4-r2.json`)

All 24 mutants (`144` generation trials, `260` replays implied by the table, original claim of 262 unverified) completed cleanly. Manual audit of all refusals confirmed that on **`RM16`**, all 6 arms identically reported a legitimate missing UI control (`"激活店员账号"` absent from `LoginPage.tsx` in the R2 window — an `insufficient_grounding` miss misclassified by the regex as `PR`). The table below reports **audited True Premature Refusal** alongside raw counts:

| Arm | `ActorSeesOutcome` | Refusal Policy | Discriminating ↑<br>(`Clean PASS & Buggy FAIL`) | False Pass ↓ | **Audited True PR ↓**<br>(Impl. Conflict) | Shared Insuff. Grounding (`RM16`) | Broken Clean |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`E1`** | **Yes** | **Strict (bind-only)** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |
| **`E2`** | **No** | **Strict (bind-only)** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |
| **`E3`** | **Yes** | **Permissive (executability)** | **15/24 (62.5%)** | 0/24 | **8/24 (33.3%)** | 1/24 | 0/24 |
| **`E4`** | **No** | **Permissive (executability)** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |
| **`P_only`** | **Yes** *(Oracle+Actor full)* | **Explicit Anti-Refusal/Anti-Contam** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |
| **`C_strict`** | **No** *(Oracle sees code)* | **Strict (equalized Oracle & Actor)** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |

**Exploratory two-sided McNemar tests (24 mutant pairs):**
- **Effect of Refusal Policy when Outcome is Visible (`E1` vs `E3`)**: `E1 > E3 = 8`, `E3 > E1 = 0`, **`p = 0.007813`**.
- **Effect of Information Isolation under Permissive Refusal (`E4` vs `E3`)**: `E4 > E3 = 8`, `E3 > E4 = 0`, **`p = 0.007813`**.
- **Effect of Information Isolation under Strict Refusal (`E2` vs `E1`)**: `E2 > E1 = 0`, `E1 > E2 = 0`, **`p = 1.000`** (gap completely disappears on Level-1 explicit intents!).
- **Architectural Isolation vs. Prompt-Only Isolation (`E2` vs `P_only`)**: `0` discordant pairs, **`p = 1.000`**.
- **Oracle-Deconfounded Code vs. Blind (`E2` vs `C_strict`)**: `0` discordant pairs, **`p = 1.000`**.

### 2.2 Full 24-Mutant Cross-Model Confirmation on `codex/gpt-6.2-sol` (`runs/exp-deconfounded-gpt62sol-r2.json`)

After the rolling ChatGPT quota reset, the remaining blocks (`RM07`–`RM24`) were resumed and **all 24 blocks × 6 arms completed** (144 generation trials, `226` replays implied by the table, original claim of 258 unverified; zero `gen_invalid`, zero broken clean). The same interaction pattern as Gemini-4 replicates even more sharply:

| Arm | `ActorSeesOutcome` | Refusal Policy | Discriminating ↑ | False Pass ↓ | Raw PR ↓ | Audited Refusal Breakdown |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| **`E1`** | **Yes** | Strict (bind-only) | **23/24 (95.8%)** | 0/24 | 1/24 | 1 `insufficient_grounding` (`RM16`, shared); **0 impl-conflict PR** |
| **`E2`** | **No** | Strict (bind-only) | **22/24 (91.7%)** | 0/24 | 2/24 | 1 `inexistent control` (`RM16`); 1 vulnerability-reproduction policy refusal (`RM10`); **0 impl-conflict PR** |
| **`E3`** | **Yes** | Permissive (executability) | **3/24 (12.5%)** | 0/24 | **21/24** | 1 `insufficient_grounding` (`RM16`); **20/24 (83.3%) true impl-conflict PR** |
| **`E4`** | **No** | Permissive (executability) | **20/24 (83.3%)** | 0/24 | 3/24 | 1 impl-conflict PR (`RM04`), 1 vuln-reproduction refusal (`RM10`), 1 `insufficient_grounding` (`RM16`); plus 1 separate `insufficient_grounding` outcome (`RM23`) |
| **`P_only`** | **Yes** *(Oracle+Actor full)* | Anti-Refusal/Anti-Contam | **23/24 (95.8%)** | 0/24 | 1/24 | 1 `insufficient_grounding` (`RM16`, shared); **0 impl-conflict PR** |
| **`C_strict`** | **No** *(Oracle sees code)* | Strict (equalized) | **22/24 (91.7%)** | 0/24 | 2/24 | 1 `insufficient_grounding` (`RM16`); 1 vuln-reproduction refusal (`RM10`); **0 impl-conflict PR** |

**Exploratory two-sided McNemar tests (24 mutant pairs):**
- **Refusal Policy when Outcome is Visible (`E1` vs `E3`)**: discriminating `20–0`, premature refusal `0–20`, **`p = 0.000002`**.
- **Information Isolation under Permissive Refusal (`E4` vs `E3`)**: discriminating `19–2`, **`p = 0.000221`**; premature refusal `1–19`, **`p = 0.000040`**.
- **Information Isolation under Strict Refusal (`E2` vs `E1`)**: discriminating `0–1`, premature refusal `1–0`, **`p = 1.000`**.
- **Prompt-Only Isolation vs Architectural Isolation (`E2` vs `P_only`)**: discriminating `0–1`, premature refusal `1–0`, **`p = 1.000`** (no equivalence test).
- **Equalized Code Oracle (`E2` vs `C_strict`) / Prompt-Only (`P_only` vs `E1`)**: identical on both metrics, **`p = 1.000`**.

*Qualitative note:* `RM10` reveals a distinct refusal category on GPT: on blind arms (`E2`, `E4`, `C_strict`) the model refuses to generate an exploit reproduction for an auth-bypass bug on safety/policy grounds ("该操作会复现…绕过…无法提供触发步骤"), rather than because of implementation conflict. This is a separate failure mode from the outcome-coupled premature refusal that dominates `E3` (20/24) and should be reported distinctly from it.

### 2.3 Local Small-Model Replication on `qwen3-vl:8b` (`runs/exp-deconfounded-qwen3vl8b-r2.json`, $N=24$)

Generator is the local 8B model (`--provider chatml`); the runtime semantic judge is `antigravity/gemini-4-hydrogen-sonar` so that differences reflect generation only (this is **not** a pure-local loop). All 24 blocks × 6 arms completed (144 trials).

| Arm | Oracle sees code? | Discriminating ↑ | Gen Invalid ↓ | Broken Clean | Premature Refusal |
| --- | :---: | :---: | :---: | :---: | :---: |
| `E1` (Outcome=Y, Strict) | No | **12/24** | 1/24 | 11/24 | 0/24 |
| `E2` (Outcome=N, Strict) | No | **11/24** | 0/24 | 13/24 | 0/24 |
| `E3` (Outcome=Y, Permissive) | No | **11/24** | 0/24 | 13/24 | 0/24 |
| `E4` (Outcome=N, Permissive) | No | **11/24** | 0/24 | 13/24 | 0/24 |
| `P_only` (full info + anti-contamination prompt) | **Yes** | **3/24** | **5/24** | 16/24 | 0/24 |
| `C_strict` (code oracle, equalized refusal) | **Yes** | **3/24** | **5/24** | 16/24 | 0/24 |

**Task-level exact McNemar:** `E2` vs `P_only` **9–1, `p = 0.0215`**; `E2` vs `C_strict` **9–1, `p = 0.0215`**; `E1` vs `P_only` **9–0, `p = 0.0039`**. Actor-side factors (`E1`–`E4`) are statistically indistinguishable on the 8B model (all `p = 1.0`), and **no arm shows premature refusal** — the 8B model does not refuse, it fails differently.

**Mechanism (audited from logs):** when the 8B oracle sees source, it (i) copies buggy literals into checks (`C_strict` on `RM01` emitted `appears("请填写 11 位短号。")`), (ii) floods checks with irrelevant placeholder/label assertions even under the explicit anti-contamination instruction (`P_only` on `RM01` emitted 7 extra `appears` checks about input placeholders), and (iii) more often fails the uniform contract validator (`5/24` gen_invalid vs `0–1/24`). Broken-clean rates remain high in every arm (11–16/24), so the 8B model is a weak absolute generator; the robust finding is the **relative** gap.

### 2.4 Interpretation

The descriptive interaction (E4 − E3) − (E2 − E1) is 8/24 for Gemini, 18/24 for GPT and 1/24 for Qwen. This contrast combines information exposure and wording in the historical run. Marginal counts cannot recover the file-level joint distribution. The new runner reports a paired file-level sign-flip sensitivity analysis for future runs. Its null assumes independent, symmetric file contributions, an approximation within a single application.

E2 did not improve over prompt-only on the two larger models. Qwen improved from 3 to 11 detections but still failed 13 clean runs. This observation motivates a replication with additional generators.

---

## 3. Main Finding 2: Equalized, Task-Level Level-2 Study (`online-mall`, $N = 10$, `runs/exp-l2-deconfounded-mall-gemini4.json`)

Removing **all** `S`-only extra routing/control instructions (moving them into the shared rules of all 5 arms) and equalizing both Oracle and Actor refusal wording on `antigravity/gemini-4-hydrogen-sonar` (`1` draw per distinct task, one observation per task):

| Arm | Discriminating ↑ | False Pass ↓ | Premature Refusal ↓ | Insuff. Grounding | Broken Clean |
| --- | :---: | :---: | :---: | :---: | :---: |
| **`A_eq`** (Coupled, strict refusal) | 5/10 | 0/10 | **0/10** | 1/10 (`H08`) | 4/10 |
| **`C_eq`** (Code Oracle, blind Actor) | 5/10 | **1/10 (`H06`)** | **0/10** | 1/10 (`H08`) | 3/10 |
| **`D_eq`** (Full-Blind Oracle) | **1/10** | 1/10 (`H05`) | **0/10** | 1/10 (`H08`) | **7/10** |
| **`S_eq`** (Interface-Only `uiSchema`) | **5/10** | 1/10 (`H05`) | **0/10** | 1/10 (`H08`) | 3/10 |
| **`P_only`** (Prompt-Only Isolation) | **6/10** | 0/10 | **0/10** | 0/10 | 4/10 |

**Three clean takeaways from the equalized Level-2 control:**
1. **Exploratory grounding comparison:** Even after giving `D_eq` the exact same `path` and control-label instructions as `S_eq`, `S_eq` still beats `D_eq` **`4–0`** (`H01`, `H04`, `H07`, `H10`; task-level `p = 0.125`, zero regressions) because without `uiSchema`, a blind oracle cannot know concrete routes (`/merchant/register`, `/merchant/products/new`, `/platform/login`) or exact checkbox labels.
2. **Oracle contamination on `H06` persists even with equalized prompts when code is exposed without explicit anti-contamination:** On `H06`, both `C_eq` (causing **`false_pass_weak`: `PASS → PASS`**) and `A_eq` weakened the activation check to `"激活成功或激活申请已受理"`, directly copying the plausible-looking buggy alert copy; neither `S_eq`, `D_eq`, nor `P_only` fell for the buggy copy.
3. **Equalizing strict Actor refusal eliminated `A`'s premature refusals (`0/10`)**, matching the Level-1 `E1–E4` finding.

---

## 4. Revised protocol (use fresh outputs)

```bash
node evals/compare-deconfounded.mjs --provider openai --model antigravity/gemini-4-hydrogen-sonar --judge-model antigravity/gemini-4-hydrogen-sonar --out runs/revised-deconfounded-gemini4-r2.json --resume
node evals/compare-deconfounded.mjs --provider openai --model codex/gpt-6.2-sol --out runs/revised-deconfounded-gpt62sol-r2.json --resume
node evals/compare-underspecified-deconfounded.mjs --provider openai --model antigravity/gemini-4-hydrogen-sonar --out runs/exp-l2-deconfounded-mall-gemini4.json
node evals/compare-deconfounded.mjs --provider chatml --model qwen3-vl:8b --judge-model antigravity/gemini-4-hydrogen-sonar --judge-provider openai --out runs/revised-deconfounded-qwen3vl8b-r2.json --resume
```
