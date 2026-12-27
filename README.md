# Picidae

## 复现实验，先运行再分析

从[两阶段实验手册](reproduce/STUDY.md)开始。手册覆盖[实验计划](docs/experiment-plan.md)的 OSWorld、SWE-Bench Pro、历史轨迹、RSI、并发和跨平台实验。代跑者只需完成采集和核对。分析者可以稍后在另一台机器上审计轨迹，无需再次运行 Solver，也无需事先准备 Ground Truth。

### 实验机

先按[机器准备](reproduce/README.md#1-准备机器)安装 Ubuntu x86_64、KVM、QEMU、Node、Rust、uv 和 ego。申请 Hugging Face 权限，按手册部署模拟网站及专用 GitLab，配置官方评分服务、模型网关和各 CLI。

```bash
git clone https://github.com/Tulipe1735/picidae.git
cd picidae
make setup
uvx --from huggingface_hub hf auth login
make download-full
make doctor
make test
make smoke
cp -n .env.example .env
# 在本机填写 .env，完成网站、GitLab 和模型配置
export STUDY_OUT=runs/study
make plan
make study-check PROFILES=all
make collect PROFILES=all       # 会产生模型费用，先按手册试跑 001
make inventory PROFILES=all
make pack-traces PROFILES=all   # 私下交接每组的轨迹包
```

默认不传 PROFILES 时只跑 main。完整 OSWorld 矩阵为 74 题 × 8 组 × 3 臂。支持分组和原命令续跑。采集时保留实验臂必要的在线反馈，在官方评分前保存证据和快照。默认保留快照可能需要数 TB。只需动作和截图时可指定 RETAIN=0，此后无法补做主动验证。

### 实验结束后

```bash
make extract-traces PROFILES=main   # 本地整理，不调用模型
make analyze-traces PROFILES=main   # 只分析轨迹，不启动 VM
# 完整分析可直接用下一条，已包含轨迹审计，避免重复付费
make analyze PROFILES=all           # 原机器上恢复快照副本，执行终态消融
make study-rsi                      # 标签缺失时只列待标注候选
make study-report                   # status.json 和 study.zip
```

[换机分析、数据交接和其余实验步骤](reproduce/STUDY.md)说明了运行条件与产物。原始轨迹、模型输出、虚拟机、凭据和论文留在本地。旧版 `make rq1` 仍用于七题一体式预实验。

面向 Web 与桌面应用的意图隔离、抗干扰软件验证引擎（CLI：`peck` / `picidae`）。

输入一段自然语言（或 `intent.md`）和一个 Git 仓库。Agent 产出可重放的 Test Case 和独立的 Test Oracle。每条意图对应一个目录。`oracle.spec` 保存从意图推导的验收标准，`bindings.json` 保存路由、控件定位器、动作参数与源码位置。不要求准备规格文件或给 Agent 维护一份 wiki。

[网上商城实测](results/online-mall-web/README.md) · [基准评测集](evals/cases.json) · [生成器](src/agent.ts) · [执行器](src/replay.ts) · [判定器](src/oracle.ts) · [Rust 原生后端](crates/picidae-native/README.md)

## 通过 MCP 调用

使用 Node.js 22.18+，在 Picidae 目录运行 `npm ci`。本地 stdio 服务的启动命令为 `node src/mcp.ts --root .`。支持项目级 MCP 配置的客户端可从仓库根目录加载 [.mcp.json](.mcp.json)。其他客户端可使用以下配置，将两个路径分别指向服务入口和待测项目。

```json
{
  "mcpServers": {
    "picidae": {
      "command": "node",
      "args": ["C:/projects/picidae/src/mcp.ts", "--root", "C:/projects/picidae"]
    }
  }
}
```

### 单补丁修复循环

![Picidae 运行时架构](docs/architecture.png)

1. 修改代码前调用 `picidae_initialize`，例如 `{"plan":"verification/plans/edit","dist":"dist","width":1440,"maxRounds":3}`。也可以用 `issue` 文本和可选的 `screenshots`（项目内 PNG 路径数组）替代已保存的 `plan`。自动探索和模型判定需启动时指定 `--verifier-model`，可配 `--verifier-provider`、`--verifier-endpoint`。模型将接收相关页面和图像证据。
2. 只有故障版本实际触发应用断言失败（Discriminative Gate），服务才封存 `oracleHash` 并返回会话 ID。编程智能体修改代码并重新构建，调用 `picidae_verify`，例如 `{"session":"<会话 ID>","dist":"dist"}`。两个入口都可以用 `local` 指向本地服务。
3. 根据 `action` 行动。收到 `repair` 时按失败步骤、预期值、实际值和截图修复，再用相同 ID 验证。收到 `review` 时先检查环境或定位问题。收到 `stop` 表示预算已耗尽，收到 `submit` 表示通过内部检查，交由外部评测器独立评分。服务不负责修改源码和提交补丁。

每条会话锁定初始检查与交互步骤，只在当前 MCP 进程有效，默认最多三轮，每次验证调用消耗一轮。报告和每轮记录位于 `runs/mcp/job-*/verification/`。计划一致性检查无法替代独立文件权限，正式实验需由外层运行器隔离写权限和官方评分器。启动参数 `--verdict-only` 缩减会话的 MCP 返回值，用于对照结构化反馈，磁盘报告仍保留。

### 单次回放和辅助工具

以 [开关页面](demos/tla-toggle/index.html) 为例，按顺序调用下列工具。后续参数中的 `<plan>` 和 `<report>` 使用上一步结构化响应中的同名路径。已有计划可跳过第二步。

| 工具 | 示例参数 | 用途 |
| --- | --- | --- |
| `picidae_doctor` | `{}` | 检查运行环境 |
| `picidae_tla` | `{"spec":"demos/tla-toggle/oracle.tla.ts","controls":"demos/tla-toggle/controls.json"}` | 检查模型并生成计划 |
| `picidae_validate` | `{"plan":"<plan>"}` | 校验计划并统计用例和语义检查 |
| `picidae_run` | `{"plan":"<plan>","dist":"demos/tla-toggle","widths":[1440,390]}` | 回放 Web 用例，返回判定、计数和报告路径 |
| `picidae_report` | `{"report":"<report>"}` | 从 report.json 重新归因，列出前 20 个未通过项 |

Web 回放默认使用 ego-browser。Picidae 负责创建与关闭 Task Space，调用方无需另行操作浏览器或加载浏览器技能。返回值中的 `backend`、`origin` 和 `spaces` 分别记录实际后端、页面来源和空间编号。需要对照基线时显式传入 `"backend":"playwright"`。

已运行的本地服务可以用 `"local":"http://127.0.0.1:3000"` 替换 `dist`。验证云端前端时，在服务启动参数中增加 `--allow-origin https://mall.zlslsz.xyz`，调用时将 `dist` 换成 `"origin":"https://mall.zlslsz.xyz","entries":["/merchant/login","/merchant/register"]`。Picidae 从指定站点获取页面和静态资源，记录资源哈希，拦截业务 API 请求。此模式不能证明后端交易成功。

### 桌面会话

启动参数加入 `--allow-desktop` 后才会注册 `picidae_run_desktop`。同一 MCP 进程按排序后的资源键锁定计划涉及的全部窗口，重叠的键串行执行，互不重叠的任务可以并发。该锁不跨进程，同一窗口应统一使用相同的选择方式，Picidae 为每条用例创建会话，按调用时指定的 `window`、用例窗口、计划窗口的优先级选择目标。也可按 `pid` 或 `processName` 选择原生进程。桌面操作会改变应用状态，独立会话不会重置窗口内容或隔离系统剪贴板。

| 方案 | 调用参数 | Picidae 管理的资源 |
| --- | --- | --- |
| Windows UIA、Linux X11、macOS AX | `{"plan":"verification/plans/edit","window":"Editor","routing":"semantic"}` | 原生工作进程，Windows 可选 `overlay` |
| 视觉定位或语义优先 | `routing` 选 `vision` 或 `tiered` | 启动服务时传入 `--cu-model` 和可选的本机 `--cu-endpoint`。未配置模型时，默认的 `tiered` 只使用语义定位 |
| macOS 增强 AX | `axMode` 选 `swiftui` 或 `electron`，显式提供正整数 `pid` | 指定进程的 AX 会话 |
| Electron 或 Chromium CDP | `{"plan":"verification/plans/edit","window":"Editor","cdpEndpoint":"http://127.0.0.1:9222"}` | 本机调试连接与原生接管保护，可使用 `cdpUrl` 缩小匹配范围 |

目标应用应已运行，CDP 端点应已开启。Picidae 负责建立、检查和释放连接，保留原有应用、窗口和标签页。被接管或 AX 写入结果不确定时停止后续动作。MCP 返回的 `sessions` 包含会话 ID、后端、路由与关闭状态。正常返回、异常和协作取消均经过清理流程，强制终止进程无法保证清理完成。

服务只接受项目根目录内的文件路径，每次生成和回放写入独立的 `runs/mcp/job-*` 目录。只对可信项目和测试实例使用，操作可能改变应用数据。MCP 回放禁用上传，不加载项目启动脚本、登录状态或模型裁判。需要人工判断的语义检查可能返回 `NEEDS_REVIEW`。应用缺陷会正常返回 `overall: APP_BUG`，工具调用错误才设置 `isError`。CLI 子进程超时为 300 秒，长任务也需给客户端留足时间。

在 Codex 中注册时，使用 `codex mcp add picidae -- node C:/projects/picidae/src/mcp.ts --root C:/projects/picidae`，按实际路径调整。用 `codex mcp get picidae` 查看配置。

给 `picidae_run` 传入 `"recordVideo":true`（CLI 使用 `--record-video`），返回的 `videos` 按用例顺序列出测试页面录像。使用 `"backend":"ego"` 时，系统 PATH 需包含 ego-browser 和支持 libx264 的 FFmpeg。每个用例创建独立 Task Space，采集页面实时画面并保存为 MP4。报告中 `monitor.space` 标识空间，`monitor.recording.started` 为录像首帧的 Unix 毫秒时间。静态构建使用独立来源，Task Space 仍共享浏览器配置。Playwright 后端使用 WebM，录制前运行 `node node_modules/playwright-core/cli.js install ffmpeg`。录制会增加动作间隔，可能影响时序敏感的用例。请妥善保管含敏感页面内容的录像。

通过 `node --test test/mcp.test.mjs` 测试协议与模型生成。设置环境变量 `PICIDAE_MCP_BROWSER_TEST=1` 还会验证正常页面和故障副本的判定。再设置 `PICIDAE_MCP_VIDEO_TEST=1` 可同时验证录像和回读。

## 可选的 TLA-ts 白盒 Oracle

对于有限状态交互，用 [oracle.tla.ts](demos/tla/oracle.tla.ts) 写初值、动作和不变量，用 [controls.json](demos/tla/controls.json) 绑定动作与 UI 观测。以下示例使用新输出目录。

```sh
node src/cli.ts tla --controls demos/tla/controls.json --spec demos/tla/oracle.tla.ts --out counter-plan
node src/cli.ts run --plan counter-plan --dist demos/tla --web-backend playwright --out counter-report
```

也可将第一条命令的 `--spec demos/tla/oracle.tla.ts` 换成 `--model MODEL`。模型仅接收意图、动作名和观测变量名，起草 TS 规格。回放前请核对输出目录中的 `oracle.tla.ts` 与需求是否一致。修改规格后重新生成计划，`run` 读取冻结的 `oracle.spec` 和 `bindings.json`。

- 使用标量状态和无参数动作，避免时钟、随机数与外部输入。每个动作在每个状态都要有确定结果，包括触及边界时显式赋回原值。检查器穷举可达状态，对每条转移生成一条从初始状态出发的 trace，含自环。最多 4096 条、每条最多 128 个动作，超限或不变量失败时不输出计划。
- 每条用例需从相同初态开始。末态按 `observe` 中的 `exact`、`value`、`checked` 或 `path` 精确比对，模板中的 `{value}` 来自模型状态。只验证已绑定的可观测量。示例覆盖 0 时再减、2 时再加等 6 条转移。模型检查通过只说明规格内部成立，应用是否符合规格由实际回放判断。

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
cat "$run/design/oracle.spec" "$run/design/bindings.json"
```

检查计划后可对已构建的静态 Web 运行。以下构建命令使用商城的工具链和一个合成渠道值，其他应用可以直接传自己的构建目录。

```bash
(cd "$web" && bun install --frozen-lockfile && VITE_MALL_CHANNEL_KEY=pk_browser_demo bun run vite build --outDir "$run/site")
node src/replay.ts --plan "$run/design" --dist "$run/site" --out "$run/first" "${model[@]}"
```

每轮使用新目录。修正后重建，再执行相同命令，将输出换为新目录，并加 `--recheck "$run/first/report.json"`。复验比对后端、基线目录中的 oracle 和动作绑定、站点、模拟规则、模型名、视口与记录 ID。ego 还会核对运行时版本。只有先前失败、本次通过的条目进入 `recovered`。不匹配的计划不能用来宣称故障已修复。

## Agent 如何工作

1. 从用户原话摘出触发条件和预期。判定阶段只收到结果片段，模型先确定如何验收，再接触源码实现。支持混合意图（引号字面/控件断言与自然语言语义断言并存）。要求不清楚、模型输出无效或缺少源码依据时，生成失败并留下 `events.jsonl`。
2. 确定性检索器直接索引 Git 跟踪的应用源码及工作区内容（排除 Markdown、文档、wiki、测试、依赖和符号链接），自动提取匹配页面的 UI 控件（含 2 字中文标签、多行 `<label>`/`<Link>`/`<button>`）及路由绑定（支持相对路径与 `@/` 别名），记录 Git 提交与源码摘要。常规场景 0 次额外探索调用即可完成源码锚定。
3. Agent 选择初始路径和点击、输入、按键动作。绑定阶段不能重写前面的断言；路径与控件必须能在锚定源码中找到。仅当初始绑定返回 `blocked` 时，才按需触发至多 1 次 `read`/`search` 回退。
4. 执行层通过独立的 [executor 会话接口](src/executor.ts)操作页面，记录截图、请求路径及每项判断。默认按用例和视口创建独立的 ego TaskSpace，通过 Page 和 CDP 执行动作与记录证据。模型不生成任意可执行脚本。

[Web 后端迁移补实验](results/ego/README.md)复用原有 D 组计划和 Playwright 归档。ego 首轮 18/18 条判定、点击和见证值一致，检出同样的 6/9 个缺陷。无头双 Space 试次收到 630/630 个字符。该数据限于浏览器页面层。请使用专用测试配置，Space 可能共享登录状态。未安装 ego-browser 时请显式选择基线。

## 从意图隔离到同屏抗干扰执行

[投稿实验审计与补实验设计](results/issta-evidence.md) · [Playwright 对照、独立缺陷集与跨版本回放协议](evals/e2-e3-e5.md) · [桌面联合指标](results/cu-benchmark/metrics.md)

[P0 真实缺陷留出集与同屏交叉实验](results/p0/README.md)在 9 个新仓库中复用同一批计划。隔离与可见预期组均检出 6/9。打字负载下，两组从全局点击切换到定向点击后，无干扰检出均从 0/9 提高至 5/9。除零提示框仍可能引发失焦。[复现与复核](evals/p0/README.md)

桌面实验用预设控件清单生成计划，检验同一计划在不同执行策略下能否同时检出缺陷并保护前台输入。完整仓库检索到桌面执行的端到端效果仍待验证。

[CU 多应用变异实验](results/cu-benchmark/README.md)覆盖 GTK 3、Electron 版 TodoMVC 和自绘 2048（[复现方法](evals/cu-benchmark/README.md)）。[RQ3 Rust vs. Legacy Python N=15 性能分布压测](results/cu-perf/README.md)覆盖 75 对交替试次与 15 次全局点击正对照（[复现说明](evals/cu-perf/methods.md)）。

原生执行器采用“分层路由 + 按需持续感知 + 事件驱动抢占 + 窗口定向派发”架构，与创新点 1 的浏览器回放保持解耦：

- [分层调度器](src/native.ts)优先走 Tier 1（AT-SPI 或 UIA 语义直达，0 采帧、0 VLM 调用）；无法唯一定位或强制视觉模式时降级到 Tier 2，调用 [Terra 视觉定位](src/grounding.ts) 并在提交前校验窗口与目标有效性。
- 原生执行后端已收敛至单一 Rust crate [crates/picidae-native](crates/picidae-native/README.md)（支持 `npm run native:build` / `npm run native:test`，自动发现并优先调用 `picidae-native[.exe]`，保留 `backend: 'python'` 以便论文性能对照）：Linux 侧纯 Rust `x11rb` + `zbus`（AT-SPI2），Windows 侧 `windows` crate（UIA + `PrintWindow` + `SetWinEventHook` + BMP `WM_CHAR` + 透明穿透分层光标 Overlay）。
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

### Windows 11 与独立虚拟光标

同一接口 `openNativeWindow({ pid, title, locate, platform: 'win32', overlay: true })` 可从 WSL2 或 Windows 启动。默认仍为 `platform: 'x11'`、`overlay: false`。两端共用 Rust 实现的 [ChangeGate 与 FrameRing](crates/picidae-native/src/change_gate.rs)。[Windows 后端](crates/picidae-native/src/win32/mod.rs) 先走 [UI Automation](crates/picidae-native/src/win32/uia.rs)，需要视觉定位时只用 PrintWindow 采集绑定的窗口。提交时优先匹配 UIA 控件，没有匹配控件且通过守卫才向窗口内的子 HWND [定向投递消息](crates/picidae-native/src/win32/pixel.rs)。前台切换到目标、隐藏或销毁目标均可中止推理。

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

将 Web 回放、桌面原生执行（Linux X11 / Windows 11 + 可选分层光标）、Electron/Chromium 后台 CDP 连接、环境托管、类 i18n 意图共同演化、排障视图与安全自愈收口至统一命令行 [src/cli.ts](src/cli.ts)（`npm link` 后可直接使用 `peck` 或 `picidae`）：

```bash
peck init --repo /path/to/repo                                        # 初始化 picidae.config.json 与 verification/intent.md
peck doctor [--json]                                                  # 自检 Node / Git / ego-browser / Chrome / Rust 原生二进制状态
peck grill --repo /path/to/repo [--spec spec.md]                      # 防污染 Grilling 提问清单（零实现答案泄露）
peck sync --repo /path/to/repo [--base main] [--generate] [--heal]    # 三方对账：MISSING_PLAN / INTENT_EVOLVED / PLAN_STALE / AFFECTED / ORPHAN_PLAN
peck heal --plan verification/plans/foo --repo /path/to/repo --write  # 只写 bindings.json
peck run --plan verification/plans/foo --out runs/out --heal     # 统一执行（支持 Web / Desktop / --cdp-endpoint），自动输出 report.html 与 triage.json
peck report --in runs/out                                             # 单独生成自包含离线 HTML 排障报告（含 Coding Agent 修复载荷）
```

旧版 `plan.json` 仍可回放。首次修复前运行 `peck split --plan old.json --out verification/plans/foo`，原文件保留。复验时请将基线目录中的两个文件与 `report.json` 放在一起。

- **类 i18n 意图演化**（[src/intents.ts](src/intents.ts)）：`verification/intent.md` 为每条需求维护稳定 Key（`## [domain.feature]`）与规范化 `intentHash`，与 `oracle.spec` 及 `git diff` 联合对账，严格区分需求变更（`INTENT_EVOLVED`）与界面漂移（`PLAN_STALE`）。
- **多维排障与安全自愈**（[src/triage.ts](src/triage.ts)、[src/heal.ts](src/heal.ts)、[src/report_html.ts](src/report_html.ts)）：统一归因 `PASS` / `APP_BUG` / `PLAN_STALE` / `INTENT_EVOLVED` / `ENV_BLOCKED` / `NEEDS_REVIEW`；修复函数只接收动作绑定和源码信息，没有写入 oracle 的接口。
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
- 提供 [变更影响分析器](src/impact.ts)（`node src/impact.ts --repo DIR --plans DIR [--base REF] [--strict]`），基于 `bindings.json` 的 `citations` 执行双向对账：反查 PR 改动命中的回归计划、检测失效源码引用、报告无计划覆盖的页面模块。
- 线上模式只取允许的 HTTPS 页面和静态资源。Node 重新构造 GET，丢弃页面请求的查询串、凭证和请求体。业务请求由浏览器拦截器返回合成 401，WebSocket 和 Service Worker 被禁止。操作完成后观察至少 500 ms 并等待网络空闲。无法排除更晚的副作用。仅使用合成输入，截图和测试计划可能含明文。
