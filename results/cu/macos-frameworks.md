# SwiftUI 与 Electron 双窗口实验 · M4 和 M5

2026-12-20，在 macOS 26.6、Apple Silicon、Swift 6.4.4、Rust 1.100.1、Node 26.8.2 和 Electron 45.8.1 上完成。代码基线为 `137f50d`。本轮从 [AppKit 初轮](macos.md) 扩展到两种后台目标，前台始终是独立 AppKit Typist。

**结论**　SwiftUI 和 Electron 各有一轮真人输入逐字匹配、前台未失焦、A 预览正确且 B 无编辑。三个 M4 场景各跑一次，两个框架都在第一步后中止。普通速度自动组均缺少点击调用期间的编辑证据，高频组也有一次缺失。SwiftUI 需要改变应用内编辑焦点，不能据此承诺所有应用均无干扰。

[20 条脱敏试次](macos-frameworks.json) · [适配指南](../../docs/macos-adapter.md) · [实验入口](../../evals/cu/macos.mjs) · [证据判定](../../evals/cu/macos/evidence.mjs)

## 使用相同的业务标准

目标应用启动两个同 PID、不同窗口编号的文档 A 和 B，两个窗口都提供 Title 和 Preview。B 先获得编辑焦点，随后独立的 Typist 成为前台。Picidae 按 PID 和标题绑定 A，沿用[两步计划](../../evals/cu/plan.json)，写入 Sample 再点击 Preview。正常组检查 Title 值和新增 Ready Sample。另用目标应用独立记录实际文本、预览次数、窗口焦点和 B 的变化。

| 路径 | 实际动作及独立证据 | 已知限制 |
|---|---|---|
| SwiftUI | [NSHostingView 内的 SwiftUI 表单](../../evals/cu/macos/Fixture.swift)使用独立的可观察模型。写入前先请求字段的 AXFocused，核对原窗口和控件，再写 AXValue。评分器要求 `source=binding` 和实际按钮回调 | 未聚焦时曾出现 AX 回读正确而模型仍空，预览为 Ready。启用聚焦后，正式 M5 组 B 的编辑焦点都转移到 A，B 的文本未变。涉及未提交编辑时应避免使用此模式 |
| Electron | 两个 [BrowserWindow](../../evals/cu/macos/electron/main.cjs) 运行隔离的本地页面。Rust 向已绑定的进程请求 AXManualAccessibility，等待其文档树。独立 [preload](../../evals/cu/macos/electron/preload.cjs) 通过 IPC 上报输入、点击和 DOM 状态 | 本轮均经原生 AX 执行，未用 CDP。启用辅助功能会影响该进程。DOM activeElement 与 AppKit firstResponder 含义不同，不能跨框架比较这一列的焦点持有方式 |

两种增强模式均要求显式正 PID。普通 CLI 默认仍为 `standard`，实验通过框架选项明确选择增强模式。准备动作分别写入 `field_focus` 和 `manual_ax` 及对应的返回记录，不能在接管后追加。表中派发指计划中的填写和点击。

## M4　两步之间接管

下表记录发送干预命令前的最后一次状态采样至 Rust 中断记录的耗时，单位为毫秒，包含进程通信与调度。激活组由测试应用触发真实窗口切换，随后切回 Typist。关闭组直接关闭后台 A。始终在已完成填值后干预，等待空闲 worker 中断，再尝试通过旧会话调用第二步。

| 干预 | SwiftUI | Electron | 每个试次的预期与实测 |
|---|---:|---:|---|
| 激活 A，再切回 | 8.41 | 16.92 | User takeover，接管后新增派发 0 |
| 激活 B，再切回 | 17.91 | 14.65 | User takeover，接管后新增派发 0 |
| 关闭后台 A | 0.76 | 3.07 | Window disappeared，关闭后新增派发 0 |

六轮全部保留第一次填写，Preview 回调均为 0，B 编辑均为 0。切到 B 同样中止，符合当前的进程级守卫。未测试慢 AX 调用或视觉推理进行中的接管，也没有声称已经撤回系统接收的动作。

## M5　前台输入保护

每个框架收录一轮常规速度自动输入、连续三轮高频自动输入和一轮真人输入。各轮的两个业务断言均通过，A 仅触发一次预览。正式观测区间内两种框架均未记录 Typist 窗口或编辑器失焦、目标窗口激活或文档 B 文本变化。准备阶段和正式观测区间分别记录。

| 负载 | SwiftUI 严格通过 | Electron 严格通过 | 最终输入 | AXPress 调用内的编辑更新次数，左为 SwiftUI，右为 Electron |
|---|---:|---:|---|---|
| 常规合成，每字符约 27 ms | 0/1 | 0/1 | 两轮均 48/48 | 0 ｜ 0 |
| 高频合成，8 个按键一批确认 | 2/3 | 3/3 | 六轮均 480/480 | 2、2、0 ｜ 1、2、1 |
| 真人键盘 | 1/1 | 1/1 | 两轮均 24/24 | 0 ｜ 0 |

