# 前台失焦调查逐轮记录

旧批次见[失败审计](../macos-failure-audit.md)。新对照单独统计。仅记录进程角色与系统组件分类。构建列依照二进制摘要，ab 的 pre、post 实测均为新构建，以 compare 和 confirm 比较两版。退出耗时从中止到 Node 观测进程退出。额外失焦时间从切回 Typist 开始计。按压耗时取相邻原生尝试和返回的时间差。空格用破折号标记。

## 无 worker 对照

8 轮，定位请求 0 次。故意失焦的负对照保留 M5 失败并单列取消证据。

| 试次 | 构建 | 中止时采图 | 退出 ms | 激活顺序 | 失焦数 | 再失焦 ms | 调用 | 派发 | 接管后 | 字符数 | AXPress μs | 调用内编辑 | 严格复核 |
|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| control/s-switch | — | — | — | target → typist | 1 | — | 0 | — | — | — | — | — | ✓ 通过 |
| control/e-switch | — | — | — | other → target → typist | 1 | — | 0 | — | — | — | — | — | × 额外进程激活 |
| control/s-idle | — | — | — | — | 0 | — | 0 | — | — | — | — | — | ✓ 通过 |
| control/e-idle | — | — | — | — | 0 | — | 0 | — | — | — | — | — | ✓ 通过 |
| paired/swiftui-no-worker | — | — | — | target → typist | 1 | — | 0 | — | — | — | — | — | ✓ 通过 |
| paired/swiftui-typing-control | — | — | — | — | 0 | — | 0 | — | — | 480 | — | — | ✓ 通过 |
| paired/electron-no-worker | — | — | — | target → typist | 1 | — | 0 | — | — | — | — | — | ✓ 通过 |
| paired/electron-typing-control | — | — | — | — | 0 | — | 0 | — | — | 480 | — | — | ✓ 通过 |

## AX 诊断

6 轮，定位请求 0 次。故意失焦的负对照保留 M5 失败并单列取消证据。

| 试次 | 构建 | 中止时采图 | 退出 ms | 激活顺序 | 失焦数 | 再失焦 ms | 调用 | 派发 | 接管后 | 字符数 | AXPress μs | 调用内编辑 | 严格复核 |
|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| regression/swiftui-tree | — | — | — | — | 0 | — | 0 | 5 | — | — | 6100 | — | × AXEnabled attribute unsupported |
| regression/electron-tree | — | — | — | — | 0 | — | 0 | 0 | — | — | — | — | × No matching AX control |
| regression/electron-manual | — | — | — | — | 0 | — | 0 | 6 | — | — | 182 | — | ✓ 通过 |
| repeatFocus/electron-setup | — | — | — | — | 1 | — | 0 | 0 | — | 0 | — | — | × 注入失焦，取消已核实 |
| isolate/swiftui-ax | — | — | — | target → typist | 1 | — | 0 | 1 | 0 | — | — | — | ✓ 通过 |
| isolate/electron-ax | — | — | — | target → typist | 1 | — | 0 | 1 | 0 | — | — | — | ✓ 通过 |

## 模拟定位

21 轮，定位请求 40 次。故意失焦的负对照保留 M5 失败并单列取消证据。

