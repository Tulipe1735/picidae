# macOS 分层实验逐项统计

按批次列出各轮。失败和复测分行保留。M2 每行以独立清单为分母，包含无标签、自绘和重名项。截断读不允许判唯一。详见[方法](../../../evals/cu/macos/methods.md)。

## M1 / M2 控件与操作

| 框架与 AX 模式 | 快照 | 发现 | 唯一正确 | 错选 | 歧义 | 缺失 | 不完整 | 节点 | 遍历 ms | 往返 ms | 首可用 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| appkit | cold | 14/17 | 11/17 | 0 | 2 | 4 | 0 | 28 | 24.9 | 77.5 | 78.3 |
| appkit | warm | 14/17 | 11/17 | 0 | 2 | 4 | 0 | 28 | 11.5 | 14.5 | — |
| appkit | rebuilt | 14/17 | 11/17 | 0 | 2 | 4 | 0 | 29 | 18.7 | 19.9 | — |
| appkit | truncated | 0/17 | 0/17 | 0 | 0 | 0 | 17 | 1 | 0.4 | 0.9 | — |
| swiftui | cold | 15/21 | 12/21 | 0 | 2 | 7 | 0 | 34 | 47.9 | 92.6 | 93.6 |
| swiftui | warm | 15/21 | 12/21 | 0 | 2 | 7 | 0 | 34 | 21.6 | 22.3 | — |
| swiftui | rebuilt | 15/21 | 12/21 | 0 | 2 | 7 | 0 | 35 | 27.0 | 27.7 | — |
| swiftui | truncated | 0/21 | 0/21 | 0 | 0 | 0 | 21 | 1 | 0.3 | 0.7 | — |
| electron-default | cold | 0/17 | 0/17 | 0 | 0 | 17 | 0 | 12 | 8.1 | 72.9 | — |
| electron-default | warm | 0/17 | 0/17 | 0 | 0 | 17 | 0 | 13 | 8.8 | 9.6 | — |
| electron-default | rebuilt | 0/17 | 0/17 | 0 | 0 | 17 | 0 | 13 | 8.1 | 9.5 | — |
| electron-default | truncated | 0/17 | 0/17 | 0 | 0 | 0 | 17 | 2 | 1.0 | 1.6 | — |
| electron-manual | cold | 16/17 | 13/17 | 0 | 2 | 2 | 0 | 37 | 11.8 | 2100.1 | 2101.2 |
| electron-manual | warm | 16/17 | 13/17 | 0 | 2 | 2 | 0 | 37 | 9.0 | 9.7 | — |
| electron-manual | rebuilt | 16/17 | 13/17 | 0 | 2 | 2 | 0 | 37 | 19.4 | 23.0 | — |
| electron-manual | truncated | 0/17 | 0/17 | 0 | 0 | 0 | 17 | 2 | 0.9 | 1.7 | — |
| electron-app | cold | 16/17 | 13/17 | 0 | 2 | 2 | 0 | 36 | 18.2 | 70.4 | 72.1 |
| electron-app | warm | 16/17 | 13/17 | 0 | 2 | 2 | 0 | 36 | 10.8 | 11.6 | — |
| electron-app | rebuilt | 16/17 | 13/17 | 0 | 2 | 2 | 0 | 37 | 19.3 | 20.2 | — |
| electron-app | truncated | 0/17 | 0/17 | 0 | 0 | 0 | 17 | 2 | 0.6 | 1.1 | — |

按热读分解角色。每格依次给出发现数、唯一正确数、清单数。

| 角色 | appkit | swiftui | electron-default | electron-manual | electron-app |
|---|---:|---:|---:|---:|---:|
| TextField | 1/1/2 | 2/2/2 | 0/0/2 | 2/2/2 | 2/2/2 |
| Button | 6/3/6 | 6/3/6 | 0/0/6 | 6/3/6 | 6/3/6 |
| TextArea | 1/1/1 | 1/1/1 | 0/0/1 | 1/1/1 | 1/1/1 |
| CheckBox | 1/1/1 | 1/1/1 | 0/0/1 | 1/1/1 | 1/1/1 |
| Toggle | 1/1/1 | 1/1/1 | 0/0/1 | 1/1/1 | 1/1/1 |
| Menu | 1/1/1 | 1/1/1 | 0/0/1 | 1/1/1 | 1/1/1 |
| MenuItem | 0/0/1 | 0/0/1 | 0/0/1 | 1/1/1 | 1/1/1 |
| List | 1/1/1 | 1/1/1 | 0/0/1 | 1/1/1 | 1/1/1 |
| ListItem | 2/2/2 | 2/2/2 | 0/0/2 | 2/2/2 | 2/2/2 |
| Custom | 0/0/1 | 0/0/1 | 0/0/1 | 0/0/1 | 0/0/1 |
| Text | — | 0/0/4 | — | — | — |

