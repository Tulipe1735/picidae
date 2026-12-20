# Picidae macOS 适配指南

**2026-12-20 · AppKit、SwiftUI 和 Electron 双窗口实验**

Picidae 现在可以通过 macOS 辅助功能（AX）向后台窗口的文本框写入完整值，并调用按钮的默认按压动作。目标进程一旦激活，当前会话就会中止。三个框架沿用同一冻结计划与前台 Typist，分别从原生控件、SwiftUI 绑定和 Electron 渲染器核对业务结果。视觉定位和模拟键鼠需要单独验证。

[AppKit 初轮](../results/cu/macos.md) · [SwiftUI 与 Electron 实验](../results/cu/macos-frameworks.md) · [本轮脱敏数据](../results/cu/macos-frameworks.json) · [Rust 接口](../crates/picidae-native/README.md) · [测试计划](../evals/cu/plan.json)

## 快速开始

在仓库根目录执行。需要 Node.js 22.18+、Rust stable（支持 Edition 2024）和已解锁的交互式 macOS 桌面。实验程序使用 `xcrun swiftc -swift-version 6` 编译测试应用，SwiftUI 表单使用 macOS 14 起提供的 Observation API。Rust worker 本身不依赖这些 Swift 测试程序。

```sh
node --version
cargo --version
xcrun swiftc --version
npm ci --ignore-scripts
npm run native:build
node src/cli.ts doctor --json
```

检查 `checks.nativeRust.ok`、`checks.nativeRust.issue` 及 `checks.nativeRust.capabilities`。顶层 `ok` 还取决于浏览器环境，不能用它判断 AX 是否可用。也可单独执行 `crates/picidae-native/target/release/picidae-native capabilities`。

| 字段 | 本阶段期望值 | 如何处理异常 |
|---|---|---|
| `platforms` | `["macos"]` | 确认执行的是本机编译产物。若指定了 `PICIDAE_NATIVE_BIN`，检查它是否覆盖了新构建 |
| `accessibility` | `true` | 在“系统设置 → 隐私与安全性 → 辅助功能”中检查启动进程对应的终端、IDE 或系统列出的程序，再从同一宿主重试 |
| `semantic` | `true` | 核对构建版本和平台 |
| `vision`、`overlay` | `false` | 预期限制。当前 AX 测试无需录屏权限，也不需要模型端点 |

### 第一次运行

关闭正在处理敏感输入的窗口，再运行下列命令。测试程序自行启动并回收两个进程。目标应用同时打开 A 和 B，先让 B 获得编辑焦点，再让独立的 Picidae Typist 到前台。Picidae 只操作 A。

```sh
node evals/cu/macos.mjs --scenario m5 --typing local
```

窗口短暂出现后自行关闭是预期行为。终端输出含 `passed`、`metrics` 和 `out`。成功时 A 的 Title 为 Sample，Preview 恰好触发一次，状态为 Ready Sample。B 没有变化，Typist 收到完整的 48 个字符，窗口和编辑器均未失焦。两个动作都应在输入期间派发，且 AXPress 返回前应有新的编辑通知。

### 选择目标框架

实验参数 `--framework` 可以是 `appkit`（默认）、`swiftui` 或 `electron`。每轮使用独立进程和相同的两个窗口。前台仍为同一 AppKit 编辑器。以下命令在启动前等待键盘空闲，请避免在其他应用中处理敏感文本。

```sh
bash evals/cu/macos/setup-electron.sh
for framework in swiftui electron; do
  for trigger in focus focusB closeA; do
    node evals/cu/macos.mjs --framework "$framework" --scenario m4 --trigger "$trigger"
  done
  node evals/cu/macos.mjs --framework "$framework" --scenario m5 --typing local
  node evals/cu/macos.mjs --framework "$framework" --scenario m5 --typing stress
done
```

- SwiftUI 使用 `NSHostingView` 承载原生 `TextField`、`Button` 和 `Text`，每窗独立绑定。直接写 AXValue 可能只改变显示值。实验明确允许先请求目标字段的应用内部焦点，再复核窗口与控件。目标应用若有未提交的内容或输入法组字，请先结束编辑。文档 B 的编辑焦点可能改变，`siblingEditorChanged` 与文档内容误投分开记录。
- Electron 脚本将固定版本 45.8.1 解压到本地 `runs/electron-macos/`，首次下载按架构核对官方压缩包 SHA-256。已有同版本目录会直接复用。也可指定 `--electron` 或环境变量 `ELECTRON` 指向已有可执行文件。每次使用独立 profile，输入和点击只走 Rust AX。渲染进程通过隔离的 preload 记录事件和可见状态，不使用 CDP。
- `--electron-ax manual`（实验默认）由 worker 在绑定后请求 `AXManualAccessibility`。`default` 不主动启用，`app` 由 Electron 测试应用启动时显式开启。三个设置需要分开对照，系统可能已为应用启用辅助功能。
- `--typing stress` 使用 480 个应用内合成字符，连续发送，不设置常规的 27 ms 间隔。用于检查快速 AXPress 的调用内输入覆盖。两个自动组都要求点击调用内有文本更新。若字符完整但未覆盖该时间窗，严格验收仍不通过，记录该组局限。
- 真人组分别运行 `node evals/cu/macos.mjs --framework swiftui --typing human` 和 `node evals/cu/macos.mjs --framework electron --typing human`。等待窗口出现并点击「开始」，再输入短句。

