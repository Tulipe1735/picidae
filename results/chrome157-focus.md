# Chrome 157 抢焦点：根因与 ego-browser 验证

## 结论

Chrome 157 在 Linux/ChromeOS 上新增了 `ContentsWebView::DidGetUserInteraction()`：当网页内容收到真实或 CDP 注入的 `mouseDown` / `touchStart`，且该 `ContentsWebView` 当前没有焦点时，会调用 `RequestFocus()`。对处于非激活状态的窗口，`views::FocusManager::SetFocusedView()` 会走 `widget_->Activate()`，于是 OS 前台窗口被切走。

这段代码在 Chrome 143 中不存在；Chrome 157、158、159 的 `chrome/browser/ui/views/frame/contents_web_view.cc` 都有，且被 `#if BUILDFLAG(IS_LINUX) || BUILDFLAG(IS_CHROMEOS)` 包住。代码只跳过浏览器 actor 自己发起的点击（`actor::HaveActiveTaskForContents()`），Playwright/CDP 的合成输入不是 actor 任务，因此同样触发抢焦点。

## Linux/X11 证据

同一独立 Xvfb + Openbox 下，用 `evals/focus/probe.mjs` 测 `Input.dispatchMouseEvent` / Playwright：

- Chrome for Testing **143.0.7499.40**：`press`、`cdp`、`playwright`、`locator` 全部 `kept:true`，前台文本框收到 `xyz`。
- Chrome for Testing **157.0.8103.78**：`press`、`cdp`、`playwright`、`locator` 全部 `kept:false`，目标页 `domFocus:true`、按钮点击计数为 1，但前台页面收到空字符串。
- Google Chrome stable **157.0.8103.78**：与 CfT 157 结果一致，说明不是发行渠道差异，而是版本差异。
- 只移动鼠标、DOM `focus()`、DOM `click()`、仅 `mouseReleased` 均不抢焦点；触发点精确落在 `mousePressed`。

运行记录见本地 `runs/focus/{143,cft157,157}.log`（`runs/` 不随 Git 归档）。在 Chrome 157 上用 CDP Tracing 抓取一次 `mousePressed`，浏览器 UI 线程出现：

```
WebContentsImpl::FocusOwningWebContents
WebContentsImpl::DidReceiveInputEvent
WebContentsImpl::Focus
RenderWidgetHostImpl::SetPageFocus {is_focused:true}
WebContentsImpl::NotifyWebContentsFocused
```

Chrome 143 的同一路径没有 `WebContentsImpl::Focus` / `NotifyWebContentsFocused`。这与 `DidGetUserInteraction -> ContentsWebView::RequestFocus() -> FocusManager -> Widget::Activate()` 的链路一致。

## Windows 验证：ego-browser 与 Chrome 157

在 Windows 桌面上用 `evals/focus/windows.mjs` 同时启动一个前台记录窗口（PowerShell WinForms，记录 OS 前台窗口、失焦次数、ego 可见窗口及 ego 是否前台）以及被测浏览器。每个动作循环 3 次，每次都确保记录窗口在前台、再发送点击并让记录窗口接收按键。

被测对象：

- Chrome for Testing **157.0.8103.78 for Windows**（通过 `FOCUS_CHROME` 指定 `chrome.exe`）
- ego lite **0.6.5.39**，引擎 `Chrome/158.0.8127.89`，可见窗口模式（`--skip-onboarding` 启动一次性隔离 profile）

12 次动作全部通过：

| 动作 | 点击成功 | 前台仍为记录窗口 | 失焦次数 | ego 成为前台 |
|---|---:|---:|---:|---:|
| Chrome 157 CDP `Input.dispatchMouseEvent` | 3/3 | 3/3 | 0 | 0 |
| Chrome 157 Playwright `locator.click` | 3/3 | 3/3 | 0 | 0 |
| ego `space.call('cdp', ...)` | 3/3 | 3/3 | 0 | 0 |
| ego SDK `space.call('click', ...)` | 3/3 | 3/3 | 0 | 0 |

Windows 上系统 Chrome 已自动更新到 `159.0.8154.110`，同一脚本也得到相同结果（全部保持前台）。

## 解释与边界

1. 抢焦点回归是 **Chrome 157 在 Linux/ChromeOS 上新加的 `ContentsWebView::DidGetUserInteraction`** 引起的；Windows 构建不包含这段 `#if` 代码，因此 Windows Chrome 157 不复现。这也解释了为什么之前 Chrome 143/157 X11 对比中“版本与发行渠道同时变化”的归因可以被进一步收紧：差异来自版本里的 Linux 平台改动，而不是渠道本身。
2. ego-browser 目前只提供 macOS/Windows，没有 Linux 版。因而本次 Windows 实验不能直接证明 ego-browser 修复了 Linux Chrome 157 的该回归；它能证明的是：在受支持的 Windows 可见窗口场景下，ego 的 `cdp` 与 SDK `click` 都不会夺取前台，点击均正常执行。若未来 ego 发布 Linux 版并直接继承 Chromium 上游 158+ 代码，这段 `IS_LINUX` 分支仍可能同样触发，除非 ego 在上游分支之外再处理 focus restoration。
3. 对现有论文/实验的可操作结论：Linux X11 可见窗口实验不能同时把 Chrome 143 与 157 当作等价浏览器；要么固定在未引入该 handler 的版本，要么把 Chrome 157 的结果单独标注为该版本 Linux 平台行为。无头 Playwright 不经过窗口激活，因此掩盖了该差异。