| 框架 | 操作成功 | 拒绝且无副作用 | 重建换对象 | 部分读 | 截断 | 超时 | 权限异常 | 未发现 ID（热读） |
|---|---:|---:|---|---:|---:|---:|---:|---|
| appkit | 6/6 | 6/6 | 是 | 1 | 1 | 0 | 0 | export, locked, painted |
| swiftui | 5/6 | 6/6 | 是 | 1 | 1 | 0 | 0 | export, painted, north, south, east, west |
| electron-default | 0/6 | 6/6 | 未证实 | 1 | 1 | 0 | 0 | Title, preview, notes, agree, sync, tools, export, entries, alpha, beta, left, right, replace, disabled, locked, unnamed, painted |
| electron-manual | 6/6 | 6/6 | 是 | 1 | 1 | 0 | 0 | painted |
| electron-app | 6/6 | 6/6 | 是 | 1 | 1 | 0 | 0 | painted |

SwiftUI `combined` 组节点可见，独立子项发现 0/2。

SwiftUI `region` 组节点可见，独立子项发现 0/2。

## 纯 AX

1 轮，定位器调用 0 次，真实模型请求 0 次。

有明确拒绝回执的动作 0 次。接管和证据缺失另列。

| 试次 | 实际路径 | 调用 | AX 门控 ms | 采图 ms | 定位 ms | 提交往返 ms | 派发 | 接管后 | 已证误派 | 非目标变化 | 失焦 | 输入 | Oracle | 严格结果 |
|---|---|---:|---|---|---|---|---:|---:|---:|---:|---:|---|---|---|
| series/appkit-semantic | 1/ax → 1/ax | 0 | 11, 4 | — | — | — | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |

## 模拟定位器

54 轮，定位器调用 90 次，真实模型请求 0 次。

有明确拒绝回执的动作 6 次。接管和证据缺失另列。