### 复验矩阵

| 命令，在仓库根目录运行，省略框架时使用 AppKit | 需要的操作与判定 |
|---|---|
| `node evals/cu/macos.mjs --scenario m4 --trigger focus` | 目标 A 激活后再切回 Typist。已完成的填写保留，旧会话的点击被拒绝 |
| `node evals/cu/macos.mjs --scenario m4 --trigger focusB` | 激活同进程的 B，验证进程级中止。B 也不应被写入 |
| `node evals/cu/macos.mjs --scenario m4 --trigger closeA` | 关闭 A 触发 Window disappeared。不能自动改绑到 B |
| `node evals/cu/macos.mjs --scenario m5 --typing local` | 夹具在自身前台编辑器中生成 AppKit 键盘事件。无需人工操作 |
| `node evals/cu/macos.mjs --scenario m5 --typing human` | 切换英文输入法，点「开始」，照打 `picidae 1234 sample 5678`，保留三个空格，不粘贴，不回车 |

M4 由程序触发真实的 AppKit 窗口事件，实验在两步之间干预。测试程序等待空闲 worker 发出中断，再尝试下一步。符合预期的中止会使 M4 脚本通过。普通业务计划若被接管，则返回非零退出码。

M5 真人组等待开始最多 180 秒，每个输入阶段最多 120 秒。输入法仍在组字时，脚本等待正式的编辑通知。真人组验证最终文本和两次派发是否位于首尾编辑通知之间。自动组另要求 AXPress 调用内发生编辑更新，两组不合并统计。

## 在自己的测试应用中使用

选择已打开、未隐藏、未最小化且当前不在前台的测试窗口。先核对计划中的控件名与断言。下例的 `TARGET_PID` 和 `TARGET_TITLE` 需要对应同一个测试窗口，计划要求 Title、Preview 和 Ready Sample。自建应用若使用其他名称，应提供对应的计划。

```sh
node src/cli.ts run --target desktop --platform macos --routing semantic \
  --pid "${TARGET_PID:?set TARGET_PID}" --window "${TARGET_TITLE:?set TARGET_TITLE}" \
  --plan evals/cu/plan.json --out "runs/ax-$(date +%Y%m%d-%H%M%S)"
```

- 默认 `--ax-mode standard` 保持原本的 AX 语义。对目标进程的明确授权可使用 `--ax-mode swiftui` 或 `--ax-mode electron`，分别允许字段内部聚焦或启用目标进程的辅助功能树。这两个模式均要求 `--platform macos`（或宿主默认）与正 PID，且不能和 CDP 混用。它们不请求前台激活，也不会在写入失败后自动切换路径。
- CLI 平台参数优先于 `picidae.config.json` 的 `desktop.platform`，都省略时由宿主选择。Node 的 `darwin` 对应 `macos`。旧项目若显式配置了 `x11`，需改配置或在命令行指定平台。
- 推荐 PID 与标题联合选择。只按 PID 选择有多个窗口的进程可能被拒绝。还可提供 `--process-name` 或 `--title-pattern` 缩小范围。正则只用于初始选择，绑定后必须继续匹配原始标题和 AX 窗口对象。
- 只测 AX 时不要配置 `--cdp-endpoint` 或 `desktop.cdpEndpoint`，它们会选择 CDP 会话。使用 `semantic` 最明确。默认 `tiered` 在本阶段遇到不可操作的 AX 控件也会阻断。强制 `vision` 无法在此版本执行。
- 普通 CLI 输出包括 `report.json`、`triage.json` 与 `report.html`。实验入口另采集前台和双文档证据。普通回放不会生成 M4/M5 评分。

## 执行和中止如何工作

