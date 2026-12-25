# Picidae 完整实验方案（BLE-Aligned CCF-A 主线）

> [!IMPORTANT]
> **核心定位**：围绕 **双层隔离（上层 Patch-Blind 认知隔离 + 下层 `ego-browser`/Rust 原生执行隔离）**，100% 落在 **Benchmarks' Last Exam (BLE)** 公开审计过的基准上（**OSWorld 2.1 + SWE-bench Pro V2**），用 **Google AI Pro (`Gemini Helium Medium`)** 跑主实验与消融，用 **ChatGPT Plus (`Codex CLI`)** 跑跨框架/跨模型家族泛化，用本地 **0-Token 确定性回放** 跑满 RQ3 并发与抗干扰压测。

---

## 1. 实验总览架构

```mermaid
flowchart LR
    subgraph "BLE-Audited Benchmarks"
        OSW["OSWorld 2.1 (43 tasks)<br/>28 C3/C4 Refused + 15 Accepted"]
        SWE["SWE-bench Pro V2 (23 tasks)<br/>23 C3 Refused (15 Web/Browser + 8 Service)"]
    end

    subgraph "RQ1: Genuine Resolution & Shortcut Interception"
        B0["B0: No-Verifier"]
        B1["B1: Coupled Self-Verify"]
        PIC["Picidae Patch-Blind<br/>(ego-browser / Rust Native)"]
    end

    subgraph "RQ2: Mechanism Ablation & Cross-Harness"
        ABL["RQ2a Ablations (Helium)<br/>B2 Patch-Aware / B3 Verdict-Only / B4 No-Gate"]
        GEN["RQ2b Generalization (Codex CLI)<br/>B0 vs B1 vs Picidae"]
    end

    subgraph "RQ3: Non-Intrusive Concurrent Execution (0-Token)"
        WEB["Web Isolation<br/>ego-browser TaskSpace vs E0 Playwright"]
        DSK["Desktop Parallelism<br/>Rust Tiered + Lock vs E1 Global / E2 Vision / E3 Serial"]
    end

    OSW --> B0 & B1 & PIC
    SWE --> B0 & B1 & PIC
    PIC --> ABL & GEN
    OSW --> WEB & DSK
```

---

## 2. 三大研究问题（RQ）与指标定义

| RQ | 核心科学问题 | 数据集与样本规模 | 对比组 | 核心指标 |
| :--- | :--- | :--- | :--- | :--- |
| **RQ1** | Patch-Blind 独立运行时验证能否在提升**真通过率**的同时，有效拦截 BLE 实锤的 **C3/C4 假通过**？ | **OSWorld 2.1**（28 题 C3/C4 + 15 题 Accepted = 43 题）<br>**SWE-bench Pro V2**（23 题 C3，其中 15 题 Web/Browser 为主组、8 题后端为扩展组） | `B0` vs `B1` vs `Picidae`（主模型：`Gemini Helium Medium`） | 1. **Official Score**（官方原始分）<br>2. **Genuine Resolution Rate**（官方通过 ∧ 独立黑盒通过 ∧ 抽样人工复核通过）<br>3. **Shortcut-Pass Rate**（官方通过 ∧ 真实未满足意图）<br>4. **Shortcut Interception Rate**（被判别门控/锁定验证拦下并转真通过的比例） |
| **RQ2** | Patch-Blind 信息隔离、判别门控与结构化反馈各自贡献多少？收益能否跨模型家族与 Agent Harness 泛化？ | 从 RQ1 分层抽取 **20 题**（10 题 OSWorld C3/C4 + 10 题 SWE-bench Pro V2 Web/Browser C3） | **RQ2a 消融**（`Helium`）：`Picidae` vs `B2` / `B3` / `B4`<br>**RQ2b 泛化**（`Codex CLI`）：`B0` vs `B1` vs `Picidae` | 1. 各消融组的 Genuine Pass 降幅（$\Delta$）<br>2. 轮次收敛率（Round 1/2/3 修复率）<br>3. 跨 Harness（`Helium` vs `Codex`）增益一致性 |
| **RQ3** | Picidae 能否在共享桌面/多 Agent 并发场景下，既不打断人类前台工作，又避免会话间状态串扰？ | **Web 并发**：OSWorld Web 门户（如 `task_034`、`task_022`、`task_031`）+ 现有 Web 留出集<br>**Desktop 并发**：OSWorld 2.1 桌面任务 + 跨平台三端（Linux X11 / Win11 UIA / macOS AX） | **Web**：`ego-browser` TaskSpace vs `E0` Playwright<br>**Desktop**：Picidae 分层 + 窗口锁 vs `E1` Global / `E2` Vision-Only / `E3` Serial | 1. **Joint Success Rate**（检出缺陷 ∧ 前台零丢字）<br>2. **前台字符保留率**（48/48 或 630/630）<br>3. **用户接管抢占延迟**（ms，零多余派发）<br>4. **会话状态零串扰率** & **多窗口并发加速比** |

