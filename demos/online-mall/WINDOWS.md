# 从网上商城启动 Picidae

假设 Picidae 和 online-mall 位于同一父目录。使用 Windows PowerShell、Git、Node 24、Chrome 和 Bun。Picidae 直接从工作区加载，无需全局安装或发布。第一次在两个仓库的父目录执行以下命令。

```powershell
Push-Location .\picidae
npm.cmd ci --ignore-scripts
Pop-Location
Push-Location .\online-mall\web
bun install --frozen-lockfile
Pop-Location
Set-Location .\online-mall
```

在商城根目录执行以下命令。第一条使用示例计划，第二条请求模型生成新计划。两条都在临时目录构建前端、打开独立的 Chrome 窗口，运行结束后打开 HTML 报告。

```powershell
node ..\picidae\demos\online-mall\web.mjs --saved
node ..\picidae\demos\online-mall\web.mjs
```

生成默认调用 http://127.0.0.1:3425/v1 的 codex/gpt-6.1-terra。可用 --endpoint 和 --model 更改。模型会收到需求与相关源码片段。网页操作由 Playwright 执行，语义断言可能调用模型。此命令不会录屏，也不包含 X11 演示的前台输入脚本和逐步视觉定位。静态构建的预览地址为 https://preview.invalid，Picidae 在浏览器内拦截资源，不需要公网解析。

## 使用自己的需求

按顺序查找 web/verification/intent.md、web/intent.md 和商城根目录的 intent.md。都没有时使用示例。可显式指定文件和标题中的 ID，例如 `## [merchant.login.invalid] 非法手机号`。

```powershell
node ..\picidae\demos\online-mall\web.mjs --intents .\web\verification\intent.md --id merchant.login.invalid
```

## 连接正在运行的商城

在 web 目录运行 `bun run dev`。另开 PowerShell，回到商城根目录运行下列命令。此模式允许访问开发服务器及其代理的后端，使用测试数据。

```powershell
node ..\picidae\demos\online-mall\web.mjs --local http://127.0.0.1:5173
```

已有构建时可用 `--dist .\web\dist` 跳过 Bun 构建。加 `--headless --no-open` 可关闭可见回放和自动报告。若从 web 子目录运行，脚本路径改为 `..\..\picidae\demos\online-mall\web.mjs`。
