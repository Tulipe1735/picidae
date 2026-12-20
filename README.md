# Picidae

面向 Web 与桌面应用的意图隔离、抗干扰软件验证引擎（CLI：`peck` / `picidae`）。

输入一段自然语言（或 `intent.md`）和一个 Git 仓库。Agent 产出可重放的 Test Case 和独立的 Test Oracle。用例、断言、动作和源码位置写入同一份 `plan.json`。不要求准备规格文件或给 Agent 维护一份 wiki。

[网上商城实测](results/online-mall-web/README.md) · [基准评测集](evals/cases.json) · [生成器](src/agent.ts) · [执行器](src/replay.ts) · [判定器](src/oracle.ts) · [Rust 原生后端](crates/picidae-native/README.md) · [macOS 适配指南](docs/macos-adapter.md)

[Picidae 端到端交叉实验、真实缺陷与 Windows 消融](results/p3/README.md) · [复现步骤](evals/p3/README.md)

## 运行

需要 Node 22.18+、Git 和可用的模型。Web 回放默认使用 [ego(lite) + ego-browser](evals/ego/README.md)，可通过 `--web-backend playwright` 保留 Chrome / Playwright 基线。原商城实验使用 Node 24、Chrome 153 与本机 Ollama 已有的 Qwen3-VL 8B。可用 `CHROME` 指定浏览器绝对路径。以下 Bash 示例假定网上商城 Web 位于相邻目录。

```bash
set -eu
npm ci --ignore-scripts
npm test
mkdir -p runs
run=$(mktemp -d "$PWD/runs/verify-XXXXXX")
web=$(realpath ../online-mall/web)
model=(--provider chatml --model qwen3-vl:8b)
node src/generate.ts --repo "$web" "${model[@]}" --out "$run/design" \
  --intent '我在商家注册页把手机号只填了 123 就点获取验证码，希望页面提示我应该填 11 位的手机号，也别真的去请求后台。'
cat "$run/design/plan.json"
```

检查计划后可对已构建的静态 Web 运行。以下构建命令使用商城的工具链和一个合成渠道值，其他应用可以直接传自己的构建目录。

```bash
(cd "$web" && bun install --frozen-lockfile && VITE_MALL_CHANNEL_KEY=pk_browser_demo bun run vite build --outDir "$run/site")
node src/replay.ts --plan "$run/design/plan.json" --dist "$run/site" --out "$run/first" "${model[@]}"
```

每轮使用新目录。修正后重建，再执行相同命令，将输出换为新目录，并加 `--recheck "$run/first/report.json"`。复验比对后端、计划哈希、站点、模拟规则、模型名、视口与记录 ID。ego 还会核对运行时版本。只有先前失败、本次通过的条目进入 `recovered`。不匹配的计划不能用来宣称故障已修复。

## Agent 如何工作

1. 从用户原话摘出触发条件和预期。判定阶段只收到结果片段，模型先确定如何验收，再接触源码实现。支持混合意图（引号字面/控件断言与自然语言语义断言并存）。要求不清楚、模型输出无效或缺少源码依据时，生成失败并留下 `events.jsonl`。
2. 确定性检索器直接索引 Git 跟踪的应用源码及工作区内容（排除 Markdown、文档、wiki、测试、依赖和符号链接），自动提取匹配页面的 UI 控件（含 2 字中文标签、多行 `<label>`/`<Link>`/`<button>`）及路由绑定（支持相对路径与 `@/` 别名），记录 Git 提交与源码摘要。常规场景 0 次额外探索调用即可完成源码锚定。
3. Agent 选择初始路径和点击、输入、按键动作。绑定阶段不能重写前面的断言；路径与控件必须能在锚定源码中找到。仅当初始绑定返回 `blocked` 时，才按需触发至多 1 次 `read`/`search` 回退。
4. 执行层通过独立的 [executor 会话接口](src/executor.ts)操作页面，记录截图、请求路径及每项判断。默认按用例和视口创建独立的 ego TaskSpace，通过 Page 和 CDP 执行动作与记录证据。模型不生成任意可执行脚本。

[Web 后端迁移补实验](results/ego/README.md)复用原有 D 组计划和 Playwright 归档。ego 首轮 18/18 条判定、点击和见证值一致，检出同样的 6/9 个缺陷。无头双 Space 试次收到 630/630 个字符。该数据限于浏览器页面层。请使用专用测试配置，Space 可能共享登录状态。未安装 ego-browser 时请显式选择基线。

