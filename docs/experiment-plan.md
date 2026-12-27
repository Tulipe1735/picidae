## 实验出发点：

cua benchmark 的 verifier 健壮性不够，可见[https://digest.hustwj.com/articles/CUA](https://digest.hustwj.com/articles/CUA) benchmark中的一些问题——以OSWorld2为例 [https://epoch.ai/benchmarks/osworld-2-1/review#methodology](https://epoch.ai/benchmarks/osworld-2-1/review#methodology)

## 创新点:

- OSWorld Verifier：人工预先编写评分条件，检查任务最终状态，必要时调用 LLM。
- Picidae Verifier：根据任务意图生成验证逻辑，主动操作应用、收集证据，并能通过反例迭代验证逻辑。**让 Judge 从被动评阅结果，变成能够主动寻找反例、执行检验，并根据错误判定持续改进自己的 verifier**

| 维度 | VAGEN | Picidae 的研究方向 |
| --- | --- | --- |
| 验证方式 | Agent 动态调用 CU、Shell、Python 寻找证据 | 将验证意图编译为可重复执行的检查 |
| GUI 操作 | 通用交互工具 | 基于控件语义和目标窗口的定向执行，视觉作为 fallback |
| 重复验证 | 再次运行 verifier 推理，获取多个判定 | 复用已有验证逻辑，减少重复推理 |
| 规模化 | 论文中的 read-only scaling 采用串行验证 | 通过 TaskSpace 与 Native Executor 支持隔离的并发验证 |
| 进化 | 增加推理采样，提高判定准确性 | 根据误判反例修正可持久化的验证逻辑 |

## 三个RQ以及对应实验:

- **RQ1 — Effectiveness：** Picidae 能否更准确地判定任务是否完成，并提升 Agent 的真实成功率？
- **RQ2 — Evolvability：** Verifier 能否从自身的误判中学习，通过 RSI 不断提高验证能力？
- **RQ3 — Scalability：** 当大量 Agent 同时执行任务时，这种验证机制能否在不相互干扰的情况下可靠、高效地并发运行？

| RQ | 实验 | 实验内容 |
| --- | --- | --- |
| **RQ1：Picidae 能否提升评测真实性与实际任务成功率？** | Exp-1 主实验 | Flawed OSWorld v2.1 三臂：原生 Agent、Self-verification、Picidae。比较官方评分，真实成功率，误判率及成本；复用 Benchmark Last Exam 公开轨迹审计官方 grader，检验 Picidae 能否减少假通过 |
| RQ1 | Exp-1a 反馈消融 | 比较仅提供 verdict 与提供完整失败证据，分析验证反馈对 Agent 修正错误的贡献。 |
| RQ1 | Exp-1b 跨 Benchmark | SWE-Bench Pro 答卷及三臂结果，检验方法能否迁移至软件工程任务。 |
| RQ1 | Exp-1c 跨模型与 Harness | 更换 Solver、Verifier 模型及成熟 harness（Kimi Code、Codex、MiniMax Code），检验方法的泛化性。 |
| RQ1 | Exp-1d 主动验证消融 | 复用主实验三臂中每份 Solver 终态，在独立副本上对比独立 LLM Judge、禁用主动交互的 Picidae、启用主动交互的 Picidae。两组 Picidae 固定验证程序和模型，仅切换主动交互。以 benchmark 声明的 ground truth 为准，比较误判率、验证准确率和成本，逐例分析主动交互证据纠正和新增的误判。 |
| **RQ2：Picidae 能否通过反例实现自我迭代？** | Exp-2 主实验（Controlled RSI） | 从任务意图生成初始 verifier R0，依据 benchmark 声明的 ground truth，通过开发集中的误判反例迭代至 R1、R2，在独立 holdout 上比较各轮的误判率,准确率和验证成本。 |
| RQ2 | Exp-2a RSI 对照 | 相同模型与迭代预算，对比基于实际反例的 RSI 与普通 LLM self-refinement，验证反例驱动机制的价值。 |
| RQ2 | Exp-2b RSI 泛化 | 更换候选状态、任务及 verifier 模型，检验迭代后的验证逻辑是否能迁移，而非记住已有反例。 |
| **RQ3：Picidae 能否支持可靠的并发验证？** | Exp-3 主实验 | 比较串行、2/4/8 路并发及不同执行机制，测量状态污染、判定一致性、前台干扰、运行时间与吞吐量。 |
| RQ3 | Exp-3a 跨平台与执行机制 | 在 Web、Windows、Linux、macOS 的对应执行环境中检验语义定位、定向操作、视觉 fallback 和隔离机制的效果。 |

### Ground truth 与评分口径

正式实验分两阶段。运行时只保留该臂所需的在线反馈，在官方 grading 前冻结轨迹、终态证据及可选的虚拟机快照，单独记录官方分数。实验结束后再审计轨迹、在快照副本上验证终态。审计器只接收对应证据，不接收分数，结果不回传 Solver。流程见[两阶段实验手册](../reproduce/STUDY.md)。评估时采用 benchmark 对相应答卷明确声明的 ground truth，单独记录官方得分。只有整题真值时只比较整题判定。真值缺失时报告覆盖率，不将该答卷计入准确率或误判率分母。只有独立于待测 grader 的参考判定才能用于估计该 grader 的误判率。RQ2 仅使用开发集真值修订验证程序，holdout 真值仅用于评测。
