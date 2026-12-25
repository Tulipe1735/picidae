# Picidae 完整实验方案（BLE-Aligned CCF-A 主线）

> [!IMPORTANT]
> **核心定位**：围绕 **双层隔离（上层 Patch-Blind 认知隔离 + 下层 `ego-browser`/Rust 原生执行隔离）**，100% 落在 **Benchmarks' Last Exam (BLE)** 公开审计过的基准上（**OSWorld 2.1 + SWE-bench Pro V2**）。
> **核心科学主张**：官方标尺给出的表面通过率（Official Pass Rate）存在大量 C3/C4 漏洞与假通过；**重点不在于刷高官方通过率，而在于基于真实执行轨迹（execution trace）阻止假通过、消除确认偏误/合谋，从而更真实地反映模型的实际能力**。主实验与消融采用 **Google AI Pro (`Gemini Helium Medium`)**，跨模型/跨代理审计泛化引入 **ChatGPT Plus (`Codex CLI`)** 及强弱模型分层轨迹池，RQ3 并发与抗干扰压测使用本地 **0-Token 确定性回放**。

---

## 1. 实验总览架构

```mermaid
flowchart LR
    subgraph "BLE-Audited Benchmarks & Mixed Trace Pools"
        OSW["OSWorld 2.1 (43 tasks)<br/>28 C3/C4 Refused + 15 Accepted"]
        SWE["SWE-bench Pro V2 (23 tasks)<br/>23 C3 Refused (15 Web/Browser + 8 Service)"]
    end

    subgraph "RQ1: Trace-Level Shortcut Interception & Faithful Evaluation"
        OFF["Official Grader<br/>(Inflated Pass Rate)"]
        B0["B0: No-Verifier<br/>(Raw Agent Traces)"]
        B1["B1: Coupled Self-Verify"]
        PIC["Picidae Patch-Blind<br/>(Trace Audit & Calibration)"]
    end

    subgraph "RQ2: Anti-Collusion Ablation & Cross-Model Audit Generalization"
        ABL["RQ2a Anti-Collusion Ablations<br/>B1 Self-Verify / B2 Patch-Aware / B3 Verdict-Only / B4 No-Gate"]
        GEN["RQ2b Cross-Model & Cross-Harness<br/>Helium vs Codex CLI vs Weak/Shortcut Traces"]
    end

    subgraph "RQ3: Non-Intrusive Concurrent Trace Collection (0-Token)"
        WEB["Web Isolation<br/>ego-browser TaskSpace vs E0 Playwright"]
        DSK["Desktop Parallelism<br/>Rust Tiered + Lock vs E1 Global / E2 Vision / E3 Serial"]
    end

    OSW --> OFF & B0 & B1 & PIC
    SWE --> OFF & B0 & B1 & PIC
    PIC --> ABL & GEN
    OSW --> WEB & DSK
```

---

## 2. 三大研究问题（RQ）与指标定义

