# WebTestPilot on the online-mall mutations

**WebTestPilot distinguished 3/12 pairs by verdict and Arm D distinguished 12/12.** Two WebTestPilot reports identified the intended change (RM05 and RM22). RM12 failed before the mutant's altered success message could appear. The two false passes concern a silent POST (RM02) and a changed heading (RM09). Six individual WebTestPilot runs raised exceptions. This small, selected comparison measures the whole system, including tooling errors. It cannot estimate the causal contribution of intent isolation.

## Paired results

The [paired log](../runs/exp-wtp-vs-ours.json) records the clean and buggy runs separately. Each denominator is 12 pairs for outcomes or 24 browser runs for costs. The archive contains the matched D rows' outcomes, costs and buggy checks. The original D log retains the full generated plans.

| System | Discriminating | False pass | Broken on clean | Clean pass → buggy error | All `broken_test` | Calls/run¹ | Seconds/run¹ | Browser runs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| WebTestPilot | 3 (25%) | 2 (16.7%) | 3 | 4 | 7 (58.3%) | 7.21 | 51.171 | 24 |
| Arm D, pinned R2 | 12 (100%) | 0 | 0 | 0 | 0 | 1.96 | 6.661 | 24 |

The first four outcome columns partition these data. The fifth combines the third and fourth to reproduce the harness. Both false passes were weak. No inverted passes or generation refusals occurred. WebTestPilot loaded 24 test pages and captured 20 post-action states. Three precondition failures and one exhausted action prevented the other four. Among the **five** pairs with clean PASS and a normal buggy verdict, WebTestPilot discriminated three and passed two. That conditional result excludes the seven broken pairs and should not replace the full denominator.

| ID | WTP clean | WTP buggy | WTP pair classification | Calls, clean + buggy | Pair ms | D check(s) that failed on buggy |
|---|---|---|---|---:|---:|---|
| RM01 | FAIL | FAIL | Broken on clean | 4 + 3 | 57,820 | Meaning |
| RM02 | PASS | PASS | False pass | 9 + 7 | 138,523 | No request |
| RM03 | PASS | ERROR | Buggy error | 8 + 7 | 98,059 | Value |
| RM04 | PASS | ERROR | Buggy error | 8 + 7 | 101,447 | Checked |
| RM05 | PASS | FAIL | Discriminating | 8 + 7 | 96,327 | Meaning, no request |
| RM06 | PASS | ERROR | Buggy error | 9 + 7 | 92,306 | Meaning |
| RM07 | ERROR | FAIL | Broken on clean | 8 + 7 | 106,886 | Request, path |
| RM08 | PASS | ERROR | Buggy error | 9 + 7 | 108,088 | Path, appears |
| RM09 | PASS | PASS | False pass | 9 + 8 | 133,457 | Appears |
| RM11 | ERROR | FAIL | Broken on clean | 8 + 7 | 100,374 | Path |
| RM12 | PASS | FAIL | Discriminating, unrelated precondition | 8 + 3 | 98,076 | Appears |
| RM22 | PASS | FAIL | Discriminating | 8 + 7 | 96,741 | Meaning, appears |

¹ **Timing and call accounting.** Shared work is amortized over two runs. The benchmark excludes compatibility probes, the separate smoke test, builds and browser startup. It includes failed attempts and early exits. The numbers compare recorded work, with different instrumentation and incomplete D setup timing. They should not be used as a controlled speedup estimate.

| Recorded work | WebTestPilot | Arm D |
|---|---:|---:|
| Shared setup calls across 12 pairs | 12 parser | 36 plan generation |
| Runtime calls across 24 runs | 161 | 11 semantic judge |
| Total calls | 173 | 47 |
| Recorded setup ms | 60,627 | 97,171 excluding analyst |
| Recorded runtime ms | 1,167,477 | 62,686 |
| Runtime-only calls/run | 6.71 | 0.46 |
| Runtime-only seconds/run | 48.645 | 2.612 |

The WebTestPilot proxy counted 173 HTTP attempts, all HTTP 200. Besides parsing these comprise 30 page abstractions, 20 logical-page comparisons, 24 precondition generations, 24 action generations including repairs, 20 postcondition generations and 43 extractions. The timer runs from before context creation through close. Subtracting parser time gives runtime. D's historical log counts one shared analyst per pair plus observed oracle, actor and judge calls. It does not expose analyst retries or analyst duration. D runtime uses `totalMs - genMs`. Its 47 calls are the logged allocation, not independently counted HTTP attempts. Runtime-only averages describe this mix of failures and completed runs. No monetary costs were inferred.

## Scope

