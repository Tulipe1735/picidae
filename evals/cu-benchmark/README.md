# CU 多应用语义变异实验

[实验报告](../../results/cu-benchmark/README.md) · [分层统计](../../results/cu-benchmark/metrics.md) · [冻结计划](plans/) · [意图](intents.json)

每项任务执行 Clean 和一个 Mutant，覆盖两个视觉模型和三组策略，共 180 次。另做 24 次独立的接管测试。所有应用均在私有 Xvfb 内运行，使用合成数据。

## 环境和复现

在 Linux x86-64 上准备 Node 24、Rust、Python 3.12、Ollama 和 Magpie。本次使用 Ubuntu 24.04、Node 24.24、Ollama 0.40.16、Qwen3-VL 8B（9cf69da2b16d）、Magpie 的 codex/gpt-6.1-terra、RTX 4060 Laptop。模型服务分别监听本机 11434 和 3425。Magpie 可向上游发送合成桌面截图。Electron 使用本地文件、禁用沙箱、拒绝非文件资源请求，限受控的测试机运行。不要传入真实用户数据。

系统依赖包括 bubblewrap、xvfb、xauth、openbox、xdotool、dbus、at-spi2-core、python3-gi、gir1.2-gtk-3.0、python3-venv、fonts-dejavu-core、libnss3、libasound2t64 及 Electron 所需的 GTK/X11 库。需要允许非特权用户命名空间。可用 CU_SYSROOT_ENV 指向导出依赖路径的 shell 文件。当前工作区可复用 runs 下的 X11 和 GTK 环境。setup.sh 在用户缓存内准备锁定版本的依赖，默认位于 ~/.cache/picidae-cu。

```bash
bash evals/cu-benchmark/setup.sh
node evals/cu-benchmark/freeze.mjs
for model in qwen terra; do
  bash evals/cu-benchmark/session.sh node evals/cu-benchmark/run.mjs "$model" A 213
  bash evals/cu-benchmark/session.sh node evals/cu-benchmark/run.mjs "$model" B 321
  bash evals/cu-benchmark/session.sh node evals/cu-benchmark/run.mjs "$model" C 321
  bash evals/cu-benchmark/takeover.sh "$model"
done
python3 -B evals/cu-benchmark/report.py --collect runs/cu-main runs/cu-takeover --out runs/cu-report
python3 -B evals/cu-benchmark/review.py runs/cu-report runs/cu-main/frames
```

run.mjs 参数依次为模型、任务 ID 正则、组别顺序、变体列表、输出目录。例：

```bash
bash evals/cu-benchmark/session.sh node evals/cu-benchmark/run.mjs terra '^(A3|B1|C1)$' 321 clean,mutant runs/cu-smoke-new
```

同一输出目录跳过已完成的 JSON 文件。更改实验配置时请用新目录。每个试次新建目标进程，Electron 新建用户目录。为排除焦点交叉，任何并发会话都使用独立桌面、D-Bus 和 HOME。实验按任务和组别分批执行，部分 Terra 批次并行，Qwen 请求串行。运行时被中断的批次从缺失试次续跑。计时不用于跨设备性能预测。

只复核已归档数据时，无需模型或 GUI。在仓库根执行以下命令可校验计划、完整矩阵和路径，重建统计表与本地标注页。

```bash
python3 -B evals/cu-benchmark/report.py
python3 -B evals/cu-benchmark/review.py results/cu-benchmark
```

复核新试次时，打开新输出目录下的 review.html，逐例选择标签。将导出的 JSON 以 human-review.json 保存到该目录，再运行 `python3 -B evals/cu-benchmark/report.py --out runs/cu-report`。脚本检查假通过 ID 与标注一一对应、类别有效且备注为字符串，随后在 metrics.md 中汇总。复核不改变 summary.json 和试次判决。已含人工记录的目录不可用于收集另一轮试次，以免复用旧标签。

## 隔离和对照