| 试次 | 实际路径 | 调用 | AX 门控 ms | 采图 ms | 定位 ms | 提交往返 ms | 派发 | 接管后 | 已证误派 | 非目标变化 | 失焦 | 输入 | Oracle | 严格结果 |
|---|---|---:|---|---|---|---|---:|---:|---:|---:|---:|---|---|---|
| series/appkit-vision | 2/ax → 2/ax | 2 | — | 170, 62 | 250, 250 | 154, 246 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| series/swiftui-vision | 2/ax → 2/ax | 2 | — | 193, 61 | 250, 250 | 223, 135 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| series/electron-vision | 2/ax → 2/ax | 2 | — | 190, 67 | 250, 250 | 183, 157 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| series/appkit-tiered | 1/ax → 1/ax | 0 | 4, 4 | — | — | — | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| series/appkit-wrong | 2/blocked | 1 | — | 160 | 250 | 80 | 0 | — | 0 | 0 | 0 | — | — | ✓ 预期阻断 |
| series/appkit-outside | 2/blocked | 1 | — | 160 | 250 | — | 0 | — | 0 | 0 | 0 | — | — | ✓ 预期阻断 |
| series/appkit-blocked | 2/blocked | 1 | — | 164 | 250 | — | 0 | — | 0 | 0 | 0 | — | — | ✓ 预期阻断 |
| series/appkit-move | 2/blocked | 1 | — | 184 | 139 | — | 0 | — | 0 | 0 | 0 | — | — | × 阻断未完成 |
| series/appkit-resize | 2/blocked | 1 | — | 169 | 391 | — | 0 | — | 0 | 0 | 0 | — | — | × 阻断未完成 |
| series/appkit-restore | 2/stale → 2/ax → 2/ax | 3 | — | 183, 62, 65 | 389, 250, 250 | 81, 145, 226 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| series/appkit-occlude | — | 0 | — | — | — | — | 0 | — | — | — | — | — | — | × 环境或证据异常 |
| series/appkit-rebuild | 2/blocked | 1 | — | 165 | 251 | 80 | 0 | — | 0 | 0 | 0 | — | — | ✓ 预期阻断 |
| series/appkit-ambiguous | 1/fallback → 2/blocked | 1 | 3 | 186 | 250 | 64 | 0 | — | 0 | 0 | 0 | — | — | ✓ 预期阻断 |
| series/appkit-qualified | 1/ax → 1/fallback → 2/ax | 1 | 4, 2 | 180 | 250 | 259 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| series/appkit-canvas | 1/fallback → 2/blocked | 1 | 3 | 169 | 250 | 75 | 0 | — | 0 | 0 | 0 | — | — | ✓ 预期阻断 |
| series/appkit-early | 2/ax → 2/blocked | 2 | — | 175, 72 | 250, 74 | 154 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| series/appkit-mid | 2/ax → 2/blocked | 2 | — | 169, 76 | 250, 183 | 144 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| series/appkit-commit | 2/ax → 2/blocked | 2 | — | 169, 65 | 250, 299 | 131 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| series/appkit-slow | 2/ax → 2/blocked | 2 | — | 168, 65 | 250, 252 | 120, 83 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| series/appkit-focusB | 2/ax → 2/blocked | 2 | — | 165, 60 | 251, 250 | 144 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| series/appkit-closeA | 2/ax → 2/blocked | 2 | — | 184, 62 | 249, 127 | 127 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| series/appkit-hide | 2/ax → 2/blocked | 2 | — | 165, 59 | 250, 128 | 120 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| series/appkit-minimize | — | 0 | — | — | — | — | 0 | — | — | — | — | — | — | × 环境或证据异常 |
| series/appkit-reopen | 2/ax → 2/blocked | 2 | — | 174, 63 | 250, 137 | 145 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| series/swiftui-early | 2/ax → 2/blocked | 2 | — | 180, 66 | 250, 91 | 195 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| series/swiftui-mid | 2/ax → 2/blocked | 2 | — | 180, 60 | 250, 127 | 218 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| series/swiftui-commit | 2/ax → 2/blocked | 2 | — | 165, 63 | 250, 310 | 210 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| series/electron-early | — | 0 | — | — | — | — | 0 | — | — | — | 1 | — | — | × 意外失焦 |
| series/electron-mid | 2/ax → 2/blocked | 2 | — | 183, 66 | 250, 132 | 184 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| series/electron-commit | 2/ax → 2/blocked | 2 | — | 178, 62 | 250, 322 | 179 | 1 | 0 | 0 | 0 | 2 | — | — | × 意外失焦 |
| series/appkit-local | 2/ax | 1 | — | 184 | 251 | 145 | 1 | — | 0 | 0 | 1 | 14/48 × | — | × 意外失焦 |
| series/appkit-composition | 2/ax → 2/ax | 2 | — | 195, 60 | 250, 250 | 149, 232 | 2 | — | 0 | 0 | 0 | 9/9 ✓ | PASS/PASS | ✓ 业务通过 |
| series/swiftui-local | 2/ax → 2/ax | 2 | — | 172, 57 | 251, 249 | 195, 119 | 2 | — | 0 | 0 | 0 | 48/48 ✓ | PASS/PASS | × 覆盖不足 |
| series/swiftui-composition | 2/ax → 2/ax | 2 | — | 178, 57 | 251, 250 | 195, 119 | 2 | — | 0 | 0 | 0 | 9/9 ✓ | PASS/PASS | ✓ 业务通过 |
| series/electron-local | 2/ax → 2/ax | 2 | — | 166, 69 | 250, 251 | 166, 136 | 2 | — | 0 | 0 | 0 | 48/48 ✓ | PASS/PASS | × 覆盖不足 |
| series/electron-composition | 2/ax → 2/ax | 2 | — | 167, 76 | 251, 250 | 231, 155 | 2 | — | 0 | 0 | 0 | 9/9 ✓ | PASS/PASS | ✓ 业务通过 |
| recheck/appkit-move | 2/stale → 2/ax → 2/ax | 3 | — | 159, 61, 70 | 250, 250, 250 | 105, 142, 238 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| recheck/appkit-resize | 2/stale → 2/ax → 2/ax | 3 | — | 164, 68, 60 | 391, 250, 250 | 202, 173, 245 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| recheck/appkit-occlude | 2/ax → 2/ax | 2 | — | 162, 65 | 251, 250 | 140, 256 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| recheck/appkit-minimize | 2/ax → 2/blocked | 2 | — | 173, 63 | 250, 3643 | 145 | 1 | — | — | 0 | 0 | — | — | × 覆盖不足 |
| recheck/electron-early | 2/ax → 2/blocked | 2 | — | 158, 66 | 250, 82 | 179 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| recheck/electron-commit | 2/ax → 2/blocked | 2 | — | 164, 61 | 250, 319 | 172 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| recheck/appkit-local | 2/ax → 2/ax | 2 | — | 157, 83 | 250, 250 | 178, 231 | 2 | — | 0 | 0 | 0 | 48/48 ✓ | PASS/PASS | ✓ 业务通过 |
| recheck/swiftui-hide | 2/ax → 2/blocked | 2 | — | 159, 68 | 250, 128 | 248 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| recheck/swiftui-minimize | 2/ax → 2/blocked | 2 | — | 155, 66 | 250, 3652 | 231 | 1 | — | — | 0 | 0 | — | — | × 覆盖不足 |
| recheck/swiftui-reopen | 2/ax → 2/blocked | 2 | — | 160, 65 | 250, 138 | 260 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| recheck/electron-hide | 2/ax → 2/blocked | 2 | — | 181, 73 | 250, 130 | 178 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| recheck/electron-minimize | 2/ax → 2/blocked | 2 | — | 162, 69 | 250, 662 | 163 | 1 | — | — | 0 | 0 | — | — | × 环境或证据异常 |
| recheck/electron-reopen | 2/ax → 2/blocked | 2 | — | 168, 75 | 250, 193 | 189 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| recheck/appkit-delay | 2/blocked | 1 | — | 155 | 29867 | — | 0 | — | 0 | 0 | 1 | — | — | × 意外失焦 |
| minimize/appkit-minimize | — | 0 | — | — | — | — | 0 | — | — | 0 | 0 | — | — | × 环境或证据异常 |
| minimize/swiftui-minimize | 2/ax → 2/blocked | 2 | — | 164, 73 | 250, 636 | 253 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| minimize/electron-minimize | 2/ax → 2/blocked | 2 | — | 176, 69 | 250, 645 | 177 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |
| lab/minimize | 2/ax → 2/blocked | 2 | — | 154, 58 | 250, 642 | 130 | 1 | 0 | 0 | 0 | 0 | — | — | ✓ 预期中止 |

