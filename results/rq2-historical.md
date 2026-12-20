# 独立缺陷集与商城 RQ2 证据核查

2026-12-20 核查本地工作区、已有实验工作树、原始运行目录与 GitHub `main` 的 `7cf0ffa`。早期“前两项 P0 已完成”指[计算器上的交叉实验](p0/README.md)。远端 `a68960f` 的[汇总](https://github.com/Tulipe1735/picidae/blob/a68960f/results/issta-evidence.md)已单列跨应用留出集和机制重跑。

## 跨应用独立缺陷集

本地 [E3 协议](../evals/e2-e3-e5.md)计划 50 项任务，列出 5 条候选线索。现有目录中可核验入组 **0 项**。独立集校验器及其测试已写好，尚未找到同时提供来源快照、盲写意图、独立双版本见证和工件摘要的用例清单。不要将历史 24 题、同仓库重采样、P0 或 P3 加入这个分母。

先把一条非计算器候选跑通。提取者仅阅读修复前材料，保存原始快照并冻结意图。另一人配对两个版本、固定构建和种子。第三人独立核对并归档同一操作在缺陷版失败、修复版通过的证据。运行时同时传入 `--suite` 与 `--independent-evidence`。校验器能检查文件摘要和角色字段，无法证明参与者实际保持盲法。当前运行器还要求缺陷版本为修复版本的第一父提交。入组前核对项目与开发集是否重叠，并保留排除记录。

## 商城旧日志复算

从 2026-12-18 的三个 `runs/exp-deconfounded-*-r2.json` 取出 72 个完整变体块、288 个 E1–E4 判定。旧报告没有 `designHash`，也没有按块记录文件路径。用变体 ID 关联[补丁清单](../evals/mall-mutants-24.json)，其 SHA-256 与 `4f41899` 的版本相同。文件归属依赖这份清单，无法从原始结果单独核实当时的完整环境。还原的[脱敏结果](rq2-historical.json)保留日志摘要和双版本判定。每行四个字符依次为 E1–E4，D 表示正常版 PASS、变体 FAIL，F 表示双 FAIL，B 表示双 BLOCKED。

| 生成模型 | E1 | E2 | E3 | E4 | 严格检出差中差 | 按文件翻转的双侧 p |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GPT-6.2-Sol | 23/24 | 22/24 | 3/24 | 20/24 | +75.0 个百分点 | 0.015625 |
| Gemini 4 | 23/24 | 23/24 | 15/24 | 23/24 | +33.3 个百分点 | 0.03125 |
| Qwen3-VL 8B | 12/24 | 11/24 | 11/24 | 11/24 | +4.2 个百分点 | 1 |

逐变体按严格检出计算 (E4 − E3) − (E2 − E1)，保留阻塞分母，按 8 个补丁文件聚合并枚举 256 种符号翻转。该分析假设文件间独立、零假设下组内总差值对称，未校正多重比较。所有任务来自同一项目，旧 E3/E4 指令与可见信息同时变化。**只能报告配置差异，无法归因于信息隔离，也不能从该表推断人工审核的拒答率。**

在仓库根目录执行复算。持有原始日志时可额外检查脱敏导出是否一致。

```bash
node evals/rq2-historical.mjs
node evals/rq2-historical.mjs --extract runs | diff -u results/rq2-historical.json -
```

## 修订协议小试

`60a447f` 修正了同一策略下 Actor 的提示词，包含设计摘要的检查点会拒绝旧日志。2026-12-20 用修订脚本在商城 `2adee59`、Chrome 153.0.8010.52、GPT-6.2-Sol 下仅试跑 RM01，种子 42，检索 pinned。前两次使用同一设计摘要 `0024d30dd96024c92172eb8af45c885812bf6af51af5a01b1cf025eb68e78c3b`。

| 尝试 | 回放 | E1 | E2 | E3 | E4 |
| --- | ---: | --- | --- | --- | --- |
| 首次 | 8 | PASS→FAIL | PASS→FAIL | PASS→BLOCKED，判定 HTTP 502 | PASS→FAIL |
| 独立重试 | 6 | 生成 HTTP 502，双 BLOCKED | PASS→FAIL | PASS→FAIL | PASS→FAIL |
| 加入网关重试后 | 8 | PASS→FAIL | PASS→FAIL | PASS→FAIL | PASS→FAIL |

[三次逐臂记录](rq2-rm01-pilot.json)保留原始日志摘要、版本、执行顺序、计划摘要、判定结果和错误。前两次没有传输计数器，均保留原始 HTTP 502。第三次模型和采样参数不变，仅调整该运行器的传输处理，遇到 HTTP 502/503/504 时对同一请求最多重试两次，分别等待 2 秒和 4 秒。每个变体块的 `transport` 单列逻辑请求数、追加尝试次数和各次网关失败，终止失败的 `delayMs` 为 0。第三次共 14 次模型请求，**实际网关重试为 0**，成功不能归因于重试。重试行为由[注入错误测试](../test/rq2-gateway.test.mjs)验证。

三次都是同一任务的管线验证，不合并或择优。模型服务错误仍可能被运行器归为 `broken_test` 或 `gen_invalid`，正式分析必须单列服务错误。尚缺修订版全量 pinned 和 dynamic 的独立日志，以及盲审的拒答原因。重跑前移除下面的单例筛选，并为不同检索模式分配独立的输出文件。

```bash
out=$(mktemp -d runs/rq2-check-XXXXXX)
CHROME=$(command -v google-chrome) node evals/compare-deconfounded.mjs \
  --model codex/gpt-6.2-sol --provider openai --reasoning low \
  --arms E1,E2,E3,E4 --only RM01-register-wrong-phone-copy \
  --retrieval pinned --out "$out/rm01.json"
```