## 从意图隔离到同屏抗干扰执行

[投稿实验审计与补实验设计](results/issta-evidence.md) · [桌面联合指标](results/cu-benchmark/metrics.md)

[P0 真实缺陷留出集与同屏交叉实验](results/p0/README.md)在 9 个新仓库中复用同一批冻结计划。隔离与可见预期组均检出 6/9。打字负载下，两组从全局点击切换到定向点击后，无干扰检出均从 0/9 提高至 5/9。除零提示框仍可能引发失焦。[复现与复核](evals/p0/README.md)

桌面实验用预设控件清单生成并冻结计划，检验同一计划在不同执行策略下能否同时检出缺陷并保护前台输入。完整仓库检索到桌面执行的端到端效果仍待验证。

[CU 多应用变异实验](results/cu-benchmark/README.md)覆盖 GTK 3、Electron 版 TodoMVC 和自绘 2048（[复现方法](evals/cu-benchmark/README.md)）。[RQ3 Rust vs. Legacy Python N=15 性能分布压测](results/cu-perf/README.md)覆盖 75 对交替试次与 15 次全局点击正对照（[复现说明](evals/cu-perf/methods.md)）。

原生桌面通过 [TypeScript 调度器](src/native.ts)调用 [Rust 执行器](crates/picidae-native/README.md)。使用 `npm run native:build` 构建，`npm run native:test` 运行原生测试。宿主默认选择对应的平台，也支持显式指定 `--platform`。

| 平台 | Tier 1 语义操作 | Tier 2 视觉定位与事件派发 |
|---|---|---|
| Linux X11 | AT-SPI2 | XComposite 单窗截图，匹配控件或按窗口定向派发 X11 事件 |
| Windows | UI Automation | PrintWindow 单窗截图，匹配控件或向目标 HWND 发送消息 |
| [macOS](docs/macos-adapter.md) | AXUIElement，已在 AppKit、SwiftUI 和 Electron 双窗口应用验证填写与点击 | SCStream 单窗流，Terra 定位后复核同窗 AX 对象，无法安全执行时阻断 |

Tier 1 命中时无需截图和模型调用。Linux X11、Windows 和 macOS 在需要视觉消歧时可使用 [Terra](src/grounding.ts)，并在提交前校验窗口和目标是否仍然有效。

- [X11 后端](crates/picidae-native/src/x11/mod.rs)通过 X11 事件守卫监听 `FocusIn`/`DestroyNotify` 实现用户接管即时抢占（`AbortSignal`），仅在 Tier 2 推理在途期间按需开启 `ChangeGate` 缩略图差分与 `FrameRing` 监测，拒绝过期动作并过滤边角微小闪烁噪声。
- 轨道 A 优先派发到匹配的 AT-SPI 控件。缺少控件树或没有语义控件覆盖目标时，[轨道 B](crates/picidae-native/src/x11/pixel.rs) 用 XSendEvent 向最深可见子窗口发送点击或可打印 ASCII 输入，比较派发前后的指针位置，再检查整窗与目标局部的变化和稳定性。只有派发前发现过期才允许重定位一次。派发后无视觉反应或未稳定记为 `uncertain`，不重试。

在 Xvfb + Openbox 中用[同一计划](evals/cu/plan.json)填写 Title 并点击 Preview，结果由独立 Oracle 验证。

| 场景 | 执行路径 | Terra 调用 | 过期重试 | 前台输入 | 结果 |
| --- | --- | ---: | ---: | --- | --- |
| GTK 分层直达 | Tier 1 → A | 0 | 0 | 48/48 | PASS |
| GTK 闪烁噪声 | Tier 2 → A | 2 | 0 | 48/48 | PASS |
| 自绘窗口 | Tier 1 → 2 → B | 2 | 0 | 48/48 | PASS |
| 自绘窗口缩放后恢复 | Tier 1 → 2 → B | 3 | 1 | 48/48 | PASS |
| 自绘窗口被用户接管 | Tier 1 → 2 | 1 中止 | 0 | 未开始 | 预期阻断，零派发 |

