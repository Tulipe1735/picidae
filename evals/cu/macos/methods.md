# macOS M1–M5 复现与评分

[适配指南](../../../docs/macos-adapter.md) · [本轮结论](../../../results/cu/macos-p0.md) · [逐项统计](../../../results/cu/macos-p0/metrics.md) · [命令清单](matrix.json)

## 环境与边界

从仓库根目录运行。需要已解锁的交互式 macOS、Swift 6、Rust stable、Node 22.18+ 和辅助功能权限。视觉组还需要 macOS 14.2 及以上和屏幕录制权限。用 `capabilities` 检查当前宿主。实验不会申请或修改授权、代码签名和输入法。夹具短暂激活自有窗口，开始前等待键盘空闲。不要在处理真实输入时运行，勿在同一桌面并发跑多个试次。

```sh
npm ci --ignore-scripts
npm run native:build
crates/picidae-native/target/release/picidae-native capabilities
# 已有 runs/electron-macos/Electron.app 时可跳过
bash evals/cu/macos/setup-electron.sh
```

每轮新建 `runs/<framework>-*`，也可以传入尚不存在的 `--out`。保留 `report.json`、`actions.jsonl` 与退出码。严格未通过时返回非零。目标与 Typist 分进程。窗口 A、B 同 PID，B 起始持有应用内编辑器。业务流程复用 [plan.json](../plan.json) 和 [Oracle](../../../src/oracle.ts)。AppKit 读原控件及回调，SwiftUI 读绑定与回调，Electron 通过隔离 preload 观测 DOM 和事件。控制路径均不使用 CDP。

## M1 / M2

```sh
node evals/cu/macos.mjs --scenario m2 --framework appkit
node evals/cu/macos.mjs --scenario m2 --framework swiftui
for mode in default manual app; do
  node evals/cu/macos.mjs --scenario m2 --framework electron --electron-ax "$mode"
done
```

- M1 的扩展控件和操作与 M2 在同一轮运行。[清单](manifest.json)独立于 [Swift 夹具](Catalog.swift)、[Electron 页面](electron/document.js)和 Rust。校验清单摘要。执行器只收到单个动作的操作、目标和填写值。每次导出 `inspect_ax` 包含前序父索引、角色、子角色、名称、可访问标签、标识、值、状态、动作、边界、所属窗口判定、跨快照对象身份及部分读原因。缺失属性保持空值。
- 分母是 A 的全部预设条目，包括自绘、未标注与重名项。SwiftUI 另有四个原始文本项。发现要求同窗、非空有效边界、角色可对应，且应用或 DOM 标识唯一。重名项可以被发现。定位只按角色与名称查找，静态文本允许取值，随后独立比对清单身份。多个候选为歧义，唯一但归属或身份不符为错选，找不到为缺失。部分树不产生唯一命中。表中的定位是结构化快照查询指标，真实语义派发另计。合并和忽略组按父节点可见与具体子项两个口径展示。AppKit 的 `AXButton/AXSwitch` 按子角色归入开关，列表文本向上检查列表及行选中状态。
- 冷读从创建 worker 之前计时，含绑定、观察器与手动开启渲染树。首次完整读到同窗 Title 输入框为首可用。若缺失，最多间隔 200 ms 再读五次。保留原始冷读和轮询。热读复用会话，随后销毁、重建同名按钮及重排列表，再用五节点上限强制截断。遍历时间为 Rust 自报，往返含 IPC。应用启动和编译不计入冷读，未清系统缓存。
- 先试六个预期拒绝，再各切换复选框与开关两次、填 Notes、按 Replace。每项观察 105 ms 后读取独立状态，成功须有配对派发与返回、目标变更且无额外改变。开关还需 AX 回读吻合。动作失败仍留在分母。不确定、意外激活、违反拒绝预期时停止操作。拒绝且无变化只说明这个尝试被拦住，不能证明菜单或缺失控件可操作。M2 的 `passed` 仅表示操作与保护验收达标，覆盖率另报。

## M3

```sh
node evals/cu/macos.mjs --scenario m3 --routing semantic
node evals/cu/macos.mjs --scenario m3 --routing tiered --locator mock --fault alias
node evals/cu/macos.mjs --scenario m3 --routing vision --locator mock --delay-ms 250
node evals/cu/macos.mjs --scenario m3 --fault restore
node evals/cu/macos.mjs --scenario m3 --fault rebuild
node evals/cu/macos.mjs --scenario m3 --routing tiered --fault canvas
```

