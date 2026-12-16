# Cross-repository grounding, historical defects and citation impact

## Scope and main finding

We studied **14 historical fixes across three repositories** and **three additional applications with defects documented by WebTestBench**. The strongest evidence for a difference between arms was plan completion. In the 11 historical Cal and Dub cases, A produced one validated plan and D produced seven. All accepted oracles retained the requested check in this sample, including oracles from trials that later stopped at action binding. We found no clear instance of oracle weakening.

Only three historical fixes received paired browser tests. All three came from the mall frontend. Three WebTestBench applications add browser evidence against researcher-written reference repairs. The Next.js cases contribute source-grounded generation evidence only. We cannot infer a cross-repository historical defect detection rate from these data.

## Source grounding and live checks

[Source index](../src/source.mjs) and [regression tests](../test/nextjs.test.mjs) cover workspace-relative aliases, Cal's modules alias, package source roots, three import edges to an ancestor page, and two UI levels below a view. A direct Next.js `page-client` wrapper is transparent to that latter budget. The index handles static and dynamic imports, route references to named exports, late submit labels and English field translations with their own line references. Resolution is heuristic. It does not evaluate TypeScript configuration, render components or establish that every imported control is reachable.

| Check | Result | Evidence |
| --- | --- | --- |
| Node tests | 38/38 | `npm test` |
| Offline retrieval and pipeline contracts | 8/8 and 4/4 | `npm run eval` |
| Cal at `ae027bb` | 6/6, including 2 expected abstentions | [Live log](../runs/eval-cal-v2.json) |
| Dub at `d491d09` | 5/6, including 2 expected abstentions | [Live log](../runs/eval-dub-v2.json) |
| RM24, pinned D only | Clean PASS, mutant FAIL, 2 Chrome sessions | [Separate mutant check](../runs/exp-real-defects-rm24-check.json) |

The [saved action and citation audit](../runs/exp-real-defects-grounding.json) shows Cal setup entering `#username` and “Email address” at `/auth/setup`, then clicking “Next”. Dub registration fills “Work email” and clicks “Sign Up” at `/register`. RM24 navigated to `/merchant/products/new` and clicked “保存草稿”. Both the message and no-request checks failed on the mutant. RM24 is excluded from all historical counts.

