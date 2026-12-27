# 机器准备与旧版预实验

正式代跑请使用[两阶段实验手册](STUDY.md)。这里第 1、2 节说明基础环境，第 3 至 6 节保留旧版一体式命令，第 7 节列出 Linux 测量依赖。

本目录以 [实验计划](../docs/experiment-plan.md) 为准。请记录本次使用的 `git rev-parse HEAD`。依赖清单、任务 ID 和校验值随代码分发。虚拟机、凭据、轨迹、真实答卷和私有真值保留在本机。不要把 `runs/` 整体加入 Git。

## 1. 准备机器

建议先用 Ubuntu 24.04 x86_64 或启用了嵌套虚拟化的 WSL2。串行建议 8 核、16 GiB 内存，至少留出 60 GiB 安装和临时空间。保留 21 个含内存的快照时建议另留 150 GiB 以上，实际按单题测量。WSL 的 Linux 虚拟磁盘和 Windows 输出目录可能共用同一个物理盘。远程 API 不要求本地 GPU。原生 Windows、macOS 不能直接执行这套 KVM 脚本。

在 Ubuntu Bash 中运行：

```bash
sudo apt-get update
sudo apt-get install -y git make curl unzip build-essential pkg-config qemu-system-x86 qemu-utils python3 ca-certificates libgl1 libglib2.0-0
test -r /dev/kvm && test -w /dev/kvm && echo KVM_OK
```