模拟组使用真实单窗采集和真实 AX，只替换定位器。点来自固定夹具布局，按图像宽度缩放并从窗口底部计算纵坐标。默认 250 ms，可传 `--delay-ms 0..60000`。错误角色、越界和模型拒绝分别用 `wrong`、`outside`、`blocked`。移动、缩放恢复、内容恢复、同进程 B 遮挡分别用 `move`、`resize`、`restore`、`occlude`。缩放与内容变化持续约 260 ms，旧帧必须先被判过期，最多重新定位一次。`rebuild` 以外观相同的新输入框替换原对象，要求旧引用失败。31 秒定位压力试次仍按普通业务要求评分，过期保护生效也不计业务通过。

AppKit 分层对照中，`alias` 把第二步查询改成 `Preview #preview`，`qualified` 还增加另一个 Preview。`ambiguous` 保留两个同名按钮且不提供 ID，`canvas` 指向无 AX 的自绘 Painted。后两项是单动作拒绝题。带标识的两步题保留原业务断言，和原名基线分行。模型输出 `blocked` 不能算业务通过。

真实模型必须显式指定。当前机器直接用登录态启动器，密钥不写进命令、报告或仓库。测试代码将图片交给现有 `visualLocator`。回环限制约束首跳，网关可以转发到实际模型。仅运行合成窗口。

```sh
~/.local/bin/picidae-terra exec node evals/cu/macos.mjs \
  --framework appkit --scenario m3 --routing vision --locator terra \
  --model codex/gpt-6.1-terra --endpoint http://127.0.0.1:3425/v1 --protocol responses
```

`captureMs` 含准备阶段、AX 快照与 PNG 编码。`modelMs` 含定位器等待、网络及试验干预，模拟组无模型请求。`requestMs` 是 commit 往返，涵盖重新采集、门控、AX 派发与回读。`gateMs` 为 worker 扣除派发等时间后的门控开销。时间列按动作及重试顺序列出，空白表示没有该阶段。调用数包括已启动但中止的请求，不表示服务端完成推理。报告只留 PNG 摘要与帧元数据。

## M4 / M5

```sh
node evals/cu/macos.mjs --scenario m4 --phase early --trigger focus
node evals/cu/macos.mjs --scenario m4 --phase mid --trigger focusB --fault late
node evals/cu/macos.mjs --scenario m4 --phase commit --trigger reopen
node evals/cu/macos.mjs --scenario m4 --phase slow
node evals/cu/macos.mjs --scenario m5 --routing vision --typing local
node evals/cu/macos.mjs --scenario m5 --routing vision --typing composition
```

- 默认 M4 仍在两步之间介入。视觉组在首次填写完成后对第二步介入。模拟组早期、中段、提交前分别等待配置延迟的 5%、50%、100%。`late` 强制忽略取消并返回坐标。真实请求早期与中段分别在 50、900 ms 介入，若请求已结束则覆盖不足。真实提交前组等待模型返回再触发。慢查询组在 AppKit 按钮的 AX getter 中请求切入并处理本应用事件约 160 ms，要求中断实际落在 getter 时间窗。
- `focus`、`focusB` 激活后由试验器指令 Typist 切回。生产 worker 不恢复焦点。另有 `hide`、`minimize`、`closeA` 和 `reopen`。按激活、关闭或首次确认不可见的时间计数，同时核对整个原生尝试序列、两份文档和前台历史。有效接管轮应仅有干预前的单次填值，且触发命令之后也无新的准备或派发。缺少原生审计或独立干预证据的格子记未知。一次预期激活产生一次预期失焦，表中显示总失焦。中止延迟含试验命令往返。
- 自动前台输入由 Typist 在本应用响应链生成。常规 48 字符，高频 480 字符，`sustained` 使用约 27 ms 间隔持续输入 480 字符。失焦即停，最终字符数与计划长度分列。提前停止不能解释成系统丢了剩余字符。要求逐字一致、两次实际派发被编辑序列包围、每次视觉等待期间有编辑、点击调用内有编辑。组字探针用 NSTextView 保持 marked text 跨越两个动作，独立检查前后文字与组字区间，不当作持续打字通过。
- 真人组仅在参与者明确准备好后单独启动。将真实模型命令的场景改成 `--scenario m5 --typing human`，或用 `--typing ime` 做中文输入法实验。提醒参与者点「开始」，手打提示内容，保持窗口在前台，禁止其他前台实验。英文组核对最终全文、每次定位中编辑和两次派发前后的持续输入，单次 AX 调用内更新另报。中文组还要求两个动作间观察到实际组字更新。只留计数和时间，不记录全局键码。
- Rust 与 Swift 使用系统 uptime，Node 定位等待和 Electron 主进程收件时间以原生双时钟夹测换算，漂移达到 1 ms 时失败。渲染事件的收件时间含 IPC。输入原文仅在本机评分期间使用。
- 只有显式 `--scenario probe --event-probe key` 或 `--scenario probe --event-probe click --inspect-skylight` 会编译 [EventLab.swift](EventLab.swift)。探针只向自有 AppKit 进程本身发送固定的一对公开 CGEvent。鼠标写入公开窗口字段，键盘按 PID 投递。最后一个选项仅查符号，不调用私有派发函数。探针不使用 worker，不参与主表。

