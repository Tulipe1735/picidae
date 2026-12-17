# 创新点 2 · 分层路由、按需感知与窗口定向执行

2026-12-17，在 WSL2 Ubuntu 24.04 的 Xvfb + Openbox 隔离桌面上测试。视觉定位使用本机 Magpie 的 `codex/gpt-6.1-terra`。后台目标是 GTK 3 窗口或无 AT-SPI 控件树的自绘 X11 窗口，前台固定为 GTK 3 的 `CU Typist`。创新点 1 的 [Playwright 回放](../../src/replay.mjs) 保持独立。

## 跨平台路由与提交

```mermaid
flowchart LR
  P[固定测试计划] --> R[分层调度器]
  R -->|Tier 1| S[AT-SPI 或 UIA 语义匹配]
  S -->|唯一且可用| A[轨道 A · AT-SPI 或 UIA]
  S -->|缺少控件树或无法唯一定位| V[Tier 2 · XComposite 或 PrintWindow 采帧]
  R -->|强制视觉| V
  V --> T[Terra 定位]
  V --> C[ChangeGate 与 FrameRing]
  T --> G[提交前复核窗口、版本和 ROI]
  C --> G
  G -->|派发前过期，最多重试一次| V
  G -->|命中可用控件| A
  G -->|没有语义控件覆盖| B[轨道 B · XSendEvent 或 PostMessage]
  B --> D[指针复核与视觉反馈]
  A --> E[测试框架读取目标状态]
  D --> E
  E --> O[独立 Oracle]
  W[焦点或窗口丢失事件] --> X[AbortSignal 中止在途推理]
```

- [分层调度器](../../src/native.mjs) 默认 `tiered`，也支持 `semantic` 和 `vision`。Tier 1 匹配时无需截图或调用模型。缺少 AT-SPI 应用或窗口节点时，`read()` 返回 `hasA11y: false` 和空内容，Tier 1 以 `No AT-SPI accessibility tree` 触发视觉定位。模型只接收目标窗口截图、尺寸、操作和目标名，填写值留在本机。
- [X11 后端](../../src/native_x11.py) 用 `select` 监听 `FocusIn`、`UnmapNotify` 和 `DestroyNotify`。仅在 Tier 2 等待定位时按 50 ms 间隔采样，空闲与 Tier 1 不采帧。提交前校验进程、窗口、帧版本、尺寸和目标局部区域。已知语义控件与坐标矛盾、不可用或仍有歧义时阻断。
- [轨道 B](../../src/pixel_x11.py) 按堆叠顺序从上向下选中覆盖坐标的最深可见子窗口，直接向它发送按下和释放事件，禁止向父窗口传播。填写前一次校验所有可打印 ASCII 字符和替换按键，按当前键盘映射选择 Shift 状态。点击激活应用内部输入框后，发送 Ctrl+A、Backspace 和新内容。无法映射时连点击也不发送。执行器不设置系统焦点、不移动全局指针、不操作剪贴板。
- 派发前后检查窗口守卫并比较根窗口指针坐标。派发后最多约 200 ms 内同时检查整窗与目标 ROI，出现变化且随后连续两次稳定才记为 `confirmed_visual`。无反应或未稳定记为 `uncertain`，派发后不重试。视觉反馈可能来自无关重绘，两个指针快照只代表采样时刻。最终效果由 [Oracle](../../src/oracle.mjs) 独立判断。

## Linux X11 实测结果

[测试框架](../../evals/cu/native.mjs) 在每步派发期间让前台键入 24 个字符，检查输入仍在进行、焦点、误点击和完整内容。GTK 通过 AT-SPI 读回结果。[自绘夹具](../../evals/cu/canvas_fixture.py) 将状态写入临时目录中的 `canvas_state.json`，仅测试框架读取。成功用例均通过 `Title == "Sample"` 和出现 `Ready Sample` 两项断言。