| 试次 | 构建 | 中止时采图 | 退出 ms | 激活顺序 | 失焦数 | 再失焦 ms | 调用 | 派发 | 接管后 | 字符数 | AXPress μs | 调用内编辑 | 严格复核 |
|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| regression/appkit-local | — | — | — | — | 0 | — | 2 | 2 | — | 48 | 100707 | 3 | ✓ 通过 |
| regression/swiftui-local | — | — | — | — | 0 | — | 2 | 2 | — | 48 | 569 | 0 | × 按压内无编辑 |
| regression/electron-local | — | — | — | — | 0 | — | 2 | 2 | — | 48 | 61 | 0 | × 按压内无编辑 |
| isolate/electron-mock | — | — | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| isolate/swiftui-mock | — | — | — | target → typist → other | 2 | 39.60 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| system/swiftui-mock | — | — | — | target → typist → other | 2 | 9.20 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| system/electron-mock | — | — | — | — | 1 | — | 2 | 1 | — | — | — | — | × 仅窗口失焦 |
| exitCases/swiftui-mock | 旧 | 否 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| exitCases/electron-mock | 旧 | 否 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| drain/swiftui-mock | 新 | 是 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| drain/electron-mock | 新 | 是 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| drain/electron-mock2 | 新 | 是 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| drain/swiftui-mock2 | 新 | 是 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| ab/pre-swiftui-mock | 新 | 是 | 9.59 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| ab/post-swiftui-mock | 新 | 是 | 7.00 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| ab/post-electron-mock | 新 | 是 | 27.93 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| ab/pre-electron-mock | 新 | 是 | 32.51 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| compare/pre-swiftui-mock | 旧 | 是 | 1.89 | target → typist → other | 2 | 51.71 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| compare/post-swiftui-mock | 新 | 是 | 50.83 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| compare/post-electron-mock | 新 | — | — | — | 1 | — | 0 | 0 | — | — | — | — | × 仅窗口失焦 |
| compare/pre-electron-mock | 旧 | 是 | 2.64 | target → typist → other | 2 | 43.42 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |

## 真实 Terra

62 轮，定位请求 107 次。故意失焦的负对照保留 M5 失败并单列取消证据。