The live suite checks paths and check kinds, with limited checks on actions. For example, Cal navigation used the translation key `forgot` and cited a reset route, while the English text is “Forgot?”. Cal setup may require additional inputs. The remaining Dub mismatch is `dub-saml-sso`. The generated plan used ordinary email login at `/login`. The suite expects `/auth/saml`, whose [callback component](https://github.com/dubinc/dub.link/blob/d491d094ff6d0285916338ce9df27a21690df4e8/apps/web/app/app.dub.co/%28auth%29/auth/saml/form.tsx) consumes a code and renders no controls. The [SSO form](https://github.com/dubinc/dub.link/blob/d491d094ff6d0285916338ce9df27a21690df4e8/apps/web/ui/auth/login/sso-sign-in.tsx) asks for a workspace slug. The original expectation was retained. Both the monorepo and an exploratory web-subdirectory run scored 5/6. An earlier Cal run scored 5/6 before translation indexing.

## Sampling and experiment

The [manifest](../evals/real-defects-benchmark.json) records the full fix and first-parent SHAs, files, anchor, scenario and reference outcome, or the dataset revision, archive SHA-256 and reference patch. The mall frontend has its own Git repository. For [Cal](https://github.com/calcom/cal.diy) and [Dub](https://github.com/dubinc/dub.link), we searched commit messages for fixes involving login, password and signup, inspected diffs and retrieved the listed parent blobs via GitHub. We selected UI changes for which we could specify a concrete interaction. This purposive, auth-heavy sample includes validation and UI-state changes. Some are requirement changes or suspected defects whose manifestation we have not confirmed.

The [runner](../evals/eval-real-defects.mjs) shares one validated Stage 0 split and one pinned parent context within each block. It invokes [the existing factorial implementation](../evals/compare-2x2.mjs) in alternating A/D order with `codex/gpt-6.2-sol` over the local OpenAI-compatible gateway. A exposes source to the oracle and outcome plus checks to the actor. D closes both channels. The existing prompts differ in their instructions as well as their inputs. This two-arm comparison cannot isolate either channel's effect. Each decision gets up to three attempts. Pinned retrieval used an anchor near the changed behavior, including adjacent code when the fix consisted of an insertion. All 17 unique blocks included the anchor. This measures behavior under targeted exposure, with no estimate of automatic defect localization. Logs retain hashes, file names and references instead of prompt bodies.

## Historical Next.js cases

The [generation log](../runs/exp-real-defects-generation.json) covers 11 first-parent source slices, 22 arm trials and 50 generation calls including the 11 shared splits. The fixed code was withheld. The runner stops at the executor's first open after validation and records no browser verdict. Exact references below link to fixes for audit.

| Case and fix | Behavior requested | A | D |
| --- | --- | --- | --- |
| [Cal debounce](https://github.com/calcom/cal.diy/commit/15005d89) | One reset POST after two submissions | Oracle rejected counting | Plan |
| [Cal admin length](https://github.com/calcom/cal.diy/commit/91274d8e) | 15-character minimum hint | Binding evidence | Plan |
| [Cal signup](https://github.com/calcom/cal.diy/commit/79f09267) | Uppercase, lowercase and digit hint | Plan | Plan |
| [Cal Google login](https://github.com/calcom/cal.diy/commit/3d89809e) | Disable alternate login while pending | Unsupported state | Unsupported state |
| [Cal incomplete form](https://github.com/calcom/cal.diy/commit/9104545a) | Disable update for missing password | Unsupported state | Unsupported state |
| [Cal retry](https://github.com/calcom/cal.diy/commit/668ea088) | Clear previous API error | Missing literal | Missing literal |
| [Dub OTP](https://github.com/dubinc/dub.link/commit/17c2a93e) | Reject weak password | Implementation conflict | Plan |
| [Dub partner](https://github.com/dubinc/dub.link/commit/793fcc56) | Return to partner root | Mixed binding and conflict | Plan |
| [Dub next](https://github.com/dubinc/dub.link/commit/172f1bbd) | Follow next after credentials | Mixed binding and conflict | Plan |
| [Dub magic link](https://github.com/dubinc/dub.link/commit/51211bda) | Surface rate limit despite OK response | Implementation conflict | Plan |
| [Dub program](https://github.com/dubinc/dub.link/commit/20a59b13) | Preserve program slug on login | Mixed route and conflict | Invalid dynamic route citation |

A stopped at the oracle in 4/11 cases and at the actor in 6/11. D stopped at the oracle in 3/11 and exhausted actor validation once. All completed plans matched their expected entry paths, A 1/11 and D 7/11. One paired case yielded plans in both arms, six only in D and four in neither. Strict manual review counted two unambiguous implementation-conflict refusals in A and zero in D. Three more A responses combined a conflict with missing evidence. A's debounce refusal misdescribed the [request checker](../src/oracle.mjs), which counts exact matches. Both arms correctly identified gaps in the available check language for disabled state and the missing error literal. The inherited automatic classifier has a broad default and can misclassify these explanations. The table uses the recorded reasons.

Among accepted oracle outputs, A retained 7/7 and D retained 8/8 requested outcomes. The corresponding coverage over all cases was 7/11 and 8/11. We checked exact path, literal and request values and read the semantic checks against the manifest. The automatic `goldMatch` tests only the kind for semantic checks. The partner case checks pathname alone and cannot distinguish hostnames. Substring grounding can also accept translation keys, placeholders or identifiers that are unavailable at runtime. No inference about execution follows from these counts.

## Paired Chrome tests

The [first browser log](../runs/exp-real-defects-browser.json) and [supplement](../runs/exp-real-defects-supplement.json) contain seven blocks for six distinct cases. Each completed plan ran once on each build in a fresh Chrome 153.0.8010.52 context at 1440 × 900. The same plan, local fixture and executor served both versions. The mall builds used Git archives, a copy of the installed frontend dependencies, and mocked HTTP responses. No production backend was contacted. Semantic checks used the same model as judge. A distinction requires a fixed-side PASS and buggy-side FAIL.

| Case | Reference and target | A | D |
| --- | --- | --- | --- |
| Mall `3f764d6` | Login with review reply permission, expect translated permission | Actor refused due to missing translation | PASS / FAIL |
| Mall `d50fdc7` | Login with legacy shop payload lacking avatar and version | Actor questioned fixture | PASS / FAIL |
| Mall `e53699d`, corrected fixture | Restore an authenticated session on fresh entry | PASS / FAIL | PASS / FAIL |
| WebTestBench 0003, item 11 | Reject a duplicate application for seeded job and email | Actor questioned seed and implementation | PASS / FAIL |
| WebTestBench 0052, item 14 | Reject saving an empty draft | PASS / FAIL | PASS / FAIL |
| WebTestBench 0074, item 10 | Reject a blank task name | Actor questioned missing parent handler and validation | PASS / FAIL |

**First attempts** distinguished 1/6 for A and 5/6 for D, with 16 Chrome sessions. In the first restoration block, the fixed app successfully requested a session and then fetched the dashboard. An unmatched overview request received the fixture's default 401 and returned the app to login. A also generated unsupported F5, so both of its sessions blocked. D failed on both builds. We added a valid empty overview response on both sides and repeated the entire block, including generation. The source hash stayed the same. Both new plans used Tab after a fresh authenticated navigation. This tests session restoration on entry, without a second explicit reload. The rerun also changed A's action, so the improvement cannot be attributed solely to the fixture.

**With that replacement**, A distinguished 1/3 mall and 1/3 WebTestBench cases. D distinguished 3/3 in each stratum. A's four remaining trials stopped before execution. All eight executed pairs distinguished versions, with no buggy passes. There were four D-only distinctions, two ties and zero A-only distinctions. The small, selected sample and unequal execution rates preclude a general false-pass claim. Across both logs including the original restoration attempt there were **20 actual Chrome sessions**, 35 generation calls and 8 judge calls. Including the Next.js log gives 18 blocks, 36 arm trials and 85 generation calls for 17 unique cases.

[WebTestBench](https://huggingface.co/datasets/friedrichor/WebTestBench/tree/2feeec346c71f7adb30dff9c64e185bb4cdfc0fe) ships 100 application archives and checklist annotations. We selected three self-contained React/Vite apps with failed constraint items. Archive sizes were 213,547, 211,529 and 211,909 bytes. All three matched the pinned Hugging Face LFS digests. We installed dependencies with lifecycle scripts disabled and built the unmodified applications and local reference repairs sequentially. These repairs are ours. The dataset provides no paired upstream fix for these trials. We used concrete validation messages as observable proxies for preventing invalid writes. In 0074 the blank-input annotation was operationalized as requiring the seed schema's Task Name. The job route was instantiated from the shipped template and fixture ID. For 0052 and 0074 we also pinned button lines. The executor observes visible outcomes after settling, without a persistence or database audit.

## Citation-based impact

[Runner](../evals/eval-impact-history.mjs) · [Results, plan hashes, commit labels and probes](../runs/exp-impact-history.json)

We froze nine distinct generated plans from mall revision `2adee59` and retrospectively checked **33 consecutive first-parent commits** from `346e989` through `2adee59`. Each committed tree was checked out in an isolated clone and compared with its parent using `analyzeImpact({ base })`. The unit is a commit–plan pair. A manually labeled affected scenario includes edits to its screen, route loader, entry guard or required identity/bootstrap code. Sibling routes alone do not qualify. This is a single-reviewer relevance judgment, not an observed regression label. The registry postdates most snapshots. Historical missing references can reflect files that had yet to be introduced, and the plans themselves may contain imprecise citations.

| Stratum | Commits | Skipped / possible | Reduction | TP | FP | FN | TN |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All | 33 | 229/297 | 77.1% | 12 | 56 | 16 | 213 |
| No labeled impact | 25 | 176/225 | 78.2% | 0 | 49 | 0 | 176 |
| Some labeled impact | 8 | 53/72 | 73.6% | 12 | 7 | 16 | 37 |

Micro recall was **12/28 (42.9%)** and precision **12/68 (17.6%)**. On 16/25 unrelated commits every plan was skipped. Shared router changes selected unrelated plans. The UUID compatibility fix affected both entry points and accounted for nine missed labels. Omitting that commit raises recall to 12/19 (63.2%). Three shop identity edits contributed six misses and session restoration missed the product plan. Treat file-level selection as a triage aid. It is unsafe as the sole regression gate.

* **Broken references.** Across the 33 trees the independent blob-length check found eight missing or out-of-range plan references, all in the earliest tree. The analyzer reported exactly those eight. Six separate synthetic changes covered deletion, truncation, an in-place label, ID and route change, and an unrelated review utility. Deletion and truncation flagged 6/6 invalidated citations. The three in-place changes selected the affected plan but flagged 0/3 stale citations. An in-range reference does not establish semantic validity.
* **Uncovered pages.** The diff inventory contained 17 newly added page modules. Registration had a plan. The other 16/16 were flagged, with zero extra flags among additions. At the tip, 52 page modules had no citation. The inventory counts modules, so a route within a shared module can still lack coverage.

## Reproduction

Run from the project root with Node 24, Git, authenticated GitHub CLI, Python 3, Chrome and the local gateway. The existing mall dependencies and generated plan files listed under `planMeta` are required. The runs directory is ignored by Git. Retain the logs and input plans with the replication bundle. Gateway outputs can vary.

```sh
npm test
npm run eval
node evals/runner.mjs --repo ../cal.diy --suite evals/cal-diy.json --provider openai --model codex/gpt-6.2-sol --out runs/eval-cal-v2.json
node evals/runner.mjs --repo ../dub.link --suite evals/dub-link.json --provider openai --model codex/gpt-6.2-sol --out runs/eval-dub-v2.json
node evals/eval-real-defects.mjs --out runs/exp-real-defects-replication.json
node evals/eval-impact-history.mjs
```

The default historical runner uses the corrected overview fixture. To reproduce the first fixture, use `--ids mall-restore --omit-overview` and a separate output. Optional `--cache DIR` accepts parent files under `DIR/<parent SHA>/<repo-relative path>` and the named archive files at its root. The runner checks the source slice or archive digest. The original experiment used cached GitHub blobs and verified archives. No Docker service or monorepo production build was needed.