| 场景与原始记录 | Tier | track | delivery | pointerUnchanged | VLM 调用 | 观测帧 | stale 重试 | 用户输入 | Oracle |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- | --- |
| [canvas-tiered](window-canvas-tiered.json) | 1→2 | x11_pixel | confirmed_visual ×2 | true ×2 | 2 | 67 | 0 | 48/48 | PASS |
| [canvas-restore](window-canvas-restore.json) | 1→2 | x11_pixel | confirmed_visual ×2 | true ×2 | 3 | 103 | 1 | 48/48 | PASS |
| [canvas-takeover](window-canvas-takeover.json) | 1→2 | 未派发 | — | — | 1 中止 | 0 | 0 | 0/0 | 未执行，预期阻断 |
| [tiered](window-tiered.json) | 1 | atspi | — | — | 0 | 0 | 0 | 48/48 | PASS |
| [noise](window-noise.json) | 2 | atspi | — | — | 2 | 86 | 0 | 48/48 | PASS |

`observedFrames` 汇总有提交记录的决策从准备后至提交复核的观测次数，不含初始截图和派发后稳定性采样。接管时没有提交记录，0 不代表未截图。轨道 A 没有采集轨道 B 的指针及视觉反馈指标。

- **过期防护**。自绘窗口在第一次推理期间从 400×192 变到 490×180 再恢复原尺寸，版本从 1 增至 3。旧决策被拒绝后仅重新定位一次。GTK 噪声场景每 120 ms 闪烁一次，两个动作的最大噪声 MAD 分别为 0.285 和 0.790，没有误重试。
- **用户接管**。`canvas-takeover` 在首次请求期间激活目标，记录到 `User takeover`，请求耗时 81 ms，未开始模拟输入。报告中的 `passed: false` 表示未完成业务断言，测试脚本单独校验接管中止与零派发。
- **成本**。`canvas-tiered` 两次请求共 3060 ms、8838 输入 token，`canvas-restore` 三次共 4828 ms、13257 输入 token。GTK `noise` 共 4023 ms、8784 输入 token。GTK `tiered` 的两步门控加派发分别为 4 ms 和 10 ms。以上为单轮记录，不能据此推断延迟分布。

### 先前的轨道 A 视觉基线

| 场景与原始记录 | VLM 调用 | 观测帧 | stale 重试 | 总请求耗时 | 输入 token | 用户输入 | 结果 |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| [stable](window-stable.json) | 2 | 108 | 0 | 5115 ms | 8784 | 48/48 | PASS |
| [resize](window-resize.json) | 3 | 131 | 1 | 6254 ms | 13274 | 48/48 | PASS |
| [restore](window-restore.json) | 3 | 93 | 1 | 4348 ms | 13176 | 48/48 | PASS |
| [takeover](window-takeover.json) | 1 中止 | 0 | 0 | 82 ms | 0 | 0/0 | 预期阻断 |

## GTK 3 DrawingArea 兼容性

[探针](../../evals/cu/gtk_probe.py) 分别启动两个 GTK 3 进程。每次向 `Gtk.DrawingArea` 的 (60, 60) 发送轨道 B 的核心 X11 点击，300 ms 后在隔离桌面的 (180, 60) 做对照点击。回调记录 `send_event` 和控件坐标。

| 目标进程环境 | 收到合成 ButtonPress | 收到对照 ButtonPress |
| --- | --- | --- |
| 默认，未设置 GDK_CORE_DEVICE_EVENTS | 否 | 是，(false, 180, 60) |
| GDK_CORE_DEVICE_EVENTS=1 | 是，(true, 60, 60) | 是，(false, 180, 60) |

本机默认 GTK 3 配置忽略该核心合成按下事件。开启核心设备事件后仅验证了按下回调，未验证 GTK 文本输入。执行器不会改变目标进程环境。轨道 B 依赖应用接受核心合成事件、按坐标激活内部输入框并识别替换快捷键，不能推及所有工具包、布局或 Wayland。

## Windows 11 实测与复现

2026-12-17 在 Windows 11 10.0.26300 上从 WSL2 运行 [Windows 测试框架](../../evals/cu/win32.mjs)。[WinForms 夹具](../../evals/cu/win32_forms.cs) 使用标准 TextBox、Button、Label。[自绘夹具](../../evals/cu/win32_fixture.py) 用 Tk Canvas 绘制同一任务，向临时 JSON 写入真实业务状态，只有测试框架可据此验收。两种夹具都使用 [plan.json](../../evals/cu/plan.json) 和原有 Oracle。

### 路由和窗口保护