| 试次 | 构建 | 中止时采图 | 退出 ms | 激活顺序 | 失焦数 | 再失焦 ms | 调用 | 派发 | 接管后 | 字符数 | AXPress μs | 调用内编辑 | 严格复核 |
|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| priority/swiftui-loss | — | — | — | — | 1 | — | 1 | 0 | — | 14 | — | — | × 注入失焦，取消已核实 |
| priority/electron-loss | — | — | — | — | 1 | — | 1 | 0 | — | 15 | — | — | × 注入失焦，取消已核实 |
| priority/swiftui-mid | — | — | — | target → typist → other | 2 | 49.68 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| priority/swiftui-typing | — | — | — | — | 1 | — | 1 | 0 | — | 10 | — | — | × 仅窗口失焦 |
| priority/electron-mid | — | — | — | target → typist → other | 2 | 55.44 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| priority/electron-typing | — | — | — | — | 0 | — | 2 | 2 | — | 480 | 71 | 0 | × 按压内无编辑 |
| priority/electron-early | — | — | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| priority/electron-commit | — | — | — | target → typist → other | 2 | 36.58 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| paired/swiftui-wait | — | — | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| paired/swiftui-fast | — | — | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| paired/swiftui-sustained | — | — | — | — | 0 | — | 2 | 2 | — | 480 | 999 | 0 | × 按压内无编辑 |
| paired/swiftui-burst | — | — | — | — | 0 | — | 2 | 2 | — | 1440 | 546 | 2 | ✓ 通过 |
| paired/electron-wait | — | — | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| paired/electron-fast | — | — | — | target → typist → other | 2 | 53.34 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| paired/electron-sustained | — | — | — | other | 1 | — | 0 | 0 | — | 0 | — | — | × 额外进程激活 |
| paired/electron-burst | — | — | — | other | 1 | — | 1 | 0 | — | 24 | — | — | × 额外进程激活 |
| regression/swiftui-loss | — | — | — | — | 1 | — | 1 | 0 | — | 14 | — | — | × 注入失焦，取消已核实 |
| regression/electron-loss | — | — | — | — | 1 | — | 1 | 0 | — | 14 | — | — | × 注入失焦，取消已核实 |
| regression/appkit-minimize | — | — | — | — | 0 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| regression/swiftui-minimize | — | — | — | — | 0 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| regression/electron-minimize | — | — | — | — | 0 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| regression/move | — | — | — | — | 0 | — | 3 | 2 | — | — | 100538 | — | ✓ 通过 |
| regression/resize | — | — | — | — | 0 | — | 3 | 2 | — | — | 101259 | — | ✓ 通过 |
| regression/occlude | — | — | — | — | 0 | — | 2 | 2 | — | — | 100623 | — | ✓ 通过 |
| regression/qualified | — | — | — | — | 0 | — | 1 | 1 | — | — | — | — | × 模型拒绝 |
| regression/labelled | — | — | — | — | 0 | — | 1 | 2 | — | — | 101036 | — | ✓ 通过 |
| regression/expired | — | — | — | — | 0 | — | 1 | 0 | — | — | — | — | × Visual decision expired |
| repeatFocus/swiftui-switch | — | — | — | target → typist → other | 2 | 62.69 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| repeatFocus/swiftui-dense | — | — | — | — | 0 | — | 2 | 2 | — | 1440 | 641 | 3 | ✓ 通过 |
| repeatFocus/electron-switch | — | — | — | target → typist → other | 2 | 41.14 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| repeatFocus/electron-dense | — | — | — | — | 0 | — | 2 | 2 | — | 1440 | 115 | 1 | ✓ 通过 |
| repeatFocus/electron-app | — | — | — | — | 0 | — | 2 | 2 | — | 480 | 67 | 0 | × 按压内无编辑 |
| isolate/swiftui-terra | — | — | — | target → typist → other | 2 | 27.63 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| isolate/electron-terra | — | — | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| stage/swiftui-between | — | — | — | target → typist | 1 | — | 1 | 1 | 0 | — | — | — | ✓ 通过 |
| stage/swiftui-mid | — | — | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| stage/electron-between | — | — | — | target → typist | 1 | — | 1 | 1 | 0 | — | — | — | ✓ 通过 |
| stage/electron-mid | — | — | — | target → typist → other | 2 | 47.61 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| system/electron-terra | — | — | — | target → typist → other | 2 | 44.71 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| system/swiftui-terra | — | — | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| exitCases/electron-terra | 旧 | 是 | — | target → typist → other | 2 | 53.02 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| exitCases/swiftui-terra | 旧 | — | — | — | 1 | — | 2 | 1 | — | — | — | — | × 仅窗口失焦 |
| drain/electron-terra | 新 | 是 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| drain/swiftui-terra | 新 | 是 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| drain/swiftui-terra2 | 新 | 是 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| drain/electron-terra2 | 新 | 是 | — | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| ab/post-electron-terra | 新 | 是 | 38.54 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| ab/pre-electron-terra | 新 | 是 | 45.33 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| ab/pre-swiftui-terra | 新 | 是 | 39.59 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| ab/post-swiftui-terra | 新 | 是 | 7.00 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| compare/post-electron-terra | 新 | — | — | — | 1 | — | 0 | 0 | — | — | — | — | × 仅窗口失焦 |
| compare/pre-electron-terra | 旧 | — | — | other | 1 | — | 0 | 0 | — | — | — | — | × 额外进程激活 |
| compare/pre-swiftui-terra | 旧 | 是 | 2.14 | target → typist → other | 2 | 24.93 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
| compare/post-swiftui-terra | 新 | 是 | 7.00 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| verify/swiftui-loss | 新 | 是 | 26.11 | — | 1 | — | 1 | 0 | — | 14 | — | — | × 注入失焦，取消已核实 |
| verify/swiftui-sustained | 新 | — | — | — | 0 | — | 2 | 2 | — | 480 | 586 | 0 | × 按压内无编辑 |
| verify/swiftui-burst | 新 | — | — | — | 0 | — | 2 | 2 | — | 1440 | 634 | 2 | ✓ 通过 |
| verify/electron-loss | 新 | 是 | 31.40 | — | 1 | — | 1 | 0 | — | 14 | — | — | × 注入失焦，取消已核实 |
| verify/electron-sustained | 新 | — | — | — | 0 | — | 2 | 2 | — | 480 | 86 | 0 | × 按压内无编辑 |
| verify/electron-burst | 新 | — | — | — | 0 | — | 2 | 2 | — | 1440 | 76 | 0 | × 按压内无编辑 |
| confirm/post-electron-terra | 新 | 是 | 16.27 | target → typist | 1 | — | 2 | 1 | 0 | — | — | — | ✓ 通过 |
| confirm/pre-electron-terra | 旧 | 是 | 4.23 | target → typist → other | 2 | 64.38 | 2 | 1 | 0 | — | — | — | × 额外进程激活 |
