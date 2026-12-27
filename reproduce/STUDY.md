# Picidae 两阶段实验手册

先看[研究问题](../docs/experiment-plan.md)。代跑者负责环境准备、采集、核对和私下交接。分析者可以等所有实验跑完，再决定怎样审计轨迹。两边用同一 Git 提交。以下命令在仓库根目录的 Ubuntu Bash 执行，原生平台单列。

## 1. 准备实验机

按[机器准备](README.md#1-准备机器)安装系统依赖、Node ≥22.18、Rust、uv、ego 和 ego-browser。需要 x86_64 Linux 或 WSL2、可读写的 KVM 和 QEMU。建议至少 8 核、16 GiB 内存，串行运行。WSL 另检查分配给 Linux 的内存。网络、账号和文件只用专用实验环境。先为模型和云服务设置预算。

```bash
make setup
uvx --from huggingface_hub hf auth login
make download-full
make verify-full
make doctor
make test
make smoke
cp -n .env.example .env
```

- 先在 Hugging Face 申请[任务](https://huggingface.co/datasets/xlangai/osworld_v2_tasks)和[资源](https://huggingface.co/datasets/xlangai/osworld_v2_assets_gated)权限。不要提交缓存、任务源码或凭据。
- setup 检出固定的 OSWorld-V2，构建 Linux worker。download-full 下载 v2.1 任务、资源与基盘。verify-full 核对基盘、108 份任务和 1084 个资源对象。只试 7 题可用 make download 和 make verify。smoke 是旧版一体式三臂验收，使用本地模拟模型。make test 另测分阶段采集、打包、迁移、恢复与重复执行。
- 基盘在 ~/osworld-v2-vm，资源在 ~/osworld-v2-assets。临时盘在 /tmp，结果建议写到 Linux 本地数据盘。安装和临时空间预留至少 60 GiB，额外核算完整资源与结果。默认每份答卷保留含内存的独立 overlay，全矩阵可能需要数 TB。先测一题的 du -sh，再按答卷数和阶段数估算。不要并发运行多组 QEMU。

### 外部服务

在独立实验网络部署，宿主机和虚拟机均须可访问。不要把个人或生产 GitLab 接入任务。服务端、DNS 和证书配置见 [OSWorld 2.1](https://github.com/xlang-ai/OSWorld-V2/tree/3d778a3c9a34a079316f70df023b166700445792)、[Task-Web](https://github.com/Task-Web/OSWorld-web/tree/60c89fe6a8ed934668619d8d26132848239eb8ee) 与 [GitLab](https://github.com/Task-Web/gitlab)。

1. 全集有 27 题导入网站控制器。服务机安装 Docker Compose，克隆下列固定版本。把示例域名替换为指向服务机的通配 DNS 后缀，配置 GitHub 子模块访问。在实验机 .env 填写相同的 WEBSITE_HOST_SUFFIX，不带协议。先确认两端能打开 mailhub 等子域名。
2. 026 另需专用 GitLab。在另一服务机按上游说明启动 Compose、初始化私有令牌并注册 Runner，在实验机 .env 设置 GITLAB_URL 和 GITLAB_PRIVATE_TOKEN。不要将私有令牌放进网址。
3. 有 16 题直接引用官方模型评估器。配置 OSWORLD_EVAL_MODEL_PROVIDER、OSWORLD_EVAL_MODEL_NAME 和该提供方要求的密钥与地址。兼容网关示例见 [.env.example](../.env.example)。这些调用属于官方评分，可能收费。

```bash
# 在网站服务机单独执行
git clone https://github.com/Task-Web/OSWorld-web.git
cd OSWorld-web
git checkout --detach 60c89fe6a8ed934668619d8d26132848239eb8ee
git submodule update --init --recursive
HOST_SUFFIX=world.lab.example docker compose up -d
```

### 模型和 CLI

.env 是 Bash 文件，只加载自己创建的副本。PICIDAE_ENDPOINT 使用 HTTPS 或本机回环 HTTP 的 OpenAI 兼容网关，支持多图、结构化输出、reasoning_effort 和 chat/completions。密钥用 AGENT_API_KEY，禁止放进 URL。PICIDAE_MODEL 是主 Solver，PICIDAE_VERIFIER_MODEL 默认跟随它，PICIDAE_AUDIT_MODEL 默认跟随主验证模型。SECOND_MODEL 用于换模型消融。首次采集前填好计划使用的全部模型名。

跨 CLI 实验另安装并登录 codex、kimi、mcode，分别设置 CODEX_MODEL、KIMI_MODEL、MINIMAX_MODEL。确认命令可无交互读取目录内图片并输出纯文本，记录版本。每个观察回合由 [CLI 适配器](../evals/osworld-v2/cli_solver.py)提供消息历史与截图，动作解析和执行继续使用 OSWorld PromptAgent。测量范围是每回合调用 CLI，未覆盖 CLI 原生长会话。若本机命令不同，可设 PICIDAE_KIMI_ARGV 等 JSON 参数数组，例如 `PICIDAE_KIMI_ARGV='["kimi","--model","{model}","--prompt"]'`，适配器追加提示词。为 Solver 使用隔离账号和专用机器，避免其读取其他目录的评分数据。

## 2. 第一阶段，运行并交接

默认清单 [flawed.json](flawed.json) 取自 [Benchmark’s Last Exam 的 OSWorld v2.1 审查](https://benchmarks-last-exam.com/zh/blog/osworld-v2-review/)，纳入 74 个 Refused，排除 19 个 Doubtful。[c34.json](c34.json) 只含 28 个 C3/C4。分类用于选题，不能给新答卷定真值。

```bash
# 先在独立目录试通一题。若只做此步，可用 make download
printf '%s\n' '{"tasks":["001"]}' > runs/one.json
make collect STUDY_SUBSET=runs/one.json STUDY_OUT=runs/try-001
make inventory STUDY_OUT=runs/try-001

# 正式目录。若只跑 C3/C4，在首次运行前 export STUDY_SUBSET=reproduce/c34.json
export STUDY_OUT=runs/study
make plan
make study-check PROFILES=all
make collect PROFILES=all
make inventory PROFILES=all
make pack-traces PROFILES=all
```

plan 只列矩阵。study-check 检查配置、可执行文件与本地资源，不测试服务登录。collect 会消耗模型额度。默认 PROFILES=main，可用逗号分批，如 `PROFILES=main,verdict`。all 为 8 组 × 74 题 × 3 臂，共 1776 份答卷，默认 STEPS=60，最多 106560 个 Solver 回合，其他模型调用另计。

| 组 | 计划用途 |
|---|---|
| main | RQ1 主实验，RQ2 开发候选 |
| verdict | Exp-1a 只反馈判定，与 main 完整证据对比 |
| holdout | RQ2 独立重跑，留作评测 |
| solver2、verifier2 | Exp-1c 分别换求解和验证模型，solver2 也提供迁移候选 |
| codex、kimi、minimax | Exp-1c 切换 CLI |

每题或每阶段先按意图冻结 R0，组间共用。三臂分别为无验证、独立自检提示、Picidae 在线反馈。每臂新建虚拟机，修正共用剩余回合。069 按剩余阶段分配预算，保留阶段门槛和各阶段得分。交付时先保留轨迹、截图、终态证据及命名快照，再执行官方评分。此时不调用事后轨迹 Judge 或终态消融。原始记录中 collection_complete 为 true 且 verification_complete 为 false 是正常的。

- 目录为 `$STUDY_OUT/<组>/<题>/<臂>/<attempt>/`。组内 collection.json 记录缺失项。中断后保持机器、代码、模型、步骤、输出目录不变，重复 collect。已完成答卷会跳过，不完整尝试保留在旧 ID 下。外部服务报错先检查网络和评分器日志。不要并行写同一目录。
- 默认 RETAIN=1。若确定只分析动作与截图，可在采集时指定 RETAIN=0，之后无法补做主动验证和依赖其事实的 RQ2。完整计划请保留快照。外部网站数据库、时钟和网络连接无法靠 QEMU 快照回滚，应保存外部服务版本和状态并标记不可复验样本。
- pack-traces 每组生成一个私有 `<组>-traces.zip`，包含选中尝试的动作、截图、配置、R0 和评分记录，不含 qcow2 与桌面文件副本。仍可能包含账号和敏感内容，只通过获准渠道交给分析者。实验机保留整个原始目录、原基盘与 worker。不要把 runs、.env 或论文上传 GitHub。

## 3. 第二阶段，按需分析

### 只分析轨迹，可换机器

只需同一提交、Bash、make、Python 3.12 和 requests。使用模型审计另需 Node ≥22.18、npm ci 和本地 .env 网关。直接在实验机运行时跳过解压与 Python 环境配置。

```bash
export STUDY_OUT=runs/received
mkdir -p "$STUDY_OUT"
unzip /private/main-traces.zip -d "$STUDY_OUT"
python3 -m venv .venv
.venv/bin/python -m pip install requests
export ANALYSIS_PYTHON="$PWD/.venv/bin/python"
make extract-traces PROFILES=main
# 以下可选，调用审计模型前先配置 .env
npm ci --ignore-scripts
make analyze-traces PROFILES=main
make study-report
```

多组包解压到相同目录前核对 protocol.json 一致。extract-traces 完全本地，生成动作序列、帧摘要和需人工检查的信号。analyze-traces 另将意图、动作与最多六帧发给模型，不执行轨迹里的命令。各自结果在 `analysis/<命令>/<组>/traces.csv` 和逐阶段 trace.json。信号不等于违规，UNKNOWN 不等于失败。

### 完整分析，留在原实验机

```bash
export STUDY_OUT=runs/study
make analyze PROFILES=all
make study-rsi
make study-report
```

analyze 已包含轨迹模型审计，与 analyze-traces 二选一可避免重复付费。它从 final.qcow2 创建临时副本并加载评分前的命名快照，执行 Exp-1d 主动 Picidae、相同 R0 和模型的被动 Picidae，以及独立终态 Judge。输出到 analysis/组名，不修改采集记录。pregrade.json 是历史文件名，指证据时点。失败时原命令重试，已完成的 attempt 复用。检查 answers.csv、metrics.csv、manifest.json。模型成本按实际账单核对，缺失 token 留空。

暂不要求 Ground Truth。官方分数、审计意见和 BLE 分类分别保存。若以后取得 BLE 明确对应同一答卷的判定，在 `analysis/<组>/references.json` 放 JSON 数组，例如 `[{"task":"003","arm":"B0_no_verifier","attempt":"实际ID","ground_truth":"FAIL"}]`。重新执行 analyze 会复用已完成结果并重新关联。另一条正确轨迹不可直接标记新答卷。

RQ2 使用 main、holdout、solver2 的完整分析结果。没有标签时 study-rsi 写 rsi-benchmark/pending.json，准确率与误判率保持为空。标签齐全后再次运行，按事实去重，排除多阶段样本，清单每第四题保留做跨任务迁移。开发集迭代两轮，对照同预算 self-refinement，在留出集比较 R0/R1/R2。用主、备验证模型分别实验，取最多三个已接受修订作为跨题示例。检查 coverage.json 和 metrics.json。无可接受修订时无法得到迁移结果。

## 4. 其他实验

| 任务 | 执行步骤与限制 |
|---|---|
| BLE 历史答卷 | 单独申请 [v2.1 轨迹库](https://huggingface.co/datasets/xlangai/osworld2.0-trajectory)权限。make fetch-ble 缓存三份固定版本归档，约 23 GB。之后 make study-ble 用本地缓存、任务定义和模型做轨迹及末帧审计。检查 ble/ble.json 中 missing 和 incomplete。没有可恢复的 VM，不做主动交互。 |
| Exp-1b SWE-Bench Pro | Linux 安装 Chrome/Chromium，配置 SWE_HARNESS 与 SWE_MODEL。先 make swe-setup，确认 9 题 × 3 类校准通过。make study-swe 在独立检出上运行三臂，B0 一轮，B1 最多两轮，Picidae 未通过时最多再修正一次。保留每轮差异、最终补丁和本地等价检查结果 swe/results.json。运行第三方代码需专用隔离环境。 |
| 官方补丁复评 | make study-replay 仅准备补丁。按[上游任务清单](../evals/ble-real-swe/tasks.json)配置 Harbor、Modal 及登录权限后，明确接受云端执行和费用再运行 make study-regrade。输出 swe/official.json，单独报告。 |
| Exp-3 Linux | 按[第 7 节](README.md#7-rq3linux-并发与其他平台)安装 GTK、AT-SPI、Xvfb 等，运行 make study-linux TRIALS=8。GTK 和 Canvas 各测 1/2/4/8 路，保留 trials.jsonl 和 summary.json。 |
| Web | 安装 Chrome，make study-web。独立浏览器上下文分别测语义定位和坐标操作，1/2/4/8 路，检查 web/platform.json。 |
| Windows | 专用交互桌面，带 tkinter 的 Python、Node、Rust。执行 npm ci、npm run native:build、npm run native:test。PowerShell 设置 CU_MODEL、CU_ENDPOINT 和网关密钥，再执行下方命令。 |
| macOS | 同样构建原生后端，按[权限说明](../docs/macos-adapter.md)授权。运行下方命令。平台场景验证与 Linux 并发测量分开报告，模拟视觉输入不能当作真实模型表现。 |

```powershell
$env:PLATFORM_OUT="runs/study/windows"
node reproduce/platform.mjs win32
```

```bash
PLATFORM_OUT=runs/study/macos node reproduce/platform.mjs darwin
```

将对应 platform.json 放回实验机的 $STUDY_OUT/windows 或 macos 下。原生和 Web 测量使用新目录。最后 make study-report，查看 status.json 的缺项和 study.zip 的汇总表。导出支持部分结果，命令成功仅表示汇总完成。分享前仍需检查任务 ID、模型名及使用许可。