| 入口 | 约束 |
|---|---|
| [平台路由](../src/native.ts) 与 [CLI](../src/cli.ts) | 沿用原有 JSONL worker 与 `AbortSignal`。本阶段使用 `read` 和 `act_semantic`，轨迹为 `tier=1`、`track=ax` |
| [窗口绑定与控件定位](../crates/picidae-native/src/macos/mod.rs) | 验证进程启动时间、PID、窗口对象、标题及可见性。按操作类型和名称精确匹配，在提交前复核所属窗口、控件状态及边界 |
| [AX 封装](../crates/picidae-native/src/macos/ax.rs) | 管理 Core Foundation 引用和 AX 类型。单次消息超时设为 250 ms。文本框需允许写 AXValue，按钮需声明 AXPress |
| [事件守卫](../crates/picidae-native/src/macos/guard.rs) | 独立线程运行 AXObserver，监听进程激活、隐藏和目标窗口最小化、销毁。首个终止信号结束 worker，切回原前台不会恢复旧会话 |
| [回执](../crates/picidae-native/src/worker.rs) 与 [结果分类](../src/triage.ts) | 缺失、歧义、禁用或只读则拒绝。写操作失败或填值回读不一致可能已有副作用，标记 `delivery=uncertain` 并禁止继续写入。业务效果另由 [Oracle](../src/oracle.ts) 检查 |

遍历从目标窗口出发，按 AXTitle、AXDescription、AXIdentifier、关联标题的顺序寻找可用名称。遇到安全输入框会跳过，遇到模态面板、遍历预算耗尽或字段名冲突会报错。当前 `read` 汇总静态文本和有名文本框的值，不能据此推导控件总数、菜单覆盖率或复选状态覆盖率。

**已派发动作无法撤销。** 同进程任一窗口激活都会中断，即使激活源是应用本身。系统通知和最后一次检查之间仍有竞态。出现 `User takeover` 后应先观察应用当前状态，再建立新会话。桌面回放已有派发记录、出现环境阻断或需要复核时，`--heal` 不会自动重跑整份计划。

## 证据和排障

每次实验默认写入新的 `runs/<framework>-*`。仅在启动测试窗口前等待键盘空闲 1.5 秒，超过 30 秒仍繁忙就停止。也可在末尾加 `--out runs/my-trial`，指定尚不存在的目录。原始目录保留在本机，包含编译后的测试程序、控件观察和精细时间信息。

| 现象 | 检查方法 |
|---|---|
| 启动前退出，无报告 | 检查二进制、辅助功能权限和参数。预检在创建结果目录之前运行 |
| 有报告但没有 `actions.jsonl` | 优先看 `report.json` 的 `error`，排查 Swift 编译、窗口启动和 worker 初始化。日志缺失不能判零派发 |
| `Missing or ambiguous target` | 核实 PID、标题、窗口数量。标题重复时使用独立测试窗口，不允许猜测目标 |
| `User takeover` 或 `Window hidden` | 检查目标进程是否激活、切到同应用另一文档或窗口已隐藏。用独立记录区分预期干预与意外抢焦 |
| `Typing did not overlap both native dispatches` | 比较首次、末次编辑通知与两次 dispatch 的时间。最终内容正确仍不足以证明并发输入 |
| `AX action outcome uncertain` | 先核查目标状态和回调次数。不要立即重复点击或填写 |

启用 Electron 辅助功能与 SwiftUI 字段聚焦分别记录 `manual_ax`、`field_focus` 及配对返回记录。Rust 可通过 `PICIDAE_AX_AUDIT` 向一个不存在的新文件写入 `dispatch`、`returned`、`interrupt`。实验入口自动配置。日志不记录输入内容。Typist 的实际文本在评分后从报告中移除，原始报告仍有试验短句、时间及进程信息。汇总脚本只提取已评分的字段，保留失败记录，无法由摘要逆推原始输入。

```sh
node evals/cu/macos/summary.mjs runs/my-trial > runs/my-summary.json
```

## 开发与验收边界

| 实验 | 本轮已覆盖 | 后续验证 |
|---|---|---|
| M1 | 三类测试应用的读取、完整值写入、按压及预览回读 | 菜单、复选状态、只读负例和更多应用 |
| M2 | 双窗口归属检查 | 独立控件清单、覆盖率和错选率 |
| M3 | 无安全操作路径时阻断 | 单窗采集、视觉消歧、过期帧拒绝、可选定向事件 |
| M4 | 两步之间激活 A、激活 B、关闭 A | 慢 AX 调用、在途推理、真人接管及重复压力试验 |
| M5 | 三类应用按各自 AX 路径评分，自动与真人分开 | 扩充样本与输入法，逐框架、逐派发路径验证 |

当前范围不包括三端运行时重构。保留前台输入、目标状态和非目标文档三方证据，单独统计 AX、视觉后 AX、定向输入和拒绝。不能用 AX 结果推断 CGEvent 的后台行为。

### 不打开测试窗口的回归检查

```sh
npm run typecheck
npm run lint
node --test test/native.test.mjs test/improvements.test.ts test/macos-evidence.test.mjs
npm run native:test
xcrun swiftc -swift-version 6 -warnings-as-errors -typecheck evals/cu/macos/Fixture.swift
```

完整仓库检查可另跑 `npm test` 和 `npm run eval`。在 macOS 上，可设置 `CHROME` 为 Chrome 可执行文件的绝对路径，以覆盖依赖浏览器的测试。CI 中的 macOS 构建和单元测试不等同于已授权的交互桌面实验。