没有设备时在宿主机开启虚拟化并确认云实例允许嵌套虚拟化。只有权限不足时用 `sudo usermod -aG kvm "$USER"`，重新登录。不要用 sudo 跑实验。用 [Node](https://nodejs.org/)、[rustup](https://rustup.rs/) 和 [uv](https://docs.astral.sh/uv/) 安装工具，确保 Bash 能找到 Linux 的 node、npm、cargo、uv。参考版本为 Node 24.24.0、Cargo 1.100.1、uv 0.12.17、Python 3.12.14、QEMU 8.2.2。npm、Cargo 和 OSWorld Python 依赖分别使用 package-lock.json、Cargo.lock 和上游 uv.lock。

Web 主动验证还需 [ego lite 和配套 ego-browser](https://github.com/citrolabs/ego-lite)。WSL 请将项目克隆到 Windows 可访问目录，如 /mnt/c/work，Windows 也安装 Node ≥22.18，默认在 Program Files/Citro Labs/ego lite/Application 检测 ego。非默认安装可在 .env 设置 EGO_APP 和 EGO_BROWSER，WSL 下使用带引号的 Windows 绝对路径。原生 Linux 使用 Linux 可执行文件，先通过 active_smoke 验收。若没有对应平台的 ego 可执行文件，请使用已验证的 WSL 路径。不要复用个人浏览器配置。

## 2. 安装与验收

在仓库根目录依次执行。make setup 使用专用的 ~/.venvs/osworld-v2 和项目 node_modules。请用独立克隆，避免覆盖其他开发环境。

```bash
make setup
make download
make doctor
make smoke
```

- setup 检出 [OSWorld-V2](https://github.com/xlang-ai/OSWorld-V2) 的 3d778a3c9a34a079316f70df023b166700445792，构建 Linux worker。下载需要 GitHub、npm、crates.io、Python 包源和 Hugging Face 网络权限。
- download 取 osworld-v2.1 的 8 个任务所需资源及 shared，基盘放在 ~/osworld-v2-vm，资源放在 ~/osworld-v2-assets。可重复运行。zip 下载中断可续传。若已下载的 zip 损坏，先将其改名再重试。已有基盘不会被覆盖。make verify 按本次参考环境的 SHA-256 核对镜像、8 份任务定义和 377 个资源文件。出现漂移先比对来源和版本，不要直接更新校验值。
- doctor 只检查本地环境。make test 运行 Python、Node 和合成 RSI 测试。smoke 依次测试 GTK 与 Web 主动操作、Chrome 会话保存与重启、001 三臂。模型请求只发往本地 stub。主动操作样例预期 FAIL，重载两次都应 PASS，三臂应分别显示 graded 且终态判断均为 UNKNOWN。看进程退出码判断是否通过。官方等待、快照写入和内存交换可能耗时数分钟。
- 试跑输出在 runs/osworld-v2/smoke-随机串。把终端打印的完整路径作为 OUT，可直接测试第 4 节。试跑不代表真实模型效果。

## 3. RQ1 与反馈消融

只加载自己创建的 .env，它是 Bash 文件。复制后编辑，禁止把密钥写进 URL、命令行或 Git。网关需支持 OpenAI 兼容 chat/completions、多图、结构化输出和 Solver 的 reasoning_effort。仅接受 HTTPS 或回环 HTTP。WSL 的 127.0.0.1 必须能访问网关。模型会收到任务内容和截图，使用获准的数据与服务。

```bash
cp -n .env.example .env
# 编辑 PICIDAE_ENDPOINT、PICIDAE_MODEL、可选 AGENT_API_KEY 和独立判定模型
make doctor
make rq1 LIMIT=1 OUT=runs/osworld-v2/model-check
make validate OUT=runs/osworld-v2/model-check
export OUT=runs/osworld-v2/main-01
make rq1
# 中断后才运行 make resume，保留同一 OUT、代码、模型、机器、参数和基盘
```

第一条 rq1 就会产生费用。先在提供方设置配额。默认 [pilot.json](pilot.json) 固定 001、002、003、004、010、034、045，按顺序执行无验证、自验证和 Picidae 三臂。每臂一份新 overlay，共 21 次求解，最多 1260 个 Solver 回合，验证和审计调用另计。REASONING=high、STEPS=60。默认不录像。预算按 PromptAgent 回合计，修正共用剩余回合。完整协议见 [Runner 文档](../evals/osworld-v2/README.md)。047 曾卡在 WineHQ 安装，修复后用 SUBSET=reproduce/with-047.json 和新 OUT 做八题实验。旧的 10/19/30 题清单未包含在八题资源保证内。未核定为 flawed 的任务不要标成已确认缺陷。

- Exp-1a 用 `make rq1 FEEDBACK=verdict OUT=runs/osworld-v2/verdict-01`。与默认 full 保持模型、预算、任务相同。要固定程序，两个目录都传 PROGRAMS=/绝对路径，目录内每题一份 001.json 等。默认 R0 仅在同一题的终态审计间复用。
- Exp-1c 改 .env 的 PICIDAE_MODEL、PICIDAE_VERIFIER_MODEL 或 PICIDAE_AUDIT_MODEL，每次用新 OUT。空值回落到前一个模型。旧命令默认用 OSWorld PromptAgent。Codex、Kimi 和 MiniMax 的 CLI 适配请使用两阶段手册中的 PROFILES。
- Exp-1d 默认 ABLATION=1。交付后先捕获无交互证据，主动 Picidae 在临时快照上运行并回滚。被动 Picidae 在证据副本上使用同一程序，独立 Judge 只看意图、终态截图和截断的观察文本。缺少交互证据时可能 UNKNOWN。三者均在评分前完成，不反馈 Solver。被动组与独立 Judge 没有运行中的 VM，动态时钟或外部服务可能造成差异。ABLATION=0 可关闭两项额外判定。
- 默认 RETAIN=1，保存每个 attempt 的 final.qcow2，含交付瞬间内存与磁盘内部快照。仅在原机器、原基盘路径和兼容 QEMU、CPU 下使用。保留的 overlay 还包含后续评分写入，恢复时显式加载 picidae-final。执行 `make restore ATTEMPT=绝对路径`，指向包含 final.qcow2 的目录，复制到临时盘复验，结果写入 recheck-*。会调用模型。外部服务、已过期凭据和网络连接不保证恢复。RETAIN=0 可节省磁盘，会失去事后主动复验能力。
- 遇到 429、断网或断电，检查各臂 result.json，恢复额度后用同参数 make resume。已 graded 的记录即使验证不完整也不会被覆盖，此时请保留失败记录，用新 OUT 重跑整个配对。不要并行写同一个 OUT。

## 4. 校验、统计与回传

```bash
make report                 # 允许缺失，列出失败项
make validate               # 不完整时非零退出
make export                 # 完整时生成 summary.zip
# 有外部 benchmark 真值时，先 export GT=/绝对路径/references.json 再执行上述命令
```

GT 是 JSON 数组，每行如 `{"task":"001","arm":"B0_no_verifier","attempt":"实际ID","ground_truth":"FAIL"}`，ID 从该臂 result.json 取。只接受 benchmark 对该答卷声明的 PASS/FAIL。重复、冲突或未匹配会停止。所有命令重新计算结果，请在同一 shell 保持 GT。数字分数、模型判定和参考文件本身都不能替代独立真值。

summary.zip 只包含 manifest.json、逐答卷 answers.csv 和 metrics.csv。记录配置、各臂完成率所需计数、官方均分、真值覆盖、假通过与假拒绝数、UNKNOWN 和有明确判定的准确率。真实成功率用 passed_truth / labeled，labeled 为零时不可计算。请求计数、回合、耗时和网关返回的 Solver token 可用于对账，金额需按供应商实际账单计算。缺失用空值。上传前检查模型别名和任务 ID。原始 outcomes.json、private-index.json、截图、日志、视频、浏览器会话、模型输出和 qcow2 均不属于公开包。历史 BLE 轨迹若没有分发权或独立标签，仅报告缺失。legacy.py 只用于已有历史结果的机器。

## 5. Exp-1b，SWE 候选补丁

先看 [冻结仓库与父提交](../evals/ble-real-swe/tasks.json)。在独立、无个人凭据的工作区执行第三方代码。安装兼容的 Chromium 和各目标仓库需要的运行时。以下是九题校准与单份答卷评分流程。

```bash
node evals/ble-real-swe/fetch-assets.mjs
node evals/ble-real-swe/ble-c3-patches.mjs
node evals/ble-real-swe/verify-calibration.mjs
D=runs/ble-real-swe/trial-01
T=swe_nodebb_f48ed365
A=B0_no_verifier
node evals/ble-real-swe/run-p0.mjs prepare --run-dir "$D" --tasks "$T" --backend playwright
# 在 "$D/$T/$A/workspace" 应用对应候选补丁或让指定 Solver 作答，再评分
node evals/ble-real-swe/run-p0.mjs grade --run-dir "$D" --task "$T" --arm "$A" --round 1
node evals/ble-real-swe/run-p0.mjs summarize --run-dir "$D"
```

其余臂分别使用 B1_coupled_self_verify、Picidae_patch_blind。每份答卷单独保存补丁和轮次。校准构造的反例与上游真实轨迹分开，仓库内等价断言的结果须与官方容器评分分开报告。prepare 不会自动生成真实三臂答卷。

## 6. RQ2，反例迭代

先运行 `node --test reproduce/rsi.test.mjs`，合成数据只用于流程验证。正式实验按任务冻结 R0 和划分，在查看误判之前固定 assignment.json，保证来源独立，样本不跨组。先完成第 4 节有真值的 report。每条记录指定 run、task、arm、attempt、split 和 benchmark 来源，例如：

```json
[{"run":"runs/osworld-v2/main-01","task":"001","arm":"B0_no_verifier","attempt":"替换为实际ID","split":"dev","source":"替换为答卷真值出处"}]
```

至少提供 dev 和 holdout 两组不同答卷。transfer 可选。没有独立真值时停止，不用官方数值分数填充。每题只接受同一个 R0。

```bash
python3 reproduce/prepare_rsi.py runs/assignment.json runs/rsi-data
make rq2 DATASET=runs/rsi-data OUT=runs/rsi-model-01
```

第二条命令使用 .env 中的 PICIDAE_MODEL。两种方法各两轮，每轮最多一次修订提案。无开发错误则 RSI 跳过调用，拒绝回归时沿用上一版。self 只看到意图和上一版程序。协议和程序保存在 OUT，scores.json 记录各轮逐条结果。固定 facts 的回放仅对可由已采集事实判定的条件有效，缺视觉证据时记 UNKNOWN。换模型时换 OUT。跨任务需另建数据集，禁止把不同任务的 R0 混用。真实划分由可获得的独立标签决定，仓库未附带虚构标签。

## 7. RQ3，Linux 并发与其他平台

```bash
sudo apt-get install -y xvfb xauth openbox xdotool dbus-x11 at-spi2-core gir1.2-atspi-2.0 gir1.2-gtk-3.0 python3-gi python3-pil python3-xlib
npm ci --ignore-scripts
make rq3 TRIALS=8 RQ3_OUT=runs/linux-parallel-01
```

TRIALS 为 8 的正整数。每种场景分别以 1、2、4、8 路运行相同工作量。每次使用新 Xvfb、D-Bus、HOME 和随机标题，包含 GTK 语义操作和 Canvas 视觉回退。trials.jsonl 记录单次结果，summary.json 记录 P50/P95、通过吞吐量、焦点丢失、其他任务标记串入和缺失标记。计时包含会话启动，非 VM 吞吐量。先检查 errors 与 missingTitle，再解读通过率。多次重复使用新目录。原先的串行 Python/Rust 和全局点击对照见 [测量协议](../evals/cu-perf/methods.md)。

correctState 只统计两项业务检查都正确且标题属于本会话的记录。typingOverlap 统计前台输入在操作前已开始且在操作结束时尚未完成的次数。passed 还要求输入重叠、焦点稳定、路由及重试次数符合协议。机器负载高时业务状态正确也可能不满足时间要求，请保留所有失败记录。peakWorkerRssKb 是单进程峰值。Canvas 发送事件后最多等两秒读取预览结果，等待时长记录为 previewWaitMs，超时仍按实际内容评分。

其他平台先在各自系统执行 npm ci、npm run native:build 和 npm run native:test。Windows 需要带 tkinter 的 python.exe，使用独立桌面运行 `node evals/cu/win32.mjs --scenario win-tiered`，它会更新 results/cu/win32-tiered.json，请在单独克隆运行。按 [macOS 权限说明](../docs/macos-adapter.md)、[原生执行器](../crates/picidae-native/README.md)、[Web 复现](../evals/ego/README.md) 单独验收。Linux 的 Xvfb 数值不可作为 Windows、macOS 或 Web 的并发数据。