- [Windows worker](../../src/native_win32.py) 在每显示器 DPI 感知模式下按 PID 与完整标题唯一绑定可见窗口。PID 为 0 时先按标题查找，随后固定真实 PID、进程创建时间和 HWND。独立消息线程用 SetWinEventHook 监听目标进入前台、隐藏和销毁，通过 JSON 行通知 Node 中止在途请求。空闲时阻塞等待命令。
- [UIA 助手](../../src/uia_win32.cs) 持久运行，使用 `IUIAutomation2.ElementFromHandle` 绑定窗口。实测混用托管 `AutomationElement.FromHandle` 与原生模式会出现短暂前台切换，事件守卫会中止该次操作。最终在同一 COM 客户端上遍历和派发，明确关闭 [UIA 默认自动聚焦](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomation2-put_autosetfocus)。字段使用 ValuePattern，点击按控件能力选用 Invoke、Toggle 或 SelectionItem。排除标题栏系统控件，复核可用性、可见性和窗口内的物理像素边界。已知控件与定位点矛盾时阻断。无法保证第三方 UIA 提供程序本身永远不激活窗口。
- Tier 2 用 `PrintWindow(PW_RENDERFULLCONTENT)` 获取单个 HWND，复用 [ChangeGate 与 FrameRing](../../src/change_gate.py)。模型请求期间约每 50 ms 采样。提交时校验版本、尺寸和局部差异，先按点复核 UIA，确认没有适用控件后再复查像素。[Win32 像素轨道](../../src/pixel_win32.py) 先验证整串可打印 ASCII，从窗口坐标转换到最深可见可用子窗口的客户区，向同进程 HWND 投递鼠标按下、释放及编辑消息。派发后比较指针快照和前台，视觉反应随后连续两帧稳定才记为 `confirmed_visual`。不确定时不重复派发，最终效果以 Oracle 为准。
- [WPF 覆盖层](../../src/overlay_win32.cs) 独立运行，使用分层、透明、置顶、不激活、工具窗口五项扩展样式。它只接收窗口矩形、局部坐标、标签和动作状态，不接收截图或填写值。它先用约 220 ms 滑向目标，再呈现动作反馈。控件框来自 UIA，只有视觉中心点时显示局部提示框。绘制和执行异步，显示异常不重试业务动作。[单独捕获的覆盖层](win32-overlay.png) 展示模拟目标框和光标，黑色区域在桌面上透明。

### Windows 单轮记录

| 场景与原始记录 | 轨道 | Terra 请求 | 观测帧 | 过期重试 | 结果 |
| --- | --- | ---: | ---: | ---: | --- |
| [win-tiered](win32-tiered.json) | UIA | 0 | 0 | 0 | PASS |
| [win-tiered + 光标](win32-tiered-overlay.json) | UIA | 0 | 0 | 0 | PASS |
| [win-canvas-tiered](win32-canvas-tiered.json) | Win32 消息 | 2 | 77 | 0 | PASS |
| [win-canvas-tiered + 光标](win32-canvas-tiered-overlay.json) | Win32 消息 | 2 | 89 | 0 | PASS |
| [win-canvas-restore](win32-canvas-restore.json) | Win32 消息 | 3 | 82 | 1 | PASS |
| [win-canvas-restore + 光标](win32-canvas-restore-overlay.json) | Win32 消息 | 3 | 89 | 1 | PASS |
| [win-canvas-takeover](win32-canvas-takeover.json) | 未派发 | 1 中止 | — | 0 | 模拟事件，17 ms 中止 |
| [win-canvas-takeover + 光标](win32-canvas-takeover-overlay.json) | 未派发 | 1 中止 | — | 0 | 模拟事件，16 ms 中止 |
| [win-canvas-hide](win32-canvas-hide.json) | 未派发 | 1 中止 | — | 0 | 实际隐藏，18 ms 中止 |

