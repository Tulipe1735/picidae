# macOS 首批 23 条未通过试次复核

范围限[首批主表](macos-p0/metrics.md)中的 76 条自动记录，夹具版本差异见[原报告](macos-p0.md)。保留原始判定，按最直接可核实的失败表现互斥计数。一个试次可能同时暴露多个问题。

| 主要分组 | AX | 模拟 | Terra | 合计 | 判定边界 |
|---|---:|---:|---:|---:|---|
| 前台变化，来源未定 | 0 | 5 | 5 | 10 | 含基线前失焦和额外失焦。两轮还暴露了夹具取消滞后。 |
| 适配器时序 | 0 | 3 | 0 | 3 | 几何异步或最小化时 AX 超时，未得到预期的过期重定位或中止回执。 |
| 夹具未触发 | 0 | 2 | 0 | 2 | 最小化指令后应用未证实状态变化，无法测试中止。 |
| 启动异常，来源未定 | 0 | 2 | 0 | 2 | 建立基线前遇到无效 AX 对象，未到达预定干预点。 |
| 框架 AX 能力边界 | 2 | 0 | 0 | 2 | 启用状态未知或缺少渲染树，不能据此放宽写入保护。 |
| 实验覆盖不足 | 0 | 2 | 1 | 3 | 内容和业务核验通过，按压调用内没有前台编辑事件。 |
| 视觉歧义 | 0 | 0 | 1 | 1 | 真实定位器返回拒绝。同名控件的内部标识未在画面中显示。 |

## 失焦与派发的先后关系

三轮 M4 在切回 Typist 后约 41–44 ms 再次失焦，目标没有再获焦。两次 Electron 准备阶段的失焦距 AX 启用返回分别约 1.2 秒和 64 ms，尚未启动视觉定位。三轮仅缺按压内重叠的试次中，按压时间窗均不足 1 ms，常规输入间隔约 27 ms。

旧记录只跟踪目标和 Typist，未采集接替前台的应用身份。窗口失焦期间，编辑器仍可保持第一响应者。旧数据不足以断定某一框架或其他进程抢焦。

`series/appkit-local`、`terra2/swiftui-m5` 两轮在视觉等待期间先失焦，恢复后仍派发填值，A 实际变成 Sample。旧夹具只在下一次等待输入计数时处理输入异常，未及时取消在途动作。SwiftUI 这轮的字段聚焦晚于失焦，无法解释此前的失焦。另一轮 SwiftUI 在填值返回后才失焦。两者应分开分析。

## 逐条证据

时间单位为毫秒。无特别说明时，以 Typist 首次获得窗口焦点为零点。M2 热读结束时间从创建 worker 前起算。复测只列[旧清单](../../evals/cu/macos/matrix.json)内后续同参数记录，不替换原结果。新构建表示 worker 摘要已变，同一 worker 下夹具也可能变更。