**为何文本完整也会未通过？** 所有组都要求填写和点击发生在第一条至最后一条已提交的编辑通知之间。自动组另要求 AXPress 调用开始与返回之间至少一次编辑更新。常规组的 AXPress 分别约 1.58 ms 和 2.55 ms，高频 SwiftUI 第三轮约 0.69 ms。这三轮都未覆盖更短的调用区间，保留原有失败判定。不能把它们解释为丢字，也不能拿高频结果替代常规组。

**真人输入。** 两组都是在第 4、12 个已提交字符处观察到派发。SwiftUI 还记录了应用内聚焦。两组的有效输入时间均包围两个动作，但未捕获单次调用内的编辑。SwiftUI 在点开始之前有过一次 Typist 失焦和恢复；正式基线从开始后取样。24/24 指最终文本与给定短句逐字一致，不用于推断原始物理按键数量。

## 对照与调试发现

- Electron 默认启动且未显式请求 AX 的一轮没有读到初始 Title，未派发操作。由应用主动启用辅助功能后，激活 A 触发中止，约 11.82 ms。主实验走 worker 手动启用路径。不同组使用独立进程和 profile。参见 [Electron 辅助功能说明](https://www.electronjs.org/docs/latest/tutorial/accessibility)。
- Electron 有过 AX 写入返回早于渲染进程发布新值的情况。现对原控件进行有限时间的只读复核，禁止补发。普通 GUI 测试入口和 `peck run` 各自验证过两步操作。
- **SwiftUI 调试异常。** 一次早期高频试跑开始时 Typist 已有 1 个未提交字符，最终观察到 490 个字符，预期 480。B 的绑定在请求 AXFocused 期间、写入 Sample 之前增加了 1 个字符。现有证据不能确定原因。这次按失败记录，不能宣称从未发生误投。另一次切至 B 的准备阶段存在组字，末尾 Typist 有 4 个字符，按无效试次处理。后续增加启动前空闲检查、空白且无组字的起始条件和编辑历史复核，并重新运行三种干预。测试进程的这些检查不能保证第三方应用内的编辑器也没有待提交内容。
- 另有一次 Electron 启用 AX 期间 Typist 窗口失焦，未发送业务动作。后续试次检查启用前后的焦点记录。这里保留开发异常描述，未把开发过程中不同版本的探针与正式样本合并计算通过率。
- AppKit 回归覆盖切到 A 和常规输入，各一次。中止约 14.47 ms，接管后零派发。自动输入 48/48，AXPress 期间 3 次编辑更新。

## 环境与证据

使用 [Electron 45.8.1 官方发行包](https://github.com/electron/electron/releases/tag/v45.8.1)。arm64 压缩包 SHA-256 与官方发布元数据一致。该包使用链接器生成的临时签名，没有密封的资源清单，严格的 `codesign --verify --deep --strict` 整包检查未通过。本次用原包运行，未重签或更改系统安全设置。运行时和各次 profile 不进仓库。



Rust 和 Swift 记录同机 uptime，Electron 记录主进程接收事件的时刻。该版本的 Node 高精度时钟与系统 uptime 存在偏移。实验在操作前后用原生命令采样，检查 Electron 时钟落在哪种时基，统一换算为 uptime。校准不确定或偏移漂移达到 1 ms 时试次失败。IPC 收到通知的时间和渲染器执行回调的准确时间仍有差异。

归档按数组顺序列出 SwiftUI 第 1–8 条和 Electron 第 9–16 条。每组依次为三种 M4、常规 M5、三轮高频 M5、真人 M5。第 17–18 条是 Electron 默认与应用启用对照，第 19–20 条为 AppKit 回归。开发期间的调试异常另述于上节。样本来自同一台机器，真人每种框架一次，不能据此估计长期事故率。后续加严了组字和焦点历史校验，未要求参与者为这些校验重复输入。

## 复现

按[适配指南](../../docs/macos-adapter.md)构建并检查权限。运行时使用合成内容并暂时停止其他桌面操作。模拟输入只在自有前台应用的响应链中进行，不使用全局键盘注入。

```sh
bash evals/cu/macos/setup-electron.sh
for framework in swiftui electron; do
  for trigger in focus focusB closeA; do
    node evals/cu/macos.mjs --framework "$framework" --scenario m4 --trigger "$trigger"
  done
  for load in local stress stress stress human; do
    node evals/cu/macos.mjs --framework "$framework" --scenario m5 --typing "$load"
  done
done
node evals/cu/macos.mjs --framework electron --scenario m4 --electron-ax default
node evals/cu/macos.mjs --framework electron --scenario m4 --electron-ax app
```

未满足验收时对应命令返回非零。保留每轮输出的目录，按顺序传给 `node evals/cu/macos/summary.mjs`。汇总仅包含操作、计数、判定和耗时等元数据。原始日志、输入样本、Electron profile 与运行时均留在 Git 忽略的 `runs/` 下。