- 每个完成的场景均通过字段等于 Sample、出现 Ready Sample 两项断言。Canvas 的每次派发均有 `pointerUnchanged: true` 和 `confirmed_visual`。恢复测试将背景改色 240 ms 再恢复，帧版本由 1 变为 3，首次定位作废。
- **覆盖层证据**。Canvas 分层场景启用光标时，监测器采样 585 次，其中 544 次看到置顶窗口，检查五项扩展样式及覆盖范围均通过。WPF 报告 433 次绘制，其中两次推理期间分别绘制 194、102 次。两次提交的 `maxNoiseMad` 均为 0，未出现误重试。前台事件钩子没有记录到任何切换，目标和覆盖层成为前台的采样次数均为 0，指针坐标无变化。指针为约 10 ms 定时采样，调度会有延迟。MAD 衡量灰度缩略图差异，不代表逐字节比对或所有应用的捕获保证。
- **输入与接管**。自动测试仅向 Typist 自己的 Edit 投递 WM_CHAR，每步派发返回时字符仍在增加，最终 48/48。Typist 保持线程内部焦点，本机 WSL 进程未获得系统前台，执行期间原应用继续在前台。自动接管通过夹具对自身 HWND 发出 `NotifyWinEvent(EVENT_SYSTEM_FOREGROUND)`，验证 Windows 事件投递、钩子、AbortSignal 和零派发，未实测用户主动切换前台。另用真实窗口隐藏独立验证抢占。中止耗时从测试框架发出触发命令开始计算，包含进程通信。中止场景的 `passed` 表示预期保护生效，不涉及业务 Oracle。
- **兼容范围**。探针发现 Tk Entry 未暴露可读 ValuePattern，普通 Tk 绑定也未按预期处理后台投递的点击。自绘夹具在画布 HWND 上明确处理按下、释放、EM_SETSEL 和 WM_CHAR，再由 Tk 主循环重绘。原生标题栏动画曾引入约 0.249 的 MAD，最终采用无边框 Canvas 保持静态基线。应用若拒绝消息、要求真实键盘焦点、受权限隔离或无法通过 PrintWindow 捕获，不能据本表推断成功。未使用全局输入或剪贴板兜底。

### Windows 命令

需要 Windows Python 3.13、Pillow、Tkinter、系统 .NET Framework 4.x 的 csc、UI Automation、WinForms 与 WPF。本机无需安装 comtypes、pywin32 或 uiautomation。[编译器入口](../../src/win32_build.py) 依据源码哈希复用 `%TEMP%\adaptive-verification-cu` 下的助手。[互操作生成器](../../src/uia_import.cs) 从系统 UIAutomationCore 类型库生成 COM 绑定。WSL2 脚本路径自动经 wslpath 转换。视觉场景默认使用本机 Magpie 的 Responses 服务和 `codex/gpt-6.1-terra`，模型将收到目标窗口截图。

```bash
node evals/cu/win32.mjs --scenario win-tiered
node evals/cu/win32.mjs --scenario win-tiered --overlay
for scene in win-canvas-tiered win-canvas-restore win-canvas-takeover; do
  node evals/cu/win32.mjs --scenario "$scene" --model codex/gpt-6.1-terra
  node evals/cu/win32.mjs --scenario "$scene" --model codex/gpt-6.1-terra --overlay
done
node evals/cu/win32.mjs --scenario win-canvas-hide
node evals/cu/win32.mjs --scenario win-tiered --overlay --demo
node evals/cu/win32.mjs --scenario win-canvas-tiered --model codex/gpt-6.1-terra --overlay --demo
```

演示期间可自行点击 CU Typist 的文本框、打字和移动鼠标。演示不模拟键入，不记录输入内容，也不覆盖自动测试报告。自动测试请尽量保持鼠标与前台不变。[Linux 回归原始输出](win32-linux-tests.txt) 来自 `bash -c 'source runs/cu-live-WPztx0/env && node --test test/*.test.mjs'`，62 项通过，0 失败、0 跳过。

## Linux X11 复现

需要 python-xlib、Pillow、PyGObject、AT-SPI、GTK 3、Xvfb、Openbox、D-Bus 和 xdotool。视觉场景需要可用的 Responses 端点。本机可先加载 `runs/cu-live-WPztx0/env`，并以 `bash runs/cu-live-WPztx0/run` 替换下列 `bash evals/cu/native.sh`。

```bash
node --test test/*.test.mjs
bash evals/cu/native.sh --scenario tiered
for scene in noise canvas-tiered canvas-restore canvas-takeover stable resize restore takeover; do
  bash evals/cu/native.sh --model codex/gpt-6.1-terra --scenario "$scene"
done

GDK_BACKEND=x11 xvfb-run -a dbus-run-session -- bash -eu -c '
  openbox --sm-disable &
  wm=$!
  trap "kill $wm" EXIT
  sleep 0.4
  env -u GDK_CORE_DEVICE_EVENTS /usr/bin/python3 -B evals/cu/gtk_probe.py
  GDK_CORE_DEVICE_EVENTS=1 /usr/bin/python3 -B evals/cu/gtk_probe.py
'
```