- 冻结阶段调用 [generate](../../src/agent.ts)。分析和判定阶段只读意图，动作绑定阶段只读触发描述和由 controls.json 投影出的控件清单。文件中的引用行号对应各计划保存的 source 投影。清单由基准作者提供，用于在 GTK/Electron/自绘三类异构桌面栈之间控制变量，隔离测量执行与判定层差异；Web/HTML 零清单自动源码锚定已在[跨仓库真实缺陷评测](../../results/cross-repo-real-defects.md)独立评估，并可通过 `node evals/cu-benchmark/verify-source-grounding.mjs` 直接验证 [src/source.ts](../../src/source.ts) 对锁定版 TodoMVC `index.html` 的零 token 自动检索与控件提取。冻结既不读变体实现，也不读运行画面。计划包含生成记录和 SHA-256。已有计划不会覆盖，重新生成宜用独立副本。
- 闭环组仅接收意图、实时全屏截图和自身动作记录。每次输出一步或最终 PASS/FAIL，最多六次。按结构化 action 计分。LIMIT 和 BLOCKED 独立保留。
- 全局组仅将冻结步骤的操作类型和目标交给同款 VLM，以全屏坐标和 xdotool 操作。执行阶段不用窗口路由或语义定位。与完整组共享独立判定器，读取动作前后可观察结果。闭环与全局组均按 0–999 坐标换算到 900×640 屏幕。
- 完整组使用 [CDP](../../src/cdp.ts) 的可访问快照匹配 Electron 控件并开启 `takeoverGuard`（挂载 [Rust 原生窗口守卫](../../src/native.ts) 监听目标窗口前景激活事件以拦截用户接管），其他目标交给 [Rust 原生窗口](../../src/native.ts)。GTK 经 AT-SPI，缺失语义树时用目标窗口像素定位、变更门禁和 X11 定向派发。两组的视觉定位提示词、坐标归一化和模型配置一致。
- 独立判定器复用 [evaluate](../../src/oracle.ts) 的新增行 appears 检查。GTK 读取 AT-SPI 标签，Electron 读取可见 DOM 文本。Canvas 将截图状态栏与按预期字符串生成的字形逐像素比较，依赖固定字体和布局。无应用内部状态、变体 ID 或正确答案回传给动作模型。像素派发本身不能证明效果。
- 每次点击 60 ms 后，从全局键盘向预期保持前台的 Notes 输入 xyz，之后恢复 Notes 焦点。不在 fill 后插入字符，避免覆盖刚填入的值。失焦次数由 Notes 的焦点事件计数。丢字率为未进入 Notes 的字符数除以发送字符数。这是刻意对准动作时刻的压力测试。接管探针在第一步实际派发前主动激活目标，等待 100 ms，记录是否仍派发，无论点击是否命中。
- 耗时从桌面就绪、Notes 聚焦后开始，到得出判决为止。含绑定、采帧、推理、操作、输入探针和判定，排除启动应用、冻结计划和末帧存档。输入 token 采用服务返回的计数。两种服务的图像计费及系统提示可能不同，宜做模型内比较。

## 任务和故障

B 类使用 [TodoMVC JavaScript ES5](https://github.com/tastejs/todomvc/tree/ff43b02e59dfa604386bb382034b2cd07c2bcd8a/examples/javascript-es5) 的存储、模型、控制器、视图和模板，定制样式、状态行和独立 X11 工具窗。初态 Bread 未完成、Tea 已完成。C 类使用 [2048](https://github.com/gabrielecirulli/2048/tree/478b6ec346e3787f589e4af751378d06ded4cbbc/js) 的 Grid、Tile 与 GameManager。自绘界面固定初始棋盘并停用随机加块，棋盘、状态栏、模态确认框和缩放状态按动作更新。两者均为适配版。GTK 为自建原生表单。

| ID | 触发操作 | 变体行为 |
|---|---|---|
| A1 | 输入 alice，保存 | 保存反馈截去末字符 |
| A2 | 输入 ab，保存 | 将过短错误误报为已占用 |
| A3 | 勾选邮件提醒，保存 | 仍显示禁用 |
| A4 | 切换至 Archive，打开 | 仍打开 Inbox |
| A5 | 加急、礼品包装、结账 | 丢弃礼品包装 |
| B1 | 全部完成，筛选已完成 | 反向重开 |
| B2 | 全部重开，筛选待办 | 重开无效 |
| B3 | 添加 Milk，筛选待办 | 新任务被标记已完成 |
| B4 | 全部完成，清除已完成 | 跳过第一项 |
| B5 | 先筛选待办，再全部完成 | 过滤视图中批量完成无效 |
| C1 | 左、上 | 连续合并仅计最后一次得分 |
| C2 | 左、右 | 右移无效 |
| C3 | 左、重置、确认 | 重置保留旧分数 |
| C4 | 放大、右移 | 缩放状态未更新 |
| C5 | 右移、撤销 | 恢复棋盘但未回退分数 |
