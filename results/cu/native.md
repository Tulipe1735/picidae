# 创新点 2 · 分层路由、按需感知与窗口定向执行

2026-12-17，在 WSL2 Ubuntu 24.04 的 Xvfb + Openbox 隔离桌面上测试。视觉定位使用本机 Magpie 的 `codex/gpt-6.1-terra`。后台目标是 GTK 3 窗口或无 AT-SPI 控件树的自绘 X11 窗口，前台固定为 GTK 3 的 `CU Typist`。创新点 1 的 [Playwright 回放](../../src/replay.mjs) 保持独立。

## 路由与提交

```mermaid
flowchart LR
  P[固定测试计划] --> R[分层调度器]
  R -->|Tier 1| S[AT-SPI 语义匹配]
  S -->|唯一且可用| A[轨道 A · AT-SPI]
  S -->|缺少控件树或无法唯一定位| V[Tier 2 · XComposite 采帧]
  R -->|强制视觉| V
  V --> T[Terra 定位]
  V --> C[ChangeGate 与 FrameRing]
  T --> G[提交前复核窗口、版本和 ROI]
  C --> G
  G -->|派发前过期，最多重试一次| V
  G -->|命中可用控件| A
  G -->|没有语义控件覆盖| B[轨道 B · XSendEvent]
  B --> D[指针复核与视觉反馈]
  A --> E[测试框架读取目标状态]
  D --> E
  E --> O[独立 Oracle]
  W[X11 焦点或窗口丢失事件] --> X[AbortSignal 中止在途推理]
```

- [分层调度器](../../src/native.mjs) 默认 `tiered`，也支持 `semantic` 和 `vision`。Tier 1 匹配时无需截图或调用模型。缺少 AT-SPI 应用或窗口节点时，`read()` 返回 `hasA11y: false` 和空内容，Tier 1 以 `No AT-SPI accessibility tree` 触发视觉定位。模型只接收目标窗口截图、尺寸、操作和目标名，填写值留在本机。
- [X11 后端](../../src/native_x11.py) 用 `select` 监听 `FocusIn`、`UnmapNotify` 和 `DestroyNotify`。仅在 Tier 2 等待定位时按 50 ms 间隔采样，空闲与 Tier 1 不采帧。提交前校验进程、窗口、帧版本、尺寸和目标局部区域。已知语义控件与坐标矛盾、不可用或仍有歧义时阻断。
- [轨道 B](../../src/pixel_x11.py) 按堆叠顺序从上向下选中覆盖坐标的最深可见子窗口，直接向它发送按下和释放事件，禁止向父窗口传播。填写前一次校验所有可打印 ASCII 字符和替换按键，按当前键盘映射选择 Shift 状态。点击激活应用内部输入框后，发送 Ctrl+A、Backspace 和新内容。无法映射时连点击也不发送。执行器不设置系统焦点、不移动全局指针、不操作剪贴板。
- 派发前后检查窗口守卫并比较根窗口指针坐标。派发后最多约 200 ms 内同时检查整窗与目标 ROI，出现变化且随后连续两次稳定才记为 `confirmed_visual`。无反应或未稳定记为 `uncertain`，派发后不重试。视觉反馈可能来自无关重绘，两个指针快照只代表采样时刻。最终效果由 [Oracle](../../src/oracle.mjs) 独立判断。

## 实测结果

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

## 复现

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
