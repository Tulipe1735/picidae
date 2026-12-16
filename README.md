# 从用户意图和源码生成浏览器测试

输入一段自然语言和一个 Git 仓库。Agent 产出可重放的 Test Case 和独立的 Test Oracle。用例、断言、动作和源码位置写入同一份 `plan.json`。不要求准备规格文件或给 Agent 维护一份 wiki。

[网上商城实测](results/online-mall-web/README.md) · [基准评测集](evals/cases.json) · [生成器](src/agent.mjs) · [执行器](src/replay.mjs) · [判定器](src/oracle.mjs)

## 运行

需要 Node 22+、Git、Chrome 和可用的模型。本次使用 Node 24、Chrome 153 与本机 Ollama 已有的 Qwen3-VL 8B。可用 `CHROME` 指定浏览器绝对路径。以下 Bash 示例假定网上商城 Web 位于相邻目录。

```bash
set -eu
npm ci --ignore-scripts
npm test
mkdir -p runs
run=$(mktemp -d "$PWD/runs/verify-XXXXXX")
web=$(realpath ../online-mall/web)
model=(--provider chatml --model qwen3-vl:8b)
node src/generate.mjs --repo "$web" "${model[@]}" --out "$run/design" \
  --intent '我在商家注册页把手机号只填了 123 就点获取验证码，希望页面提示我应该填 11 位的手机号，也别真的去请求后台。'
cat "$run/design/plan.json"
```

检查计划后可对已构建的静态 Web 运行。以下构建命令使用商城的工具链和一个合成渠道值，其他应用可以直接传自己的构建目录。

```bash
(cd "$web" && bun install --frozen-lockfile && VITE_MALL_CHANNEL_KEY=pk_browser_demo bun run vite build --outDir "$run/site")
node src/replay.mjs --plan "$run/design/plan.json" --dist "$run/site" --out "$run/first" "${model[@]}"
```

每轮使用新目录。修正后重建，再执行相同命令，将输出换为新目录，并加 `--recheck "$run/first/report.json"`。复验比对计划哈希、站点、模型名、视口与记录数。只有先前失败、本次通过的条目进入 `recovered`。不匹配的计划不能用来宣称故障已修复。

## Agent 如何工作

1. 从用户原话摘出触发条件和预期。判定阶段只收到结果片段，模型先确定如何验收，再接触源码实现。支持混合意图（引号字面/控件断言与自然语言语义断言并存）。要求不清楚、模型输出无效或缺少源码依据时，生成失败并留下 `events.jsonl`。
2. 确定性检索器直接索引 Git 跟踪的应用源码及工作区内容（排除 Markdown、文档、wiki、测试、依赖和符号链接），自动提取匹配页面的 UI 控件（含 2 字中文标签、多行 `<label>`/`<Link>`/`<button>`）及路由绑定（支持相对路径与 `@/` 别名），记录 Git 提交与源码摘要。常规场景 0 次额外探索调用即可完成源码锚定。
3. Agent 选择初始路径和点击、输入、按键动作。绑定阶段不能重写前面的断言；路径与控件必须能在锚定源码中找到。仅当初始绑定返回 `blocked` 时，才按需触发至多 1 次 `read`/`search` 回退。
4. 执行层通过独立的 `executor` 会话接口（默认 [Playwright 执行器](src/executor.mjs)，便于后续替换为同屏抗干扰 CU 执行器）操作页面，记录截图、请求路径及每项判断。模型不生成任意可执行脚本。

## 基准评测（Eval Set）

```bash
npm run eval                                                      # 离线检索、绑定与契约/调用预算基准（0 token）
node evals/runner.mjs --model qwen3-vl:8b --provider chatml       # 对内置商城夹具跑真实模型评测
node evals/runner.mjs --suite evals/online-mall-web.json \
  --repo ../online-mall/web --model qwen3-vl:8b --provider chatml # 对网上商城仓库跑真实模型评测
```

确定性断言支持文字出现或消失、路径、控件值、勾选状态、请求及禁止请求。语义断言把预期和新增的可见文本交给独立的模型调用，判定通过须给出实际出现的整行引文。没有判定模型或证据有歧义时进入 REVIEW。FAIL、BLOCKED 和 REVIEW 均返回非零退出码。语义判断仍可能出错，原始证据应与结论一起审阅。

## 模型与边界

- 默认 `--provider ollama` 使用本地聊天接口。`--provider chatml` 用于支持 ChatML 的本地模型。本机模型采用该方式控制推理开销。两者默认走 `127.0.0.1:11434`。
- `--provider openai --model 模型名` 使用 OpenAI 兼容的 Chat Completions 接口，默认地址取自 [Magpie 网关](https://github.com/yetone/magpie#supported-agents) 的 `http://127.0.0.1:3425/v1`。可传 `--endpoint`，密钥通过 `AGENT_API_KEY` 提供。选用外部模型前确认可以向其发送意图、源码片段及可见页面文字。本轮实验只用本地推理。
- 参考 [Magpie 的语义变更评审方式](https://github.com/yetone/magpie/blob/main/docs/subsystems/README.md)，把触发条件、可观察的效果、源码及运行证据关联起来。既有业务规格、历史测试快照和预制用例不参与生成。
- 目前适用于有可读源码和静态前端的浏览器任务。实际覆盖受模型、源码检索范围和动作词表限制。带引号的预期支持字面和控件断言，无引号的自然语言提示按新增文字做语义检查。未覆盖任意复杂旅程、真实后端状态和视觉布局。
- 本地静态构建模式（`--dist`）支持 `--mocks <file.json>` 声明式 API 契约夹具（支持 `storage.session/local` 合成登录态、`once: true` 状态序列、路径通配与 `match.bodyIncludes`，未命中请求仍 fail-closed 返回合成 401，且将 `mocksHash` 纳入 `--recheck` 一致性校验，禁止用于线上 `--origin` 或 `--local` 模式）。
- 本地全栈模式（`--local http://127.0.0.1:<port>`）支持直接对接本机运行中的全栈服务（如 Next.js App Router / Pages Router、Server Actions、Route Handlers 与本地测试数据库）：自动放行同源请求与原生 Cookie/重定向，过滤 Next.js 后台 `_rsc`/`next-router-prefetch` 预取避免误伤 `noRequest`，同时审计全部变更/API 请求并继续阻断一切外网访问；`source.mjs` 与 `impact.mjs` 已原生支持文件系统路由（`app/**/page.tsx`、`pages/**/*.tsx`）及 Server Page → Client Component 路由继承。
- 提供 [变更影响分析器](src/impact.mjs)（`node src/impact.mjs --repo DIR --plans DIR [--base REF] [--strict]`），基于 `plan.json` 的 `citations` 执行双向对账：反查 PR 改动命中的回归计划、检测失效源码引用、报告无计划覆盖的页面模块。
- 线上模式只取允许的 HTTPS 页面和静态资源。Node 重新构造 GET，丢弃页面请求的查询串、凭证和请求体。业务请求由浏览器拦截器返回合成 401，WebSocket 和 Service Worker 被禁止。操作完成后观察至少 500 ms 并等待网络空闲。无法排除更晚的副作用。仅使用合成输入，截图和测试计划可能含明文。
