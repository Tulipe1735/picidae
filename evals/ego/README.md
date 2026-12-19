# ego-browser 回放与复现

[实验结果](../../results/ego/README.md) · [上游 ego(lite)](https://github.com/citrolabs/ego-lite) · [TaskSpace / Page SDK](https://github.com/citrolabs/ego-lite/tree/main/package/ego-browser)

## 离线复核

在仓库根目录使用 Node 24。无需 Chrome、模型、GitHub 或 Windows。

```sh
node evals/ego/analyze.mjs
node --test test/ego.test.mjs
```

分析脚本读取 results/ego 中的归档，与 results/p0 中冻结的 D 组计划、Playwright 记录和独立见证核对。丢行、重复行、计划摘要不符或错误的恢复列表会导致核验失败。

## 运行新后端

使用同一操作系统的 Node、ego(lite) 与 ego-browser。Windows 下从 WSL 调用时，使用 Windows 的 node.exe 并传入该系统可见的路径。运行 npm ci --ignore-scripts 安装仓库依赖。将 ego-browser 放入 PATH，或设置 EGO_BROWSER 为其可执行文件绝对路径。EGO_SERVER_NAME 可选择命名服务。peck doctor 检查 CLI 版本，实际回放还需要浏览器服务。

首选独立测试配置目录。设置 EGO_APP 为 ego(lite) 主程序路径，以下包装器为一次命令启动专用无头实例，单独命名并禁用外部代理访问，结束时释放浏览器和临时配置。若已启动自己的测试实例，可以直接运行 node src/replay.ts 或 peck run。两者默认都使用 ego。选择历史后端时显式传入 --web-backend playwright。配置文件可设置 web.backend。

```sh
node evals/ego/with-browser.mjs src/cli.ts run --plan plan.json --dist build --out runs/first
node evals/ego/with-browser.mjs src/cli.ts run --plan plan.json --dist fixed --out runs/second --recheck runs/first/report.json
```

新的回放按用例和视口建立 TaskSpace，通过 SDK 操作 Page。使用 CDP Fetch 复用 src/site.ts 的路由和模拟规则。离线静态构建按 Space 使用唯一子域。页面脚本执行期间 SDK 会串行处理同页调用，导航通过异步启动，以便同时响应被暂停的资源请求。缺失 CLI、连接失败、视口错误、观测超时等都会阻断。不会自动转为 Playwright。旧报告无 webBackend 时视为 Playwright。

Space 共享浏览器配置，不要对个人登录配置运行不受信任的测试。对 --local 和 --origin，注意既有同源状态可能跨 Space 持续。带 Cookie 的 --storage-state 目前在 ego 后端阻断，可显式使用 Playwright。此次评估覆盖 --dist 和模拟 API。复杂跨域子框架、真实登录、网页弹出新窗口、文件上传与定制组合框未做等价性验证。

## 仅采集补实验

先用下列命令取回已固定的静态资源。已有 runs/p0 时可直接复用，禁止混用修改过的检出。

```sh
node evals/p0/prepare.mjs
```

运行四个脚本时使用同一独立 ego 实例，保留各自的新目录。若需按批次启动独立实例，Space 数字 ID 可能重用，应分别记录实例身份。以下示例使用 Windows PowerShell，运行前设置 EGO_APP 和 EGO_BROWSER。实验使用 0.6.5.39，Windows Node 24.13.1。示例按顺序采集，归档中的批次部分并行。独立的 Space 轮始终同时运行输入探针和测试。

```powershell
$env:EGO_SERVER_NAME = "picidae-" + [guid]::NewGuid().ToString()
$profileDir = Join-Path $env:TEMP $env:EGO_SERVER_NAME
$app = Start-Process -FilePath $env:EGO_APP -PassThru -ArgumentList @(
  "--ego-server-name=$env:EGO_SERVER_NAME", "--user-data-dir=`"$profileDir`"",
  "--headless=new", "--no-first-run", "--no-default-browser-check",
  "--disable-sync", "--disable-background-networking", "--disable-gpu",
  "--disable-component-update", "--proxy-server=http://127.0.0.1:1", "about:blank"
)
try {
  Start-Sleep -Seconds 4
  node evals/ego/run.mjs runs/ego-main main
  node evals/ego/run.mjs runs/ego-space space
  node evals/ego/run.mjs runs/ego-controls controls runs/ego-main
  node evals/ego/fixtures.mjs runs/ego-fixtures
} finally {
  if (!$app.HasExited) { Stop-Process -Id $app.Id }
}
```

main 先逐项目回放缺陷版与修复版，再逆序重复。space 对相同任务加入另一 Space 的输入。controls 用相同的修复版复验第一轮的修复版。fixtures 使用单独的确定性页面。原始截图和每个版本的 report.json 保留在运行目录。三个 trials.jsonl 分别对应 main.jsonl、space.jsonl、controls.jsonl。复算另一批结果可在独立工作副本中替换这三份文件和 fixtures.json，再执行分析脚本。无需重跑模型、Playwright 或桌面实验。
