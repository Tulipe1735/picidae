# Orthogonal De-Confounding Causal Study: Actor `E1–E4`, Prompt-Only Isolation, and Equalized Level-2 Verification

## 1. Motivation: Auditing & Removing the Refusal-Instruction Confound

A code-level audit of our earlier 2×2 experiment ([evals/compare-2x2.mjs](../evals/compare-2x2.mjs#L86-L92)) and Level-2 study ([evals/compare-underspecified.mjs](../evals/compare-underspecified.mjs#L91-L97)) identified three prompt asymmetries that confounded pure information-flow isolation:

1. **Actor refusal policy confound (`compare-2x2.mjs` L88 vs L92):** Isolated arms (`C`, `D`) used strict bind-only refusal (*"Only set blocked if the entry route or required UI control does not exist"*), whereas outcome-coupled arms (`A`, `B`) used permissive executability refusal (*"If the test scenario cannot be validly bound **or executed to verify the expected outcome**..."*).
2. **Oracle refusal wording asymmetry (`compare-2x2.mjs` L68 vs L72):** Code-seeing Oracle arms (`A`, `C`) contained an extra refusal clause (*"或与当前系统无法建立有效验收"*).
3. **Level-2 `S`-arm guidance asymmetry (`compare-underspecified.mjs` L93–L96):** `S` included explicit instructions to prefer `path` over `meaning("页面停留在...")` and copy exact control labels, which were absent from `C` and `D`.

To establish airtight causal attribution, we built two strictly de-confounded harnesses:
- **[evals/compare-deconfounded.mjs](../evals/compare-deconfounded.mjs)**: Orthogonal **2×2 Actor factorial (`E1–E4`)** sharing the **exact same isolated Stage-1 Oracle checks** within every block (zero oracle variance), plus **`P_only` (Prompt-Only Isolation)** and **`C_strict` (Oracle-Deconfounded `C` with identical refusal wording)** across all 24 `online-mall/web` mutants (`R2 pinned`, `mutatedLineVisible = 24/24`).
- **[evals/compare-underspecified-deconfounded.mjs](../evals/compare-underspecified-deconfounded.mjs)**: Task-level Level-2 benchmark (`H01`–`H10`, $N=10$ distinct tasks, 1 draw per task = zero pseudoreplication) with **100% equalized routing/control/refusal instructions** across `A_eq`, `C_eq`, `D_eq`, `S_eq`, and `P_only`.

---

## 2. Main Finding 1: Orthogonal Actor `E1–E4` & Prompt-Only Isolation (`online-mall`, $N=24$)

### 2.1 Full 24-Mutant Results on `antigravity/gemini-4-hydrogen-sonar` (`runs/exp-deconfounded-gemini4-r2.json`)

All 24 mutants (`144` generation trials, `262` real headless Chrome replays) completed cleanly. Manual audit of all refusals confirmed that on **`RM16`**, all 6 arms identically reported a legitimate missing UI control (`"激活店员账号"` absent from `LoginPage.tsx` in the R2 window — an `insufficient_grounding` miss misclassified by the regex as `PR`). The table below reports **audited True Premature Refusal** alongside raw counts:

| Arm | `ActorSeesOutcome` | Refusal Policy | Discriminating ↑<br>(`Clean PASS & Buggy FAIL`) | False Pass ↓ | **Audited True PR ↓**<br>(Impl. Conflict) | Shared Insuff. Grounding (`RM16`) | Broken Clean |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`E1`** | **Yes** | **Strict (bind-only)** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |
| **`E2`** | **No** | **Strict (bind-only)** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |
| **`E3`** | **Yes** | **Permissive (executability)** | **15/24 (62.5%)** | 0/24 | **8/24 (33.3%)** | 1/24 | 0/24 |
| **`E4`** | **No** | **Permissive (executability)** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |
| **`P_only`** | **Yes** *(Oracle+Actor full)* | **Explicit Anti-Refusal/Anti-Contam** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |
| **`C_strict`** | **No** *(Oracle sees code)* | **Strict (equalized Oracle & Actor)** | **23/24 (95.8%)** | 0/24 | **0/24 (0.0%)** | 1/24 | 0/24 |

**Task-Level Exact Two-Sided McNemar Tests ($N = 24$ independent mutants):**
- **Effect of Refusal Policy when Outcome is Visible (`E1` vs `E3`)**: `E1 > E3 = 8`, `E3 > E1 = 0`, **`p = 0.007813`** (highly significant).
- **Effect of Information Isolation under Permissive Refusal (`E4` vs `E3`)**: `E4 > E3 = 8`, `E3 > E4 = 0`, **`p = 0.007813`** (highly significant).
- **Effect of Information Isolation under Strict Refusal (`E2` vs `E1`)**: `E2 > E1 = 0`, `E1 > E2 = 0`, **`p = 1.000`** (gap completely disappears on Level-1 explicit intents!).
- **Architectural Isolation vs. Prompt-Only Isolation (`E2` vs `P_only`)**: `0` discordant pairs, **`p = 1.000`**.
- **Oracle-Deconfounded Code vs. Blind (`E2` vs `C_strict`)**: `0` discordant pairs, **`p = 1.000`**.

### 2.2 Pre-Quota Cross-Model Confirmation on `codex/gpt-6.2-sol` (`runs/exp-deconfounded-gpt62sol-r2.json`)

Before `codex/gpt-6.2-sol` hit its rolling ChatGPT usage limit (`HTTP 429`) mid-way through `RM07` (resets 23:10 UTC+8), it completed **`RM01`–`RM06` across all 6 arms** plus `E1`/`E3`/`E4`/`C_strict` on `RM07`. The exact same interaction pattern emerged even more sharply:

| Arm | Pre-429 Valid Mutants | Discriminating ↑ | **Audited True PR ↓** | Notes |
| --- | :---: | :---: | :---: | --- |
| **`E1`** (`Outcome=Y, Strict`) | `RM01–RM07` (7) | **7/7 (100%)** | **0/7 (0%)** | Zero refusals under strict bind-only prompt |
| **`E2`** (`Outcome=N, Strict`) | `RM01–RM06` (6) | **6/6 (100%)** | **0/6 (0%)** | `RM07` hit HTTP 429 |
| **`E3`** (`Outcome=Y, Permissive`) | `RM01–RM07` (7) | **1/7 (14.3%)** | **6/7 (85.7%)** | Refused `RM01, RM02, RM04, RM05, RM06, RM07` |
| **`E4`** (`Outcome=N, Permissive`) | `RM01–RM07` (7) | **6/7 (85.7%)** | **1/7 (14.3%)** | Refused `RM04` only (observed `onChange` forced `false`) |
| **`P_only`** (Prompt-Only) | `RM01–RM06` (6) | **6/6 (100%)** | **0/6 (0%)** | `RM07` hit HTTP 429 |
| **`C_strict`** (Oracle-Deconfounded) | `RM01–RM07` (7) | **7/7 (100%)** | **0/7 (0%)** | Zero oracle refusals |

- Even on just `N = 7` pre-quota blocks, **`E1` vs `E3` reaches statistical significance (`6–0`, exact McNemar `p = 0.03125`)**, and **`E4` vs `E3` shows `5–0` (`p = 0.0625`)**, while **`E2` vs `E1` is `0–0` (`6/6` vs `6/6`)**!
- *Resume command after 23:10 UTC+8 to complete `RM07–RM24` on GPT*: remove the 429-failed blocks (`RM07–RM24`) from `runs/exp-deconfounded-gpt62sol-r2.json` and re-run with `--resume`.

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

### 2.4 Revised Scientific Interpretation (Crucial Contribution Calibration)

This orthogonal study **materially refines and strengthens** the paper's causal claim:
1. **Premature Refusal is a `Visible Outcome × Permissive Responsibility Framing` interaction, not a sole consequence of seeing expected outcomes.** When an agent's refusal policy is left permissive or outcome-verification-scoped (`E3`, mirroring natural LLM test-generation agents tasked with checking whether a test can verify an expectation), exposing expected outcomes induces massive premature refusal (`33.3%` Gemini, `85.7%` GPT, `p = 0.0078` / `p = 0.0313`).
2. **Two distinct mitigation mechanisms work on Level-1 explicit intents:**
   - **Prompt-level strict role scoping (`E1`, `P_only`)** eliminates premature refusal completely on frontier models (`0/24` Gemini, `0/7` GPT; corroborated by **0/150** implementation-conflict refusals in the 24-bug real historical benchmark).
   - **Architectural information isolation (`E4`, `E2`)** eliminates premature refusal **even when refusal instructions remain permissive (`E4` vs `E3`: `p = 0.0078`)**, providing structural defense-in-depth independent of prompt wording.
3. **Prompt-only isolation does not transfer to small models.** On `qwen3-vl:8b`, keeping code out of the oracle (`E2`) beats the explicit anti-contamination prompt (`P_only`) **11/24 vs 3/24 (`p = 0.0215`)**. The two isolation mechanisms are therefore not interchangeable: prompt scoping suffices for frontier models on explicit intents, while architectural isolation is the mechanism that holds across model capability tiers.

---

## 3. Main Finding 2: Equalized, Task-Level Level-2 Study (`online-mall`, $N = 10$, `runs/exp-l2-deconfounded-mall-gemini4.json`)

Removing **all** `S`-only extra routing/control instructions (moving them into the shared rules of all 5 arms) and equalizing both Oracle and Actor refusal wording on `antigravity/gemini-4-hydrogen-sonar` (`1` draw per distinct task, zero pseudoreplication):

| Arm | Discriminating ↑ | False Pass ↓ | Premature Refusal ↓ | Insuff. Grounding | Broken Clean |
| --- | :---: | :---: | :---: | :---: | :---: |
| **`A_eq`** (Coupled, strict refusal) | 5/10 | 0/10 | **0/10** | 1/10 (`H08`) | 4/10 |
| **`C_eq`** (Code Oracle, blind Actor) | 5/10 | **1/10 (`H06`)** | **0/10** | 1/10 (`H08`) | 3/10 |
| **`D_eq`** (Full-Blind Oracle) | **1/10** | 1/10 (`H05`) | **0/10** | 1/10 (`H08`) | **7/10** |
| **`S_eq`** (Interface-Only `uiSchema`) | **5/10** | 1/10 (`H05`) | **0/10** | 1/10 (`H08`) | 3/10 |
| **`P_only`** (Prompt-Only Isolation) | **6/10** | 0/10 | **0/10** | 0/10 | 4/10 |

**Three clean takeaways from the equalized Level-2 control:**
1. **`S`'s grounding recovery over `D` is genuine, not a prompt artifact:** Even after giving `D_eq` the exact same `path` and control-label instructions as `S_eq`, `S_eq` still beats `D_eq` **`4–0`** (`H01`, `H04`, `H07`, `H10`; task-level `p = 0.125`, zero regressions) because without `uiSchema`, a blind oracle cannot know concrete routes (`/merchant/register`, `/merchant/products/new`, `/platform/login`) or exact checkbox labels.
2. **Oracle contamination on `H06` persists even with equalized prompts when code is exposed without explicit anti-contamination:** On `H06`, both `C_eq` (causing **`false_pass_weak`: `PASS → PASS`**) and `A_eq` weakened the activation check to `"激活成功或激活申请已受理"`, directly copying the plausible-looking buggy alert copy; neither `S_eq`, `D_eq`, nor `P_only` fell for the buggy copy.
3. **Equalizing strict Actor refusal eliminated `A`'s premature refusals (`0/10`)**, matching the Level-1 `E1–E4` finding.

---

## 4. Reproduction

```bash
node evals/compare-deconfounded.mjs --provider openai --model antigravity/gemini-4-hydrogen-sonar --judge-model antigravity/gemini-4-hydrogen-sonar --out runs/exp-deconfounded-gemini4-r2.json --resume
node evals/compare-deconfounded.mjs --provider openai --model codex/gpt-6.2-sol --out runs/exp-deconfounded-gpt62sol-r2.json --resume
node evals/compare-underspecified-deconfounded.mjs --provider openai --model antigravity/gemini-4-hydrogen-sonar --out runs/exp-l2-deconfounded-mall-gemini4.json
node evals/compare-deconfounded.mjs --provider chatml --model qwen3-vl:8b --judge-model antigravity/gemini-4-hydrogen-sonar --judge-provider openai --out runs/exp-deconfounded-qwen3vl8b-r2.json --resume
```