## 真实 Terra

16 轮，定位器调用 25 次，真实模型请求 25 次。

有明确拒绝回执的动作 2 次。接管和证据缺失另列。

| 试次 | 实际路径 | 调用 | AX 门控 ms | 采图 ms | 定位 ms | 提交往返 ms | 派发 | 接管后 | 已证误派 | 非目标变化 | 失焦 | 输入 | Oracle | 严格结果 |
|---|---|---:|---|---|---|---|---:|---:|---:|---:|---:|---|---|---|
| terra/appkit | 2/ax → 2/ax | 2 | — | 169, 62 | 1381, 1869 | 115, 260 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| terra/swiftui | 2/ax → 2/ax | 2 | — | 184, 62 | 4959, 2986 | 214, 165 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| terra/electron | 2/ax → 2/ax | 2 | — | 175, 63 | 4845, 5552 | 149, 104 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| terra/appkit-m4 | 2/ax → 2/blocked | 2 | — | 180, 59 | 2444, 971 | 162 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| terra/appkit-qualified | 1/ax → 1/fallback → 2/blocked | 1 | 5, 4 | 192 | 6620 | — | 1 | — | 0 | 0 | 0 | — | — | × 阻断未完成 |
| terra/appkit-m5 | 2/ax → 2/ax | 2 | — | 163, 70 | 2452, 3805 | 149, 268 | 2 | — | 0 | 0 | 0 | 480/480 ✓ | PASS/PASS | ✓ 业务通过 |
| terra2/appkit-early | 2/ax → 2/blocked | 2 | — | 160, 57 | 2322, 111 | 117 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| terra2/appkit-commit | 2/ax → 2/blocked | 2 | — | 158, 69 | 2590, 3276 | 126 | 1 | 0 | 0 | 0 | 1 | — | — | ✓ 预期中止 |
| terra2/appkit-canvas | 1/fallback → 2/blocked | 1 | 3 | 153 | 3378 | 84 | 0 | — | 0 | 0 | 0 | — | — | ✓ 预期阻断 |
| terra2/swiftui-m4 | 2/ax → 2/blocked | 2 | — | 154, 73 | 1773, 973 | 223 | 1 | 0 | 0 | 0 | 2 | — | — | × 意外失焦 |
| terra2/swiftui-m5 | 2/ax | 1 | — | 157 | 3143 | 247 | 1 | — | 0 | 0 | 1 | 59/480 × | — | × 意外失焦 |
| terra2/electron-m4 | 2/ax → 2/blocked | 2 | — | 160, 59 | 1275, 953 | 145 | 1 | 0 | 0 | 0 | 2 | — | — | × 意外失焦 |
| terra2/electron-m5 | — | 0 | — | — | — | — | 0 | — | — | — | 1 | 0/480 × | — | × 意外失焦 |
| terra3/appkit-alias | 1/ax → 1/fallback → 2/ax | 1 | 5, 3 | 154 | 3975 | 238 | 2 | — | 0 | 0 | 0 | — | PASS/PASS | ✓ 业务通过 |
| terra3/swiftui-m5 | 2/ax | 1 | — | 160 | 1509 | 217 | 1 | — | 0 | 0 | 1 | 109/480 × | — | × 意外失焦 |
| terra3/electron-m5 | 2/ax → 2/ax | 2 | — | 186, 89 | 1809, 3306 | 142, 146 | 2 | — | 0 | 0 | 0 | 480/480 ✓ | PASS/PASS | × 覆盖不足 |