自绘窗口两次成功运行的四个动作均有稳定视觉反馈，派发前后指针坐标相同。轨道 B 依赖目标应用接受核心 X11 合成事件。本机 GTK 3 DrawingArea 默认忽略合成按下事件，在目标进程设置 `GDK_CORE_DEVICE_EVENTS=1` 后收到。[实验入口](evals/cu/native.sh)和[实测报告、兼容性探针与复现命令](results/cu/native.md)提供逐步记录。

### macOS 双窗口实验

[macOS 后端](crates/picidae-native/src/macos/mod.rs)通过 AX 向后台文档 A 填写 Title、按下 Preview，并检查同进程文档 B 和前台编辑器是否受到干扰。目标进程激活或目标窗口关闭时，执行器中止当前会话。用 `--framework appkit|swiftui|electron` 选择测试应用。SwiftUI 实验允许应用内聚焦，可能改变文档 B 的编辑焦点。Electron 通过原生 AX 操作，渲染进程独立回报事件。

完成依赖安装和原生构建后运行以下命令。两条实验命令会短暂激活自有测试窗口，结束后自动关闭。检查 `doctor` 输出中的 `checks.nativeRust.ok` 和 `capabilities.accessibility`。

```sh
node src/cli.ts doctor --json
node evals/cu/macos.mjs --scenario m4 --trigger focus
node evals/cu/macos.mjs --scenario m5 --typing local
```

macOS 14.2 及以上可在录屏权限已就绪的环境中运行视觉实验。首次视觉定位按需启动单窗 `SCStream`，同一会话复用，纯 AX 不启流。建议从独立 Terminal 使用[小批次入口](evals/cu/macos/stream-trials.mjs)，遇到系统通知或采集权限异常就停止后续试次。真实模型组只向已配置的回环网关请求定位。实验默认不发送全局事件，不访问剪贴板。独立 AppKit 探针曾把 PID 定向按键送到同一进程的文档 B，生产路径保持禁用。

```sh
node evals/cu/macos.mjs --framework appkit --scenario m2
node evals/cu/macos.mjs --scenario m3 --routing vision --locator mock --fault restore
node evals/cu/macos.mjs --scenario m4 --phase mid --trigger focusB --fault late
node evals/cu/macos/analyze.mjs
node evals/cu/macos/failure-audit.mjs
node evals/cu/macos/focus-review.mjs --check
node evals/cu/macos/stream-report.mjs --check
node evals/cu/macos-release-report.mjs --check
```

[单窗流与录屏预警实测](results/cu/macos-stream.md) · [P0 冻结构建与交付核验](results/cu/macos-release.md) · [失焦排查与真实模型复测](results/cu/macos-focus.md) · [23 条失败逐条审计](results/cu/macos-failure-audit.md) · [本轮 M1–M5 报告](results/cu/macos-p0.md) · [逐项统计](results/cu/macos-p0/metrics.md) · [模拟与真实 Terra 复现](evals/cu/macos/methods.md)

[适配指南与真人输入步骤](docs/macos-adapter.md) · [AppKit 首轮报告](results/cu/macos.md) · [SwiftUI 和 Electron 的 M4/M5 实测](results/cu/macos-frameworks.md)

### Windows 11 与独立虚拟光标

同一接口 `openNativeWindow({ pid, title, locate, platform: 'win32', overlay: true })` 可从 WSL2 或 Windows 启动。未显式指定平台时按宿主选择 `x11`、`win32` 或 `macos`，默认关闭 Overlay。Linux X11 与 Windows 共用 Rust 实现的 [ChangeGate 与 FrameRing](crates/picidae-native/src/change_gate.rs)。[Windows 后端](crates/picidae-native/src/win32/mod.rs) 先走 [UI Automation](crates/picidae-native/src/win32/uia.rs)，需要视觉定位时只用 PrintWindow 采集绑定的窗口。提交时优先匹配 UIA 控件，没有匹配控件且通过守卫才向窗口内的子 HWND [定向投递消息](crates/picidae-native/src/win32/pixel.rs)。前台切换到目标、隐藏或销毁目标均可中止推理。

[独立透明光标](crates/picidae-native/src/win32/overlay.rs) 位于独立透明、置顶、可穿透且不激活的分层窗口中。动画展示定位、移动、填写、点击、重定位与接管中止。动作回执触发滑动和反馈，执行器无需等待动画。可在 WSL2 仓库根目录运行以下演示，在 `CU Typist` 的输入框里打字或移动真实鼠标。第一条无需模型，第二条需要可用的本地 Responses 端点。

