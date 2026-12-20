# macOS AppKit 双窗口实验 · M4 与 M5

2026-12-20 在 Apple Silicon、macOS 26.6、Swift 6.4.4、Node 26.8.2 和 Rust 1.100.1 上进行。基线为 `c70717e`，本轮为 `feat/macos-adapter` 上的开发验证。见[macOS 适配指南](../../docs/macos-adapter.md)、[脱敏试次记录](macos-appkit.json)、[实验入口](../../evals/cu/macos.mjs)与[评分代码](../../evals/cu/macos/evidence.mjs)。

**本机结论**　使用 AX 直接操作后台 AppKit 文档 A，预览正确，文档 B 保持空白。人工输入的有效试次中，前台内容逐字匹配，窗口和编辑器均未记录失焦。另做三种干预，均中止旧会话且未派发第二步。这是小样本功能验证，不能外推到其他应用、系统版本、视觉或 CGEvent 路径。

## 测试设计

目标 AppKit 进程同时打开 A、B 两个文档，均有同名 Title、Preview 和状态标签。B 先获得应用内编辑焦点，再启动独立的前台 Picidae Typist。执行器按 PID 与标题锁定 A，复用[现有计划](../../evals/cu/plan.json)和独立 Oracle。先把 Title 设为 Sample，再调用 Preview 的 AXPress。正常组核验字段值及新增的 Ready Sample。两个文档独立记录实际值、变化和回调次数，Typist 记录窗口与编辑器焦点事件。

Rust 在系统调用前、返回后和中止时记录单调时间。Swift 使用同机 uptime，纳秒按十进制字符串传输。dispatch 是紧邻系统调用前的尝试记录，缺少对应 returned、动作回执或应用侧证据均不能认定成功。报告不把接管前已完成的动作抹掉。

## M4　接管和窗口失效

表中每种干预各收录一次。测试程序通过真实 AppKit 窗口激活或关闭触发事件。完成第一步后，在第二步前主动干预，激活组再切回 Typist。等待 AXObserver 在 worker 空闲时触发会话取消，再用原会话尝试执行第二步，确认被拒绝。

| 干预 | 中止原因 | 触发至中止记录 | 干预前填写 | 干预后新增派发 | Preview 回调 |
|---|---|---:|---:|---:|---:|
| 激活目标 A，再切回 | User takeover | 17.42 ms | 1 | 0 | 0 |
| 激活同进程 B，再切回 | User takeover | 14.06 ms | 1 | 0 | 0 |
| 关闭后台 A | Window disappeared | 2.09 ms | 1 | 0 | 0 |

激活组预期 Typist 失焦一次。当前按目标进程激活保守中止，因此切到 B 也会停止。延迟起点为发送干预命令前一次状态采样，包含测试进程通信和调度。这里未测试真人手动切换、慢 AX 调用中途抢占或模型推理中的接管。

## M5　前台输入与后台操作

| 负载 | 结果 | 发生填写、点击时已提交的字符数 | 前台窗口 / 编辑器失焦 | B 变化 | Oracle |
|---|---|---|---|---:|---|
| 应用内合成按键 | 48/48，逐字一致 | 4、24 | 0 / 0 | 0 | 2/2 |
| 真人键盘，有效轮 | 24/24，逐字一致 | 4、12 | 0 / 0 | 0 | 2/2 |

- 合成组只向处于前台的自有 Typist 编辑器通过 NSApp.sendEvent 发送按键，每个字符间隔约 27 ms。独立异步循环持续打字。AXPress 的调用与返回之间有 4 次编辑更新。它不经过系统全局键盘路由，与真人组分开报告。
- 真人组由用户点击开始后手打。两步都处于首次与末次编辑通知之间。有效轮共收到 26 次编辑通知，文本长度曾回退。两次 AX 调用各自的起止区间内都没有新的编辑通知。24/24 表示最终文本与预期逐字相等，不表示记录了 24 个物理按键。没有收集系统全局键码。
- 保留两次早期真人组未通过记录。第一次在输入前点击使编辑框失焦，零字符、零派发，后增加手动开始按钮。第二次最终文本正确，但首次填写早于正式文本变更通知，无法证明两步都重叠。改为以已提交的编辑通知触发后，第三次通过。三次期间夹具逻辑有调整，不能合并计算稳定性通过率。
- 真人有效轮在最后一轮原生取消竞争修正前完成。修正后复验了三种 M4 和自动 M5。最后的自动组与真人组没有混算。未把开发时用于排障的早期自动试跑计入上表。

## 复现

需要可交互的已解锁 Mac、支持 Swift 6 的 Xcode 命令行工具、Rust stable 和 Node 22.18+。启动 worker 的宿主需要 macOS 辅助功能权限。当前仅走 AX，未请求屏幕录制，不使用全局鼠标或剪贴板。检查 `doctor` 的 `checks.nativeRust.ok` 和 `checks.nativeRust.capabilities.accessibility`。下方五条实验命令会激活独立测试窗口，避免在处理真实敏感输入时启动。

```sh
npm ci --ignore-scripts
npm run native:build
node src/cli.ts doctor --json
node evals/cu/macos.mjs --scenario m4 --trigger focus
node evals/cu/macos.mjs --scenario m4 --trigger focusB
node evals/cu/macos.mjs --scenario m4 --trigger closeA
node evals/cu/macos.mjs --scenario m5 --typing local
node evals/cu/macos.mjs --scenario m5 --typing human
```

真人组切换英文输入法，点 Typist 的「开始」，照打显示的短句，保留空格，无需回车。自动组按计划结束后会自行关窗。每次默认创建 `runs/appkit-*` 目录，也可通过 `--out` 指定一个新目录。正常试次在 `out` 目录生成 `report.json` 和 `actions.jsonl`。权限预检失败时还没有创建目录，编译或启动失败时可能只有报告。若监测记录缺失或验收未通过，脚本返回非零。使用 `node evals/cu/macos/summary.mjs <试次目录> ...` 从本地原始报告提取脱敏摘要，保留未通过的试次。摘要沿用运行时的评分，无法从中重新计算逐字匹配。不要上传原始事件时间线和窗口详情。

## 范围

本阶段仅验证 AppKit AX 语义操作。未验证 SwiftUI、Electron、视觉回退、系统键鼠模拟、复杂输入法和大样本压力场景。辅助功能写入与真实键入触发的业务事件可能不同。用户接管与系统调用无法原子化，已发送的动作无法撤销，不能根据单个中止信号断言没有副作用。