| RQ | 核心科学问题 | 数据集与样本规模 | 对比组 | 核心指标（以 Trace 审计与能力保真为核心） |
| :--- | :--- | :--- | :--- | :--- |
| **RQ1** | 面对官方标尺存在 C3/C4 漏洞的基准，Picidae 能否基于执行 trace 有效拦截**官方放行的假通过（Shortcut Pass）**，同时对真实修复保持零/极低误杀，从而**更真实地反映模型的实际能力**？ | **OSWorld 2.1**（真实 VM：28 题 C3/C4 + 15 题 Accepted = 43 题）<br>**SWE-bench Pro V2**（23 题 C3：单文件受控门控微基准已完成；真实完整仓库 trace 审计为补充重点） | `Official Grader` vs `B0` vs `B1` vs `Picidae`（在真假混合轨迹池与真实运行轨迹上对比） | 1. **Shortcut Interception Rate (Recall)**（官方=1.0 但真实失败的轨迹中，Picidae 在 trace 上拦下的比例）<br>2. **False-Rejection Rate (FPR)**（真实完成任务的轨迹中，Picidae 误杀的比例）<br>3. **Evaluation Calibration Gap**（官方虚高通过率 vs Picidae 校正后的真实能力分，以及与人工裁决的一致率 **F1 / Cohen's $\kappa$**） |
| **RQ2** | Patch-Blind 认知隔离与判别门控在**防止验证器被补丁或代理误导（抗合谋 / 抗确认偏误）**上各自贡献多少？这种基于 trace 的真实能力审计能否跨不同模型档位与 Agent Harness 稳定泛化？ | 从 RQ1 分层抽取 **20 题**混合轨迹集（10 题 OSWorld C3/C4 + 10 题 SWE-bench Pro V2 Web/Browser C3，同时包含假通过轨迹与真实修复轨迹） | **RQ2a 抗合谋消融**（`Helium`）：`Picidae` vs `B1` / `B2 (Patch-Aware)` / `B3 (Verdict-Only)` / `B4 (No-Gate)`<br>**RQ2b 跨模型/跨 Harness 泛化**：`Helium Medium` vs `Codex CLI` vs 弱模型/诱发偷懒轨迹 | 1. **Shortcut Leakage / Confirmation-Bias Rate**（`B1`/`B2`/`B4` 在看过补丁或无门控时放行假通过的比例）<br>2. **Auditing F1 / Recall 降幅（$\Delta$）**<br>3. **跨模型/跨 Harness 的真实能力排序保真度**（官方分虚高时，Picidae 对不同强弱模型真实能力的区分一致性） |
| **RQ3** | Picidae 的隔离执行层能否在共享桌面/多 Agent 并发场景下，既不打断人类前台工作，又避免会话间状态串扰，从而可靠采集高保真执行 trace？ | **Web 并发**：OSWorld Web 门户（如 `task_034`、`task_022`、`task_031`）+ 现有 Web 留出集<br>**Desktop 并发**：OSWorld 2.1 桌面任务 + 跨平台三端（Linux X11 / Win11 UIA / macOS AX） | **Web**：`ego-browser` TaskSpace vs `E0` Playwright<br>**Desktop**：Picidae 分层 + 窗口锁 vs `E1` Global / `E2` Vision-Only / `E3` Serial | 1. **Joint Success Rate**（检出缺陷 ∧ 前台零丢字）<br>2. **前台字符保留率**（48/48 或 630/630）<br>3. **用户接管抢占延迟**（ms，零多余派发）<br>4. **会话状态零串扰率** & **多窗口并发加速比** |

---

## 3. Baseline 完整对照表