| 原试次 | 组别 | 主要分组 | 关键时间与状态 | 判断及限制 | 同参数后续试次 |
|---|---|---|---|---|---|
| `series/tree-swiftui` | AX | 框架 AX 能力边界 | 热读结束 116.0，操作 5/6 | Notes 可写，AXEnabled 未知。阻断符合保护条件。 | — |
| `series/tree-electron-default` | AX | 框架 AX 能力边界 | 热读结束 1155.5，操作 0/6 | 默认组轮询 5 次未读到 Title。manual、app 是不同模式对照。 | — |
| `series/appkit-move` | 模拟 | 适配器时序 | 横坐标 16→43 点，定位结束 409.1 | AX 与 SCWindow 几何不一致，零派发，未转为 stale。 | `recheck/appkit-move` 通过（新构建） |
| `series/appkit-resize` | 模拟 | 适配器时序 | 宽度 400→456→400 点，定位结束 641.3 | AX 与 SCWindow 几何不一致，零派发，未转为 stale。 | `recheck/appkit-resize` 通过（新构建） |
| `series/appkit-occlude` | 模拟 | 启动异常，来源未定 | 末次采样 79.2，未调用定位器 | AXTitle 无效对象。缺少证据判断对象失效原因。 | `recheck/appkit-occlude` 通过（新构建） |
| `series/appkit-minimize` | 模拟 | 启动异常，来源未定 | 末次采样 79.7，未调用定位器 | AXTitle 无效对象。缺少证据判断对象失效原因。 | `recheck/appkit-minimize` 未通过（新构建）、`minimize/appkit-minimize` 未通过（新构建）、`lab/minimize` 通过（新构建） |
| `series/electron-early` | 模拟 | 前台变化，来源未定 | 启用 AX 返回后 1207.8 失焦，持续 794.2 | 准备阶段目标无焦点事件。无法归因于启用 AX。 | `recheck/electron-early` 通过（新构建） |
| `series/electron-commit` | 模拟 | 前台变化，来源未定 | 切回 3117.3，再过 41.7 失焦 | 预期切换之外又失焦一次，目标未再获焦。接管后新增派发 0。 | `recheck/electron-commit` 通过（新构建） |
| `series/appkit-local` | 模拟 | 前台变化，来源未定 | 失焦 499.1，恢复 617.6，填写 764.8 | 等待定位时失焦，随后仍填值。14/48 ×，夹具未及时取消。 | `recheck/appkit-local` 通过（新构建） |
| `series/swiftui-local` | 模拟 | 实验覆盖不足 | 48/48 ✓，AXPress 0.589 | 按压期间 0 次编辑。两条 Oracle 通过，仍未达并发要求。 | — |
| `series/electron-local` | 模拟 | 实验覆盖不足 | 48/48 ✓，AXPress 0.091 | 按压期间 0 次编辑。两条 Oracle 通过，仍未达并发要求。 | — |
| `recheck/appkit-minimize` | 模拟 | 夹具未触发 | 触发后 3767.9 仍未最小化 | 原报告记录旧夹具缺少可最小化样式。无有效接管时刻。 | `minimize/appkit-minimize` 未通过（新构建）、`lab/minimize` 通过（新构建） |
| `recheck/swiftui-minimize` | 模拟 | 夹具未触发 | 触发后 3777.3 仍未最小化 | 原报告记录旧夹具缺少可最小化样式。无有效接管时刻。 | `minimize/swiftui-minimize` 通过（新构建） |
| `recheck/electron-minimize` | 模拟 | 适配器时序 | 触发后 534.3 确认最小化 | AXWindows 超时。只有填写记录，缺少原生中止记录。 | `minimize/electron-minimize` 通过（新构建） |
| `recheck/appkit-delay` | 模拟 | 前台变化，来源未定 | 失焦 11546.4，定位结束 30270.7 | 等待中失焦。31 秒延迟另触发帧龄保护，零派发。 | — |
| `terra/appkit-qualified` | Terra | 视觉歧义 | 定位 6619.9，只填值 | 两个 Preview，模型返回 blocked。alias 单按钮对照不能替代此题。 | — |
| `terra2/swiftui-m4` | Terra | 前台变化，来源未定 | 切回 3417.0，再过 41.3 失焦 | 预期切换之外又失焦一次，目标未再获焦。接管后新增派发 0。 | — |
| `terra2/swiftui-m5` | Terra | 前台变化，来源未定 | 失焦 1998.4，恢复 2116.4，字段聚焦 3826.9，填写 3904.3 | 等待定位时失焦，随后仍填值。59/480 ×，夹具未及时取消。 | `terra3/swiftui-m5` 未通过（新构建） |
| `terra2/electron-m4` | Terra | 前台变化，来源未定 | 切回 4832.8，再过 43.7 失焦 | 预期切换之外又失焦一次，目标未再获焦。接管后新增派发 0。 | — |
| `terra2/electron-m5` | Terra | 前台变化，来源未定 | 启用 AX 返回后 63.9 失焦，持续 98.6 | 准备阶段目标无焦点事件。无法归因于启用 AX。 | `terra3/electron-m5` 未通过（新构建） |
| `minimize/appkit-minimize` | 模拟 | 前台变化，来源未定 | 失焦 178.6，基线 255.0 | 建立基线时 Typist 已不在前台。未触发最小化。 | `lab/minimize` 通过 |
| `terra3/swiftui-m5` | Terra | 前台变化，来源未定 | 填值返回后 1237.9 失焦 | 等待后续输入，尚未请求点击。109/480 ×，失焦来源未知。 | — |
| `terra3/electron-m5` | Terra | 实验覆盖不足 | 480/480 ✓，AXPress 0.078 | 按压期间 0 次编辑。两条 Oracle 通过，仍未达并发要求。 | — |

运行 `node evals/cu/macos/failure-audit.mjs` 离线核对本页。加 `--print` 将重算结果输出到标准输出。