This study evaluates the public implementation of [Teoh et al., FSE 2026](https://doi.org/10.1145/3797115) on a new task set. The [paper](https://arxiv.org/abs/2602.11724) addresses the reliability of implicit GUI oracles through symbolization and executable assertions. The [upstream README](https://github.com/code-philia/WebTestPilot/blob/26ed5ad8f4f4325bfb47c44e2c796ad2dd6cc559/README.md) identifies SoM as the paper's action executor. We used the repository's supported Playwright code generator because this machine lacks a grounding server. This is an evaluation of that configuration. The paper's benchmark, executor, and published scores are outside its scope.

## What each system can verify

| Stage | WebTestPilot 0.1.5 at [26ed5ad](https://github.com/code-philia/WebTestPilot/tree/26ed5ad8f4f4325bfb47c44e2c796ad2dd6cc559/webtestpilot) | Arm D of the [controlled experiment](../evals/compare-2x2.mjs) |
|---|---|---|
| Intent | The BAML parser rewrites the original description into ordered condition, action and expectation triples. A condition is asserted before acting. It does no setup. | A shared analyst extracts trigger and outcome spans. The oracle receives the outcome alone. The actor receives the trigger and pinned mutant source without the outcome or checks. |
| Actions | Each action prompt contains the parsed action, screenshot, URL, title, viewport and Playwright AI accessibility snapshot. The executor validates and runs generated synchronous Python. It allows three repairs, with DOM summary fallback on the fourth attempt or when a snapshot fails. The action prompt does not explicitly receive the expectation. | The actor cites controls and an entry path from source. One structured action sequence is replayed on both builds. |
| Assertion design | Before or after the action the model sees the current full screenshot, history, action and relevant natural-language assertion. It writes Python. The supplied guidelines discourage exact keyword and URL checks. Runtime observations can influence how strictly expectations are interpreted. | Checks are fixed before either browser run. Deterministic checks cover added/removed text, path, field value, checkbox state and requests. A semantic check invokes a judge with the intent, required meaning and newly visible lines. A pass needs a verbatim line. |
| Observations | A session records element geometry, attributes, text and the DOM tree. Accessibility-tree distance chooses a prior page candidate. A vision call decides logical identity. A new identity gets a model-generated description and layout. State extraction uses the screenshot and a dynamic schema. Element extraction can additionally use cropped pixels and HTML. | Playwright reads body text, route and designated fields directly. The site records API requests separately during startup and replay. |
| Network evidence | The advertised assertion API exposes history, page identity, URL, title and structured extraction. It supplies no request ledger. A visible symptom can reveal a failed request. A screenshot alone cannot establish an exact POST or the absence of traffic. Python has access to a live session, so this is a statement about the supplied interface and observed runs, not an impossibility result. | [request](../src/oracle.mjs) requires exactly one matching method and path in the action window. Other requests can coexist. `noRequest` requires an empty action log. Both depend on the finite observation window and intercepted traffic. |
| Reuse | The parsed steps can be shared. Page abstraction, action code, assertions and extraction are generated again on each build. | A saved plan can be reused. Deterministic checks consume no replay tokens. [Recheck](../src/replay.mjs) verifies plan and mock hashes, origin, judge model, viewport list and count. It does not require identical application bytes across versions. |

The [entry point and parser](https://github.com/code-philia/WebTestPilot/tree/26ed5ad8f4f4325bfb47c44e2c796ad2dd6cc559/webtestpilot/src/webtestpilot) handle a BugReport at the step boundary. A failed precondition thus skips that step's action and postcondition. Subsequent steps can still run. [Oracle execution](https://github.com/code-philia/WebTestPilot/tree/26ed5ad8f4f4325bfb47c44e2c796ad2dd6cc559/webtestpilot/src/webtestpilot/assertion_api/oracle_execution) converts generated Pydantic schemas into BAML types and validates extracted values back in Python. A false assertion, failure message or missing callable can produce a BugReport. Other Python exceptions can propagate. A report is consequently evidence of a failed check, which still requires inspection for attribution.

## Protocol

- The requested IDs are RM01–09, RM11, RM12 and RM22. These are 12 patches, 11 distinct original Chinese descriptions (RM01 and RM02 coincide), and 11 distinct manifest labels. They span copy and content, hidden effects and API contracts, input retention, controls, navigation and stateful feedback. One app, selected mutations, and one draw per build limit generalization.
- Both arms use `codex/gpt-6.2-sol`. The existing [GPT R2 log](../runs/exp-2x2-gpt62sol-r2.json) supplies D by exact mutant ID. All selected D plans executed. This subset omits both D abstentions in the full 24. No new D outcomes were generated. Model aliases and wall times come from separate sessions. Serving conditions, model revisions and decoding parameters may differ.
- The [driver](../evals/compare-wtp.mjs) imports [buildMallSnapshot](../evals/compare-p0.mjs) for clean and patched builds at online-mall/web commit `2adee59bdbfa0a44ae2a55265291089ae645fdbd`. It patches only a temporary Git archive, symlinks dependencies there and builds with `VITE_MALL_CHANNEL_KEY=pk_browser_demo`. The historical D file has no distribution hash, so byte parity cannot be verified retrospectively.
- A loopback HTTP adapter invokes [makeSite](../src/site.mjs) directly with the original resource type, body, method and path. It translates the origin to the harness's virtual host for matching. SPA documents, offline 401 defaults, body filters and storage initialization use the same code. RM06/07/11/12 use the auth fixture and RM22 uses the workspace fixture. Others use no mock file. The adapter records traffic independently for audit and supplies no logs to the model. Startup ends at the first BAML call after network idle, slightly before the action window in D.
- The [Python bridge](../evals/run_wtp_bridge.py) opens a fresh isolated Chrome 153.0.8010.52 at 1440 × 900, zh-CN with reduced motion and service workers blocked. It visits only the entry path from the matched D artifact. WebTestPilot receives no D selectors, assertions, destination hints beyond the intent, patch or source. Providing the entry path removes route discovery from its workload. D receives pinned source for binding.
- Clean runs precede buggy runs, serially. The real parser takes the unmodified description once per pair. The buggy session receives those serialized steps. Missing-step inference is enabled for unknown placeholders. The GPT registry handles all active BAML functions at temperature 0. The upstream pre/post budget is one attempt each. The bridge calls `WebTestPilot.run(session, steps, assertion=True, hooks=[...])`. No prompts, generated programs or checks are repaired by the evaluator.
- PASS means normal completion without a report. FAIL means normal completion with at least one report. ERROR records an exception. We use [classify2x2Trial](../evals/compare-2x2.mjs) directly. PASS → FAIL discriminates. A buggy PASS takes precedence and is inverted if clean failed, weak otherwise. The remainder is `broken_test`, which can include PASS → ERROR. A crash is never credited as detection. Clean non-passes are reported separately to expose any overlap with inverted passes.

## Interpreting the paired runs

**RM01 and RM02 share an intent.** The parser was called independently for each ID. On RM01 it put the value `123` in the condition and only the click in the action. Both builds correctly started with an empty field. Both preconditions raised reports before either click, so this pair tells us nothing about WebTestPilot's ability to recognize the incorrect eight-digit copy. RM02 instead put the fill and click in the action. This variation with identical text also cautions against attributing differences between IDs solely to the patches.

**RM02 isolates the missing network evidence.** Both action programs filled the accessible textbox 手机号 with `123` and clicked 获取验证码. Both builds displayed 请填写 11 位大陆手机号。 The clean action log was empty. The buggy one recorded `POST /api/store/mall/auth/challenges` against the local offline handler. No real SMS was sent. The parsed expectation retained the prohibition. Each generated postcondition acknowledged that request evidence was unavailable, yet both returned successfully after checking visible properties. D passed the copy requirement on both builds and failed only `noRequest` on the mutant. This is direct evidence of a missing observation, without needing a claim that the model copied buggy behavior. RM20 has a related patch but was outside this sample.

**RM03 separates observation failure from detection.** The generated Chinese role-based actions worked on both builds, including the floating phone input. The buggy run's structured extraction returned null for `phone_input_value` when BAML required a string. The clean run passed. The mutant raised a BAML validation error before a report could be delivered. D's direct field-value check failed while its copy and network checks passed. Treating any tool exception as a kill would overstate detection.

**RM04 failed in action generation.** The first generated action was the same role-based Playwright `check()` on both builds. The mutant exhausted the three snapshot attempts and DOM fallback. Its last program assigned a locator to `checkbox` and called methods through that variable. The action validator rejected the call root. The trace does not preserve every intermediate exception, so we cannot attribute all four failures to that restriction. D directly observed an unchecked value.

**RM05 is a genuine detection with partial coverage.** WebTestPilot recognized that 账号长度不足 20 位。 did not explain the staff email or 11-digit phone requirement. This produced a report only on the mutant. The action audit also shows an unexpected `POST /api/auth/shop_staff/emailpass`. The postcondition checked the feedback and did not test for traffic. D failed both checks. Using RM05 alone to argue that a GUI oracle detected a leak would conflate two simultaneous changes.

**RM06 reached the right endpoint on both builds.** The bad credentials matched the mocked 401 rule. With the banner suppressed on the mutant, extraction produced null for the required string `failure_message`. As in RM03, the tool signaled a problem via a schema exception. Neither exception constitutes a successful assertion failure under this protocol.

**RM07 has a visible proxy for an endpoint violation.** The clean build sent `POST /api/auth/shop_staff/emailpass` and reached `/merchant`. Postcondition execution raised a NameError for `urlsplit`. The buggy build sent `POST /api/auth/v1/legacy_staff_login`, which has no matching success fixture. It stayed at `/merchant/login`. WebTestPilot's BugReport cited the displayed login error. Its generated predicate examined the error and visible workspace, with no comparison of method or path. D failed both its exact request and path checks. Even with a working clean assertion, this mock makes an endpoint failure visually detectable. RM07 cannot establish whether a GUI oracle would notice a wrong endpoint returning an identical success response.

**RM08 distinguishes navigation from assertion execution.** The paired clean run passed on `/merchant/register`. The mutant reached `/merchant/activate` but raised an AttributeError because an AnyUrl object lacked `decode`. The assertion API prompt describes a string URL while the [abstract page model](https://github.com/code-philia/WebTestPilot/blob/26ed5ad8f4f4325bfb47c44e2c796ad2dd6cc559/webtestpilot/src/webtestpilot/data_models/abstract_page.py) uses Pydantic AnyUrl. D failed the destination and heading checks.

**RM09 shows an oracle that changed between builds.** The parsed expectation preserved the quoted 受邀账号激活. Both runs correctly navigated to `/platform/activate`. Clean extracted the heading but checked only that it was nonempty and the submit control was visible. Buggy checked four activation fields and the submit button, omitting the heading altogether. Thus 邀请通道维护中 passed. D's fixed `appears` check failed. Structural identification of an activation page can be reasonable for a loose page-level requirement. Under this benchmark the quoted text is part of the contract. The [upstream prompt](https://github.com/code-philia/WebTestPilot/blob/26ed5ad8f4f4325bfb47c44e2c796ad2dd6cc559/webtestpilot/baml_src/assertion_api/postcondition.baml) discourages exact matching. A single pair cannot separate that guidance, model variance and influence from the displayed page. The weaker check on clean already suggests caution in attributing this to mutation exposure.

**RM11 shows a report about missing evidence.** The POST to `/api/auth/platform_staff/emailpass` occurred on both builds. The buggy page stayed at `/platform/login`. Its postcondition asked `State.extract` to read network and navigation records, but that function sends only a screenshot plus an instruction and output schema. The check failed to confirm the POST and stopped before checking the redirect. The clean build reached `/platform` but raised a NameError for `urlsplit`. D passed the request check and failed only the path check.

**RM12 is a spurious discrimination.** Clean filled all five fields, submitted `POST /api/platform/activations` and verified the success confirmation. The buggy precondition requested editable field identifiers from the screenshot and then required a set containing `invitedEmail`, `smsVerificationCode` and `newPassword`. It reported those three missing. The form labels were present, but no action ran and no POST occurred. The patch changes only the post-submission success title, so this report cannot be attributed to that change. The primary rule still counts the pair as discriminating. D passed the POST check and failed the quoted success text.

**RM22 is a clear GUI success.** With the workspace fixture and logged-in storage seed, WebTestPilot clicked 邀请员工. Its postcondition checked the expanded panel and the 发送邀请 control. On the mutant it correctly reported that no panel opened and quoted 邀请功能已冻结. D also detected the change. No pair favored WebTestPilot over D under the verdict rule. The two systems had similar observable evidence for this control-state defect.

## Reproduction

With the sibling checkouts and the mall's dependencies already available, run from the adaptive-verification root. The live commands overwrite their respective JSON outputs. The audit only reads the saved run and inputs.

```sh
(cd ../WebTestPilot/webtestpilot && uv sync --frozen --no-dev && uv run --frozen --no-dev baml-cli generate)
node evals/compare-wtp.mjs --smoke
node evals/compare-wtp.mjs
node evals/compare-wtp.mjs --audit
```

Versions were Python 3.12.3, BAML 0.216.0 and Python Playwright 1.60.0. The bridge loads the upstream YAML and overrides the mode, codegen registry and missing-step flag in memory. The upstream generated assertions execute Python, so use an isolated environment and trusted inputs. The counting proxy forwards requests to Magpie at `http://127.0.0.1:3425/v1`. GPT passed both BAML text and image probes. In a separate compatibility probe Gemini's parser request returned HTTP 400 for missing contents. This says nothing about Gemini's general visual capabilities.

The excluded [clean RM08 smoke run](../runs/exp-wtp-smoke.json) reached `/merchant/register` through the expected Chinese link. The postcondition then raised a Python NameError for `urlsplit`. The official executor uses separate global and local dictionaries for generated Python. Such an error is consistent with a generated function losing access to a top-level import. The exact failing assertion was not appended to the upstream trace, so that explanation remains tentative. The scorer keeps exceptions distinct from hook reports. Probe and smoke calls are excluded from the main table.
