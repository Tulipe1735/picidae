# How Much Verification Is Enough?

给定一个 PR 和一组强制检查，能否在控制漏检风险的前提下，用更低的总成本取得足够证据？

## 本地复现

Python 3.10+，仅用标准库。在仓库根目录运行

```sh
python3 -m unittest -v
python3 evaluate.py
python3 evaluate.py --mode greedy --data fixtures/pilot.json
```

这是离线基线，既不调用模型也不执行真实 PR。只在隔离环境回放未知代码。输出的 clean 仅表示参考测试没有失败，不能据此自动合并。

## 输入与目标

- fixtures/pilot.json 中每个 check 声明离散成本 cost 和可验证的行为 covers。
- 每个 PR 给出摘要 summary、不能省略的 must 和推断得到的 requires。示例中这些字段由人编写。
- fail 是参考运行中失败的检查列表，只在选完以后评分。真实数据应删除基础版本已失败的用例，单列基础设施失败和不稳定用例。
- 目标是在包含 must、覆盖 requires 的前提下，最小化各检查成本之和。无可行解时中止并要求复核。exact 枚举至多 18 个可选检查，greedy 每次取单位新增覆盖成本最低者。

| 合成基线 | 成本单位 | 检出的失败 PR |
|---|---:|---:|
| full | 552 | 5/5 |
| greedy | 103 | 4/5 |
| exact | 100 | 4/5 |

最后一例刻意漏标了 narrow。即使精确求解也会漏掉界面回归。优化器证明的是给定覆盖模型下的最小成本。这里没有训练数据，没有真实节省比例，也没有评估 JEPA。合计成本与并行流水线的墙钟时间应分开统计。

## 研究路线

1. 从 online-mall 采集历史变更、基线与候选版本的测试记录。先旁路打分，已有 CI 照常运行。用按时间切分的旧 PR 建立覆盖和耗时表，再用后续 PR 做盲测。
2. 比较全量、依赖图、历史失败排序、直接分类器和按需推理。仅当风险仍不明确且潜在收益超过推理成本时，再尝试 JEPA 预测动作后果。若推理后的成本下界加推理成本已不低于现有方案，在可靠性相同且下界有效时可以跳过。
3. 对照纯逻辑、窄屏遮挡、Windows 原生焦点三类任务，分别评估 API、浏览器与桌面 CU 能补到哪些证据。用 PowerToys 的一个子模块做跨仓库验证。不能执行的任务单列，不填成通过。
4. 短期输出临时验证计划。长期只把复核过的重复故障固化为 lint、断言或可重放脚本。冻结业务预期，所有规则变更走独立评审。

## 工具与边界

- formal/Verification.lean 定义可行性、最优性与跳过推理的充分条件。有 Lean 4 时可运行 `lean formal/Verification.lean`。未在此环境编译，也未证明 Python 实现与形式化模型等价。
- [AutoResearch](https://github.com/karpathy/autoresearch) 的实验思想用于 program.md。尚未运行自动搜索。
- [P-Accept](https://github.com/mikutyan4/P-Accept) 用于论文草稿与同领域论文的盲评比较。没有在 FSE 数据上完成校准前，不把其分数当作真实接收概率。项目不自动上传论文。
- 工业参照 [Predictive Test Selection](https://engineering.fb.com/2018/11/21/developer-tools/predictive-test-selection/) 和 [JiTTesting](https://engineering.fb.com/2026/10/29/security/catching-bugs-before-they-land-jittestings-human-on-the-loop-approach-at-full-scale/)。