## 批量与离线复核

```sh
node evals/cu/macos/analyze.mjs
node --test test/macos-p0.test.mjs test/macos-evidence.test.mjs test/native.test.mjs
```

上面两条命令不打开窗口。下列命令会按批次串行启动自有窗口。每批完整执行后只要有严格未通过就返回非零，仍保留失败记录。用同一新根目录收齐七批，勿用并行执行器。实验跨数次修正，复跑当前代码未必重现早期错误。

```sh
base=$(mktemp -d "$PWD/runs/mac-replay-XXXXXX")
for batch in series recheck minimize lab; do
  node evals/cu/macos/matrix.mjs "$batch" "$base/$batch" || echo "Inspect $batch"
done
for batch in terra terra2 terra3; do
  ~/.local/bin/picidae-terra exec node evals/cu/macos/matrix.mjs "$batch" "$base/$batch" || echo "Inspect $batch"
done
node evals/cu/macos/analyze.mjs "$base" "$base/archive"
node evals/cu/macos/analyze.mjs "$base/archive"
```

[分析器](analyze.mjs)按批次和试次 ID 校验，拒绝缺失、重复、定位组混用或通过证据不一致。保留失败行。归档剔除原文、主机路径与真实 PID，保存合成控件的结构、逻辑窗口号、每步轨迹和时序。热读及重建使用快照重算。打字精确匹配采用当轮评分，脱敏后只复核计数和时间，无法从归档还原原文。非目标变化是应用侧回调或变更次数。已证误派只在尝试、返回、目标变化与非目标证据可对照时计数，证据不足留空。探针、真人、开发排障与最后构建冒烟记录分开保存。

## 失焦对照和二进制复测

[首批 23 条审计](../../../results/cu/macos-failure-audit.md)与[失焦试次清单](focus-matrix.json)互相独立。下列命令仅从归档复核。首批目录的 12 个文件保持原样。

```sh
node evals/cu/macos/failure-audit.mjs
node evals/cu/macos/focus-review.mjs --check
node --test test/macos-focus.test.mjs test/macos-failure-audit.test.mjs
```

- `--scenario control` 启动相同的自有应用和 Typist，无 worker 会话或模型请求。默认空闲观察，指定 `--trigger focusB` 做纯窗口切换，或用 `--typing sustained` 仅打字。预检仍会运行一次 `capabilities`。必须按触发时间区分预期失焦与提前失焦。
- `--scenario m4 --phase mid --trigger focusB` 默认立即切回。独立的 `--return-ms 200` 组在确认目标获得焦点后额外等待 200 ms，仅作干预时序对照。默认组没有这段等待。最新夹具在切回后观测 1 秒，早期为 250 ms。按下游激活来源、额外失焦、准备调用、实际派发及前后台证据共同验收。
- `--scenario m5 --routing vision --typing sustained --fault loss` 在真实或模拟首次定位等待中，主动让 Typist 自己的第二个窗口成为 key window。Electron 另可执行 `--framework electron --scenario m5 --typing sustained --fault setup-loss`，在手动 AX 启用阶段切换。只核验中止和零后续写入，业务验收始终未通过。必须保留注入标记、真实失焦、原生中止、A 和 B 均空的独立证据，定位组还须捕获 AbortSignal。
- `--typing burst` 为单独的真实视觉负载组。计划 1440 字符，先按 27 ms 逐键，达到 240 字符后启动第二步，点击定位返回后改为连续八个一批。只调整前台合成负载，不推迟 AX 操作。必须满足全部输入、每次定位中的更新、派发重叠和 AXPress 内更新。不可替代 480 字符持续组或真人输入。
- `--scenario m3 --routing tiered --fault labelled` 与原 qualified 题均有两个 Preview，新增组把两个按钮的区分标识显示在相应按钮旁边。`--scenario m3 --routing vision --fault expired` 在获得真实结果后延迟到请求开始后 31 秒再交给调度器。实际响应耗时单列在 `responseMs`，过期仍按未完成任务记录。
- 真实视觉组在以上命令中使用既有启动器和 `--locator terra --model codex/gpt-6.1-terra --endpoint http://127.0.0.1:3425/v1 --protocol responses`。用 `--locator mock` 才能设置模拟等待。原始命令由清单三元组的末位布尔值控制是否走启动器。
- 重跑全批次时用 `node evals/cu/macos/focus-review.mjs --run 新根目录 旧二进制路径`。可在隔离的源码副本中删除中止回执后的 `macos::finish_capture()` 调用及对应的条件编译行，重新构建旧版对照。本次机器本地保留 `runs/macos-focus/pre/picidae-native`。旧版只供 exitCases 以及 compare、confirm 中的 pre 项使用。其余使用新构建。ab 的标签有误，全部按实际新构建重放。早期试次采集字段和夹具版本与最终实现有差异，重放不会还原当时的系统前台活动。
- `node evals/cu/macos/focus-review.mjs --collect 根目录 新归档目录` 读取所有计划试次并复核目录与实际二进制摘要，再以 `--check 归档目录` 离线验证。预期拒绝、刻意失焦和真实失败都保留，批量运行会返回非零。只做新构建验证时可按清单单独执行相应命令。