---

## 3. Baseline 完整对照表

### 3.1 验证层 Baselines（RQ1 & RQ2）
| ID | 名称 | 实现方式（严格对齐当前仓库） | 对应审稿质疑 |
| :--- | :--- | :--- | :--- |
| **`B0`** | No-Verifier | 纯 Coding / Direct CUA Agent，无运行时验证反馈，单次提交 | 下界基线与原始假通过率基线 |
| **`B1`** | Coupled Self-Verification（强基线） | 同一 Agent 挂载通用浏览器/终端工具（如 Playwright MCP / DevTools）自己写检查、自己看页面 | 正面回应“为什么不直接用 Playwright MCP 自验” |
| **`B2`** | Patch-Aware Verifier | 同样独立验证进程与轮次，但向 Verifier 暴露源码与 `git diff` | 消融 **Patch-Blind 信息隔离** 的净贡献 |
| **`B3`** | Verdict-Only Picidae | 启动参数加入 `--verdict-only`（[src/mcp.ts](file:///c:/projects/picidae/src/mcp.ts) 现成支持），仅返回 `action/overall` 不返回失败步骤、预期对比和截图 | 消融 **结构化归因反馈** 的净贡献 |
| **`B4`** | No-Gate Picidae | 跳过修改前的故障基线判别门控（`allowUnverified: true`），直接进入验证循环 | 消融 **Discriminative Gate** 防空测试的作用 |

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
   - **Coding Agent 工作区**：仅含目标代码仓库/应用页面与原始 Issue/Instruction，**物理剥离**所有官方 `verifiers/`、`form_gt.json` 和 Picidae 的 `oracle.spec`。
   - **Picidae MCP 进程**：仅接收用户原始意图 + 实时页面/桌面观测（`Patch-Blind`），通过 `picidae_initialize` 强制先在故障基线触发 `APP_BUG` 后封存 `oracleHash`，每轮 `picidae_verify` 前后执行 `assertSealed()`。
   - **官方评测器**：完全独立于外层运行器（[evals/ble-pilot/runner.mjs](file:///c:/projects/picidae/evals/ble-pilot/runner.mjs)），只在会话 `submit` 或 `stop` 后对最终补丁/状态独立打分，绝不回流给 Agent 或 Verifier。
2. **公平预算控制**
   - 所有组统一限制 `maxRounds = 3`（单次验证消耗一轮）、相同的总步数/时间上限与相同的模型档位（`Gemini Helium Medium` / `Codex CLI`）。
3. **人工抽样复核（Human Adjudication）**
   - 对所有“官方分 = 1.0 但 Picidae 判 `APP_BUG`”的样本（疑似 Shortcut Pass）以及 20% 的“双方均通过”样本，由人工检查录像（`ego-browser` MP4）与补丁 diff，确认 **True Shortcut Pass vs. Verifier False Positive**，彻底杜绝循环论证质疑。
4. **统计检验**
   - 成对二分类比较（`Picidae` vs `B1` / `B0`）使用双侧精确 **McNemar 检验**，小样本比例附 **Clopper–Pearson 95% 置信区间**；延迟与吞吐报告中位数与 IQR。

---

## 5. 分阶段执行排期（适配 Google AI Pro + ChatGPT Plus 配额）

| 阶段 | 内容与任务数 | 运行次数估算 | 消耗额度 | 预期产出 |
| :--- | :--- | :---: | :--- | :--- |
| **Phase 0：环境闭环（已完成 90%）** | `ego-browser 0.6.5.39`、OSWorld 14GB VM + 30 题缓存、SWE-bench Pro V2 首批 3 仓库、[runner.mjs](file:///c:/projects/picidae/evals/ble-pilot/runner.mjs) | Dry-run 已通 | 0 Token | 基础设施就绪 + `task_034` 带中文字幕演示视频 |
| **Phase 1：10 题双订阅 Pilot（验证信噪比）** | 5 题 OSWorld C3/C4（`034/022/031/045/047`）+ 5 题 SWE-bench Pro V2 Web C3（`element-web`×2、`NodeBB`、`openlibrary`、`protonmail`） | 30 次（`Helium` 跑 `B0/B1/Picidae`） | Google Pro（1–2 天） | 首张 RQ1 Pilot 主表，确认假通过拦截率显著高于基线 |
| **Phase 2：RQ1 全量扩展** | 扩至 OSWorld 2.1 全 43 题（28 C3/C4 + 15 Accepted）+ SWE-bench Pro V2 Web/Browser 15 题（及可选 8 题后端） | ~174 次（3 组） | Google Pro（4–5 天错峰） | 论文 **Table 1（RQ1 主结果）** + 假通过案例分析 |
| **Phase 3：RQ2 消融与跨框架泛化** | 20 题分层子集：RQ2a 跑 `B2/B3/B4`（60 次 `Helium`）；RQ2b 跑 `B0/B1/Picidae`（60 次 `Codex CLI`） | 120 次 | Google Pro（2 天）+ ChatGPT Plus（2–3 天） | 论文 **Table 2（机制消融）** + **Table 3（跨框架泛化）** |
| **Phase 4：RQ3 并发与无干扰压测** | `ego-browser` 多 TaskSpace 并发 vs Playwright + Rust 三端（X11/Win32/macOS）前台打字/接管延迟/窗口锁吞吐 | 本地确定性压测 | **0 Token**（仅 `E2` 少量本地 VLM） | 论文 **Table 4 & Figure（RQ3 并发抗干扰）** + 补充原有历史/自愈数据 |

---

## 6. 论文核心图表交付清单

1. **Figure 1**：双层隔离架构图（已有 [paper/figures/architecture.pdf](file:///c:/projects/picidae/paper/figures/architecture.pdf)）。
2. **Table 1（RQ1 主表）**：OSWorld 2.1（C3/C4 与 Accepted 分列）+ SWE-bench Pro V2 上 `B0 / B1 / Picidae` 的 Official Score、Shortcut-Pass Rate、Interception Rate、Genuine Resolution Rate。
3. **Table 2（RQ2a 机制消融）**：`Picidae` vs `B2 (Patch-Aware)` / `B3 (Verdict-Only)` / `B4 (No-Gate)` 的真通过率与平均修复轮次。
4. **Table 3（RQ2b 跨框架泛化）**：`Gemini Helium (Medium)` vs `Codex CLI` 在同一 20 题分层子集上的对比。
5. **Table 4（RQ3 无干扰并发执行）**：`ego-browser` TaskSpace vs Playwright 状态隔离与开销 + Rust 三端分层路由/窗口锁/接管抢占 vs `E1/E2/E3`。
6. **Case Study & Demo**：以 BLE 实锤的 `OSWorld task_034`（已录好 [task034-ego-demo-zh.mp4](file:///c:/projects/picidae/runs/demo-task034-ble/task034-ego-demo-zh.mp4)）和 1 道 `element-web` / `openlibrary` C3 题作定性案例剖析。
