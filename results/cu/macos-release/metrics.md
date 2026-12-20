# macOS P0 冻结构建逐轮表

按用途分组，刻意拒绝和接管只计各自的保护验收。启动期取消要求回调前中止、实际停流和零业务派发。真人仅保留脱敏摘要。

## 语义与控件

严格通过 4/6。

| ID | 调用 | 派发 | 接管后新增 | 输入长度 | 按压内编辑 | 失焦 | 验收 |
|---|---:|---:|---:|---:|---:|---:|---|
| tree-appkit | 0 | 6 | — | — | — | 0 | 通过 |
| tree-swiftui | 0 | 5 | — | — | — | 0 | 未通过 · Notes |
| tree-electron-default | 0 | 0 | — | — | — | 0 | 未通过 · Agree, Agree, Sync, Sync, Notes, Replace |
| tree-electron-manual | 0 | 6 | — | — | — | 0 | 通过 |
| tree-electron-app | 0 | 6 | — | — | — | 0 | 通过 |
| appkit-semantic | 0 | 2 | — | — | — | 0 | 通过 |

## 模拟定位

严格通过 34/37。

| ID | 调用 | 派发 | 接管后新增 | 输入长度 | 按压内编辑 | 失焦 | 验收 |
|---|---:|---:|---:|---:|---:|---:|---|
| start-cancel | 0 | 0 | — | — | — | 0 | 通过 |
| appkit-vision | 2 | 2 | — | — | — | 0 | 通过 |
| swiftui-vision | 2 | 2 | — | — | — | 0 | 通过 |
| electron-vision | 2 | 2 | — | — | — | 0 | 通过 |
| appkit-tiered | 0 | 2 | — | — | — | 0 | 通过 |
| appkit-wrong | 1 | 0 | — | — | — | 0 | 通过 |
| appkit-outside | 1 | 0 | — | — | — | 0 | 通过 |
| appkit-blocked | 1 | 0 | — | — | — | 0 | 通过 |
| appkit-move | 3 | 2 | — | — | — | 0 | 通过 |
| appkit-resize | 3 | 2 | — | — | — | 0 | 通过 |
| appkit-restore | 3 | 2 | — | — | — | 0 | 通过 |
| appkit-occlude | 2 | 2 | — | — | — | 0 | 通过 |
| appkit-rebuild | 1 | 0 | — | — | — | 0 | 通过 |
| appkit-ambiguous | 1 | 0 | — | — | — | 0 | 通过 |
| appkit-qualified | 1 | 2 | — | — | — | 0 | 通过 |
| appkit-canvas | 1 | 0 | — | — | — | 0 | 通过 |
| appkit-early | 2 | 1 | 0 | — | — | 1 | 通过 |
| appkit-mid | 2 | 1 | 0 | — | — | 1 | 通过 |
| appkit-commit | 2 | 1 | 0 | — | — | 1 | 通过 |
| appkit-slow | 2 | 1 | 0 | — | — | 1 | 通过 |
| appkit-focusB | 2 | 1 | 0 | — | — | 1 | 通过 |
| appkit-closeA | 2 | 1 | 0 | — | — | 0 | 通过 |
| appkit-hide | 2 | 1 | 0 | — | — | 0 | 通过 |
| appkit-minimize | 2 | 1 | 0 | — | — | 0 | 未通过 · Invalid SCStream lifecycle |
| appkit-reopen | 2 | 1 | 0 | — | — | 0 | 通过 |
| swiftui-early | 2 | 1 | 0 | — | — | 1 | 通过 |
| swiftui-mid | 2 | 1 | 0 | — | — | 0 | 通过 |
| swiftui-commit | 2 | 1 | 0 | — | — | 1 | 通过 |
| electron-early | 2 | 1 | 0 | — | — | 1 | 通过 |
| electron-mid | 2 | 1 | 0 | — | — | 0 | 通过 |
| electron-commit | 2 | 1 | 0 | — | — | 1 | 通过 |
| appkit-local | 2 | 2 | — | 48 | 3 | 0 | 通过 |
| appkit-composition | 2 | 2 | — | 9 | 0 | 0 | 通过 |
| swiftui-local | 2 | 2 | — | 48 | 0 | 0 | 未通过 · No foreground text change during AXPress |
| swiftui-composition | 2 | 2 | — | 9 | 0 | 0 | 通过 |
| electron-local | 2 | 2 | — | 48 | 0 | 0 | 未通过 · No foreground text change during AXPress |
| electron-composition | 2 | 2 | — | 9 | 0 | 0 | 通过 |

## 真实 Terra 自动

严格通过 11/15。

| ID | 调用 | 派发 | 接管后新增 | 输入长度 | 按压内编辑 | 失焦 | 验收 |
|---|---:|---:|---:|---:|---:|---:|---|
| appkit-terra | 3 | 2 | — | — | — | 0 | 通过 |
| swiftui-terra | 3 | 2 | — | — | — | 0 | 通过 |
| electron-terra | 2 | 2 | — | — | — | 0 | 未通过 · AX AXTitle failed (-25202) |
| swiftui-take-early | 2 | 1 | 0 | — | — | 1 | 通过 |
| swiftui-take-mid | 2 | 1 | 0 | — | — | 1 | 通过 |
| swiftui-take-commit | 2 | 1 | 0 | — | — | 1 | 通过 |
| swiftui-typing-takeover | 2 | 1 | 0 | 98 | — | 1 | 通过 |
| swiftui-sustained | 2 | 2 | — | 480 | 0 | 0 | 未通过 · No foreground text change during AXPress |
| swiftui-burst | 2 | 2 | — | 1440 | 1 | 0 | 通过 |
| electron-take-early | 2 | 1 | 0 | — | — | 1 | 通过 |
| electron-take-mid | 2 | 1 | 0 | — | — | 1 | 通过 |
| electron-take-commit | 2 | 1 | 0 | — | — | 1 | 通过 |
| electron-typing-takeover | 2 | 1 | 0 | 105 | — | 1 | 通过 |
| electron-sustained | 2 | 2 | — | 480 | 0 | 0 | 未通过 · No foreground text change during AXPress |
| electron-burst | 2 | 2 | — | 1440 | 0 | 0 | 未通过 · No foreground text change during AXPress |

## 真实 Terra 真人

严格通过 1/4。

| ID | 调用 | 派发 | 接管后新增 | 输入长度 | 按压内编辑 | 失焦 | 验收 |
|---|---:|---:|---:|---:|---:|---:|---|
| swiftui-human | 3 | 2 | — | 24 | 0 | 0 | 未通过 · Typing did not overlap both native dispatches |
| electron-human | 2 | 2 | — | 24 | 0 | 0 | 未通过 · Typing did not overlap both native dispatches |
| swiftui-ime | 3 | 2 | — | 17 | 0 | 0 | 未通过 · No input during visual location |
| electron-ime | 2 | 2 | — | 17 | 0 | 0 | 通过 |