```bash
node evals/cu/win32.mjs --scenario win-tiered --overlay --demo
node evals/cu/win32.mjs --scenario win-canvas-tiered --model codex/gpt-6.1-terra --overlay --demo
```

| Windows 11 实测 | Terra 请求 | 观测帧 | 结果 |
| --- | ---: | ---: | --- |
| [WinForms + 光标](results/cu/win32-tiered-overlay.json) | 0 | 0 | UIA 两步，Oracle PASS |
| [Tk Canvas + 光标](results/cu/win32-canvas-tiered-overlay.json) | 2 | 89 | 两步视觉确认，最大噪声 MAD 为 0，Oracle PASS |
| [变化后恢复 + 光标](results/cu/win32-canvas-restore-overlay.json) | 3 | 89 | 拒绝旧帧并重试一次，Oracle PASS |
| [模拟接管事件 + 光标](results/cu/win32-canvas-takeover-overlay.json) | 1 中止 | 无提交 | 16 ms 中止，零派发 |
| [真实隐藏窗口](results/cu/win32-canvas-hide.json) | 1 中止 | 无提交 | 18 ms 中止，零派发 |

正常完成的自动化场景中，前台未切换，指针采样无变化，Typist 保留全部 48 个定向字符。本机 WSL 启动的 Typist 有线程内输入焦点，系统前台仍是原应用。接管测试用 `NotifyWinEvent` 触发真实事件钩子，未强制切走用户前台。自绘夹具显式处理窗口消息，普通 Tk Entry 和其他应用未必支持。依赖、探针结论及原始数据见[跨平台报告](results/cu/native.md)。

## 产品化统一入口（`peck` / `picidae` CLI）

将 Web 回放、桌面原生执行（Linux X11 / Windows 11 + 可选分层光标 / macOS AX）、Electron/Chromium 后台 CDP 连接、环境托管、类 i18n 意图共同演化、排障视图与安全自愈收口至统一命令行 [src/cli.ts](src/cli.ts)（`npm link` 后可直接使用 `peck` 或 `picidae`）：

```bash
peck init --repo /path/to/repo                                        # 初始化 picidae.config.json 与 verification/intent.md
peck doctor [--json]                                                  # 自检 Node / Git / ego-browser / Chrome / Rust 原生二进制状态
peck grill --repo /path/to/repo [--spec spec.md]                      # 防污染 Grilling 提问清单（零实现答案泄露）
peck sync --repo /path/to/repo [--base main] [--generate] [--heal]    # 三方对账：MISSING_PLAN / INTENT_EVOLVED / PLAN_STALE / AFFECTED / ORPHAN_PLAN
peck heal --plan verification/plans/foo.json --repo /path/to/repo --write  # 断言加密锁死的 0-LLM 自动自愈
peck run --plan verification/plans/foo.json --out runs/out --heal     # 统一执行（支持 Web / Desktop / --cdp-endpoint），自动输出 report.html 与 triage.json
peck report --in runs/out                                             # 单独生成自包含离线 HTML 排障报告（含 Coding Agent 修复载荷）
```

- **类 i18n 意图演化**（[src/intents.ts](src/intents.ts)）：`verification/intent.md` 为每条需求维护稳定 Key（`## [domain.feature]`）与规范化 `intentHash`，与 `plan.json` 及 `git diff` 联合对账，严格区分需求变更（`INTENT_EVOLVED`）与界面漂移（`PLAN_STALE`）。
- **多维排障与安全自愈**（[src/triage.ts](src/triage.ts)、[src/heal.ts](src/heal.ts)、[src/report_html.ts](src/report_html.ts)）：统一归因 `PASS` / `APP_BUG` / `PLAN_STALE` / `INTENT_EVOLVED` / `ENV_BLOCKED` / `NEEDS_REVIEW`；自愈前后校验 `checksChecksum`，保证绝不弱化或篡改冻结断言。
- **环境托管、扩展原语与隐私防线**（[src/env.ts](src/env.ts)、[src/cdp.ts](src/cdp.ts)、[src/grounding.ts](src/grounding.ts)）：`replay.ts` 支持 `--start-cmd` / `--ready-url` / `--storage-state` / `--before-hook` / `--after-hook` / `--upload-root` 以及 `select` / `scroll` / `wait` / `upload` 原语；Windows 轨道 B 支持完整 BMP 中文/Unicode 输入与动态窗口正则/进程名匹配；视觉定位默认强制 `privacy: 'local-only'`（硬拦截非回环外传），原生兼容本地 Ollama/vLLM `/v1/chat/completions` 与 `/v1/responses`。