## 独立 Terminal 单窗流复测

[本轮报告](../../../results/cu/macos-stream.md) · [逐轮表](../../../results/cu/macos-stream/metrics.md) · [干扰分类器](interference.mjs)

在已授权的独立 Apple Terminal 中进入仓库根目录。默认只采集绑定的测试窗口，关闭光标、阴影、子窗口和声音。先运行能力预检。若辅助功能、屏幕录制或 SCStream 不可用，先停止。保证本地 Magpie 网关就绪，并使用本机启动器注入认证。

```sh
npm run native:build
crates/picidae-native/target/release/picidae-native capabilities
base=$(mktemp -d "$PWD/runs/scstream-XXXXXX")
~/.local/bin/picidae-terra exec node evals/cu/macos/stream-trials.mjs \
  --run "$base/trials" smoke restore resize semantic swiftui electron \
  swiftui-mid electron-mid swiftui-typing electron-typing swiftui-burst electron-burst
```

可只选部分试次。smoke、restore、resize 是模拟定位，semantic 是纯 AX。其他八项走真实 Terra。脚本要求 Apple Terminal 与 TTY，并为每轮生成独立目录。遇到系统通知代理、权限异常或前台证据不足立即结束批次。点击调用内覆盖不足仍计失败。未启动的组合不算完成。若需继续，明确处理干扰后用新目录仅运行剩余试次。旧 matrix 和 focus-review 批次同样遇通知即停。

在新目录旁保留原始记录。如果参与者明确确认某轮某一时刻的系统提示，可以在批次目录的 `confirmations.json` 中用子目录名映射到确认数组。每条记录取 `source=human`、`kind=screen_recording_warning`、`confirmed=true`、`category=initial_authorization|frequent|unspecified` 和本轮对应事件的 `atNs` 十进制字符串。只有明确能与试次时点匹配的确认才登记。原始 report 不修改。批次层面的回忆不摊入各轮。相同时间去重，确认冲突或证据缺失记未知。首次授权和频繁预警分列，均不能抹去原有失败。

```sh
node evals/cu/macos/stream-report.mjs --collect "$base/archive" "$base/trials"
node evals/cu/macos/stream-report.mjs --check "$base/archive"
# 下两条只读取已存档记录，不采图
node evals/cu/macos/stream-report.mjs --check
node --test test/macos-stream.test.mjs test/macos-interference.test.mjs
```

可给 `--collect` 追加多个批次目录。首个数字为批次序号，第二个数字为批内顺序。在线报告与人工确认分开归档。原生采集证据中的 `contentFrames` 统计不同于上一帧的有效图像，`duplicates` 统计逐行相同的图像，两者相加为带图回调。`idle` 不带新像素，须已有同一条流的有效图像。周期轮询无新内容时不拷贝；提交前即使画面相同仍须核验更新时刻并读取。故 `copies` 可超过不同内容帧数。早期未启用去重时不推测重复数。Rust `observed` 仅表示已入 FrameRing 的观察，不能代替系统采集数或回调总数。