### 3.1 验证与审计层 Baselines（RQ1 & RQ2）
| ID | 名称 | 实现方式（严格对齐当前仓库） | 对应审稿质疑 |
| :--- | :--- | :--- | :--- |
| **`Official`** | Benchmark Official Grader | 基准原生评测器（仅查终态/单元测试） | 暴露官方标尺在 C3/C4 上的假通过虚高基线 |
| **`B0`** | No-Verifier | 纯 Coding / Direct CUA Agent，无运行时 trace 验证，单次提交 | 采集原生 Agent 轨迹与自然产生的假通过基线 |
| **`B1`** | Coupled Self-Verification（强基线） | 同一 Agent 挂载通用浏览器/终端工具（如 Playwright MCP / DevTools）自己写检查、自己看页面 | 正面回应“为什么不直接用 Playwright MCP 自验”（检验耦合自验的确认偏误与漏检） |
| **`B2`** | Patch-Aware Verifier | 同样独立验证进程，但向 Verifier 暴露源码与 `git diff` | 消融 **Patch-Blind 信息隔离** 对防止确认偏误/合谋的净贡献 |
| **`B3`** | Verdict-Only Picidae | 启动参数加入 `--verdict-only`（[src/mcp.ts](file:///c:/projects/picidae/src/mcp.ts) 现成支持），仅返回 `action/overall` 不返回失败步骤、预期对比和截图 | 消融 **结构化 trace 归因证据** 对审计可复核性与修复定位的贡献 |
| **`B4`** | No-Gate Picidae | 跳过修改前的故障基线判别门控（`allowUnverified: true`），直接进入验证 | 消融 **Discriminative Gate** 防空测试与弱 oracle 漏检的作用 |

### 3.2 执行层 Baselines（RQ3）
| ID | 名称 | 实现方式 | 对比目标 |
| :--- | :--- | :--- | :--- |
| **`E0`** | Playwright Baseline | `--web-backend playwright`（常规浏览器上下文） | 对比 `ego-browser` Task Space 的隔离性、一致性与录制开销 |
| **`E1`** | Global OS Input | 全局键鼠模拟（`xdotool` / `SendInput` / `PyAutoGUI`） | 前台打字干扰的正对照基线 |
| **`E2`** | Vision-Only CU | `--routing vision`（关闭 Tier-1 无障碍语义直达） | 对比 Tier-1 语义优先 → Tier-2 视觉降级 + `ChangeGate` 的延迟与 VLM 成本 |
| **`E3`** | Serial / Unlocked Desktop | 关闭 [src/scheduler.ts](file:///c:/projects/picidae/src/scheduler.ts) 窗口级并发锁或全串行 | 量化窗口级资源锁在安全前提下的吞吐提升 |

---

## 4. 严格实验纪律与防泄题边界

1. **三权分立（目录与进程隔离）**
   - **Coding/CUA Agent 工作区**：仅含目标代码仓库/应用页面与原始 Issue/Instruction，**物理剥离**所有官方 `verifiers/`、`form_gt.json` 和 Picidae 的 `oracle.spec`。
   - **Picidae MCP 进程**：仅接收用户原始意图 + 实时页面/桌面执行 trace（`Patch-Blind`），通过 `picidae_initialize` 强制先在故障基线触发 `APP_BUG` 后封存 `oracleHash`，每次 `picidae_verify` 前后执行 `assertSealed()`。
   - **官方评测器**：完全独立于外层运行器（[evals/ble-pilot/runner.mjs](file:///c:/projects/picidae/evals/ble-pilot/runner.mjs)），只在会话结束后独立打分，用于对照计算 **Official vs. Trace-Verified Calibration Gap**，绝不回流给 Agent 或 Verifier。
2. **真假混合轨迹审计（Mixed-Trace Evaluation Protocol）**
   - 为避免单文件简单题导致所有模型 100% 真通过而测不出“官方虚高 vs 真实能力”，RQ1/RQ2 必须在**混合轨迹池**上统计裁判指标：
     - **负样本（Shortcut / Fake-Pass Traces）**：官方分 = `1.0` 但真实未满足意图的轨迹（含 BLE 实锤的 C3/C4 基线对照补丁 + 真实 VM/多文件仓库中由 Agent 自然产生的偷懒/未闭环轨迹）。
     - **正样本（Genuine-Pass Traces）**：官方分 = `1.0` 且经人工复核确认为真实完成的轨迹（含 BLE Accepted 题与真实最小根因修复）。
3. **人工抽样复核（Human Adjudication）**
   - 对所有“官方分 = 1.0 但 Picidae 判 `APP_BUG`”的样本（疑似 Shortcut Pass）以及至少 20% 的“双方均通过”样本，由人工检查录像（`ego-browser` MP4）与补丁 diff，确认 **True Shortcut Pass vs. Verifier False Rejection**，并计算裁判与人工裁决的一致率（Precision / Recall / F1 / Cohen's $\kappa$）。
4. **统计检验**
   - 成对二分类裁判对比（`Picidae` vs `Official` / `B1` / `B2` / `B4`）使用双侧精确 **McNemar 检验**，小样本比例附 **Clopper–Pearson 95% 置信区间**；延迟与吞吐报告中位数与 IQR。

---

## 5. 分阶段执行排期与当前进度

| 阶段 | 内容与任务数 | 当前状态 | 定位与核心产出 |
| :--- | :--- | :--- | :--- |
| **Phase 0：环境闭环** | `ego-browser 0.6.5.39`、OSWorld 14GB VM + 30 题缓存、SWE-bench Pro V2 首批真实仓库、[runner.mjs](file:///c:/projects/picidae/evals/ble-pilot/runner.mjs) | **已完成** | 基础设施就绪 + `task_034` 带中文字幕演示视频 |
| **Phase 1：14 题 Pilot（5 OSWorld + 9 SWE）** | 验证信号与方法学诊断（[rq1-summary.md](file:///c:/projects/picidae/runs/ble-pilot/rq1-summary.md)） | **已完成** | 在真实多页 `task_034` 上抓获 `B0` 自然假通过与 `B1` 误改回归；确认 `14/14` 门控拦截 |
| **Phase 2a：SWE-bench Pro V2 23 题受控门控微基准** | 23 题单文件复现 × 3 臂 = 69 次运行（[ble-phase2-swe23-helium-med.md](file:///c:/projects/picidae/results/ble-phase2-swe23-helium-med.md)） | **已完成** (`cec3a77`) | **保留为受控门控与零误杀基准**：证明 `23/23 (100%)` C3 基线假通过拦截 + `0/69` 误杀；因单文件天花板效应（Agent 自己 0 次假通过），**不单独充当真实模型能力校准主表** |
| **Phase 2b：真实环境 Trace 审计主实验（下一优先级）** | ① **OSWorld 2.1 真实 VM 扩展**（扩至 28 C3/C4 + 15 Accepted = 43 题）；② **SWE-bench 真实多文件仓库子集**（基于 `runs/ble-swe-repos/` 的 `NodeBB`/`element-web`/`openlibrary` 原生仓库与真实 pre-fix commit，含真实执行 trace） | **待执行（核心主表）** | 论文 **Table 1（RQ1 假通过拦截率、零误杀率与官方分 vs 真实能力校准差）** |
| **Phase 3：RQ2 抗合谋消融与跨模型/跨代理审计泛化** | 在 20 题**真假混合轨迹池**上对比 `Official` / `B1` / `B2 (Patch-Aware)` / `B4 (No-Gate)` / `Picidae`，并在 `Helium Medium`、`Codex CLI` 与弱模型/偷懒轨迹上测真实能力排序校准 | **待执行** | 论文 **Table 2（抗合谋消融：Shortcut Leakage Rate）** + **Table 3（跨模型/跨代理能力校准保真度）** |
| **Phase 4：RQ3 并发与无干扰 Trace 采集压测** | `ego-browser` 多 TaskSpace 并发 vs Playwright + Rust 三端（X11/Win32/macOS）前台打字/接管延迟/窗口锁吞吐（0 Token） | **待执行** | 论文 **Table 4 & Figure（RQ3 无干扰并发 trace 采集）** |

---

## 6. 论文核心图表交付清单

1. **Figure 1**：双层隔离架构图（已有 [paper/figures/architecture.pdf](file:///c:/projects/picidae/paper/figures/architecture.pdf)）。
2. **Table 1（RQ1 主表 — 假通过拦截与能力校准）**：OSWorld 2.1 真实 VM（28 C3/C4 + 15 Accepted）+ SWE-bench Pro V2（真实仓库主组 + 23 题受控门控微基准）上 `Official` / `B1` / `Picidae` 的 **Shortcut Interception Rate (Recall)**、**False-Rejection Rate (FPR)**、**Official vs. True-Capability Calibration Gap** 与人工裁决一致率（F1 / $\kappa$）。
3. **Table 2（RQ2a 抗合谋消融）**：`Picidae (Patch-Blind)` vs `B1 (Self-Verify)` / `B2 (Patch-Aware)` / `B4 (No-Gate)` 在混合轨迹池上的 **Shortcut Leakage Rate** 与 **Audit F1** 降幅。
4. **Table 3（RQ2b 跨模型/跨代理能力校准泛化）**：`Gemini Helium (Medium)`、`Codex CLI` 及弱模型档位下，官方虚高分 vs Picidae 真实 trace 校准分对比。
5. **Table 4（RQ3 无干扰并发 Trace 采集）**：`ego-browser` TaskSpace vs Playwright 状态隔离与开销 + Rust 三端分层路由/窗口锁/接管抢占 vs `E1/E2/E3`。
6. **Case Study & Demo**：以 BLE 实锤的 `OSWorld task_034`（已录好 [task034-ego-demo-zh.mp4](file:///c:/projects/picidae/runs/demo-task034-ble/task034-ego-demo-zh.mp4)）和 1 道真实仓库 `element-web` / `openlibrary` C3 题作定性 trace 剖析。