## 基准评测（Eval Set）

```bash
npm run eval                                                      # 离线检索、绑定与契约/调用预算基准（0 token）
node evals/runner.mjs --model qwen3-vl:8b --provider chatml       # 对内置商城夹具跑真实模型评测
node evals/runner.mjs --suite evals/online-mall-web.json \
  --repo ../online-mall/web --model qwen3-vl:8b --provider chatml # 对网上商城仓库跑真实模型评测
```

确定性断言支持文字出现或消失、路径、控件值、勾选状态、请求及禁止请求。语义断言把预期和新增的可见文本交给独立的模型调用，判定通过须给出实际出现的整行引文。没有判定模型或证据有歧义时进入 REVIEW。FAIL、BLOCKED 和 REVIEW 均返回非零退出码。语义判断仍可能出错，原始证据应与结论一起审阅。

## 模型与边界

- 默认 `--provider ollama` 使用本地聊天接口。`--provider chatml` 用于支持 ChatML 的本地模型。本机模型采用该方式控制推理开销。两者默认走 `127.0.0.1:11434`。
- `--provider openai --model 模型名` 使用 OpenAI 兼容的 Chat Completions 接口，默认地址取自 [Magpie 网关](https://github.com/yetone/magpie#supported-agents) 的 `http://127.0.0.1:3425/v1`。可传 `--endpoint`，密钥通过 `AGENT_API_KEY` 提供。选用外部模型前确认可以向其发送意图、源码片段及可见页面文字。本轮实验只用本地推理。
- 参考 [Magpie 的语义变更评审方式](https://github.com/yetone/magpie/blob/main/docs/subsystems/README.md)，把触发条件、可观察的效果、源码及运行证据关联起来。既有业务规格、历史测试快照和预制用例不参与生成。
- 目前适用于有可读源码和静态前端的浏览器任务。实际覆盖受模型、源码检索范围和动作词表限制。带引号的预期支持字面和控件断言，无引号的自然语言提示按新增文字做语义检查。未覆盖任意复杂旅程、真实后端状态和视觉布局。
- 本地静态构建模式（`--dist`）支持 `--mocks <file.json>` 声明式 API 契约夹具（支持 `storage.session/local` 合成登录态、`once: true` 状态序列、路径通配与 `match.bodyIncludes`，未命中请求仍 fail-closed 返回合成 401，且将 `mocksHash` 纳入 `--recheck` 一致性校验，禁止用于线上 `--origin` 或 `--local` 模式）。
- 本地全栈模式（`--local http://127.0.0.1:<port>`）支持直接对接本机运行中的全栈服务（如 Next.js App Router / Pages Router、Server Actions、Route Handlers 与本地测试数据库）：自动放行同源请求与原生 Cookie/重定向，过滤 Next.js 后台 `_rsc`/`next-router-prefetch` 预取避免误伤 `noRequest`，同时审计全部变更/API 请求并继续阻断一切外网访问；`source.mjs` 与 `impact.mjs` 已原生支持文件系统路由（`app/**/page.tsx`、`pages/**/*.tsx`）及 Server Page → Client Component 路由继承。
- 提供 [变更影响分析器](src/impact.ts)（`node src/impact.ts --repo DIR --plans DIR [--base REF] [--strict]`），基于 `plan.json` 的 `citations` 执行双向对账：反查 PR 改动命中的回归计划、检测失效源码引用、报告无计划覆盖的页面模块。
- 线上模式只取允许的 HTTPS 页面和静态资源。Node 重新构造 GET，丢弃页面请求的查询串、凭证和请求体。业务请求由浏览器拦截器返回合成 401，WebSocket 和 Service Worker 被禁止。操作完成后观察至少 500 ms 并等待网络空闲。无法排除更晚的副作用。仅使用合成输入，截图和测试计划可能含明文。
