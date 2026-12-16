# RQ1 外部有效性：Next.js App Router 与 PostgreSQL 的本机回放

## 实验对象与隔离

本实验使用 `prisma-examples` 的 `orm/nextjs`（提交 `b8732b161e856fd79a1822f04640c095161ab13a`），在 Linux x64、Node 24.24.0、Next.js 15.3.8、React 19.2.3、Prisma 7.0.0、Chrome 153.0.8010.52 上运行。用 `git archive` 将提交中的文件导出到临时目录，复制已安装的依赖。原工作区已有的 `package.json` 改动没有带入。干净版的页面、Server Action、Prisma schema、`PrismaPg` 适配器与 `prisma/seed.ts` 均沿用上游实现。构建时通过 `NEXT_FONT_GOOGLE_MOCKED_RESPONSES` 将 Google Fonts 的 CSS 请求指向 Next 自带的 Geist Latin 字体文件。没有替换表单、数据库调用或 HTTP 响应。

[实验脚本](../evals/compare-prisma-local.mjs) 在临时目录安装 `@embedded-postgres/linux-x64@16.16.0-beta.19`，用其中的 `initdb` 和 `pg_ctl` 启动真实的 PostgreSQL 16.16，仅监听回环地址并启用密码认证。执行 `prisma generate`、`prisma db push` 和原始种子脚本。Alice 有两篇文章，Bob 有一篇。每次浏览器执行前都对两表执行 `TRUNCATE ... RESTART IDENTITY`，恢复相同种子数据并校验两表内容哈希。CLI 证明逐次运行 seed，因子实验从首次 seed 的 PostgreSQL 临时表按 id 顺序恢复。每次都从对应的生产构建快照启动单个 `next start`，恢复预渲染路由文件，读取 `/posts` 检查三篇种子文章，使用新的浏览器上下文。数据库查询只用于独立审计，不参与生成或浏览器判定。

## CLI 故障注入与修复复核

[生成事件](../runs/prisma-recheck-generate/events.jsonl) 与 [原始计划](../runs/prisma-recheck-generate/plan.json) 来自 `src/generate.mjs` 和 `codex/gpt-6.2-sol`。用同一份计划在 `http://127.0.0.1:44716`、1440×900 上执行三次 `src/replay.mjs --local`。计划 SHA-256 为 `d1a138848dc8bc490f69b7ee8afa951e45e8cd6fea70edb4d7b8b8ad1e02d988`。生成时的 revision 指临时 Git 仓库，源码 snapshot 与上游应用一致。没有运行时语义裁判。

| 阶段与原始报告 | POST /posts/new | 最终路径 | PostgreSQL 第 4 行的标题 | 浏览器判定 |
| --- | ---: | --- | --- | --- |
| [干净版](../runs/prisma-recheck-clean/report.json) | 1 | /posts | Harbor Notes | PASS |
| [PM03 注入](../runs/prisma-recheck-fault/report.json) | 1 | /posts | Untitled Draft | FAIL |
| [恢复干净构建](../runs/prisma-recheck-fixed/report.json) | 1 | /posts | Harbor Notes | PASS |

PM03 只改写入的标题。请求和路径断言都通过，唯一失败项是 `appears("Harbor Notes")`。三次操作后均从另一条 SQL 连接读到 id 4、正文 Morning tide、作者 id 1，再独立请求列表和 `/posts/4` 验证渲染结果，见 [SQL 与 HTTP 证据](../runs/exp-prisma-proof.json)。末次命令使用 `--recheck runs/prisma-recheck-fault/report.json`，报告给出 `previous: "FAIL"`、`verified: true`、`recovered: ["1-1440"]`。复核保持计划、源站、视口、模型与 mocks 哈希一致，修复方式为还原原始生产构建。

## 受控因子设计

[六个单点突变](../evals/prisma-mutants.json) 都从 `/posts/new` 提交。PM01 删除重定向，PM02 遗漏 Prisma 写操作的 await，PM03 写错标题，PM04 将列表标题改为 Archived，PM05 将作者外键写为 Bob 的 id，PM06 误把可选正文设为浏览器必填项。PM04 只检验服务端渲染，不能据此推断遗漏缓存失效调用的检出率。PM05 必须区分新文章与同页已有的 Alice 文章。

直接复用 [2×2 基线](../evals/compare-2x2.mjs) 的 `extractSharedStage0`、`buildControlledContext`、`runFactorialArm` 与汇总函数。每个模型每个突变块共享一次意图拆分与同一 R2 源码，校验替换文本确实出现在定位行。日志保存 `contextMeta`、步骤、检查项、拒答原因和回放证据，不保存原始提示词。各组沿用相同 schema、`verifyUniformOracle`、`cite`、最多三次结构化尝试和 Chrome 执行器。按种子 42 打乱组序，组内先干净版后突变版。A/B/C/D 对应「判定器见源码、动作绑定器见预期」的（是，是）/（否，是）/（是，否）/（否，否）。

成功区分要求干净版 PASS 且突变版 FAIL。突变版 PASS 计作假通过。生成中止单独计入四类，沿用基线的自动分类规则。每个可执行配对计两次浏览器回放，CLI 三次回放和独立网络探针均另计。

## 请求审计

原始表单没有触发自动预取的 Link。为直接验证过滤逻辑，在单独的干净版 Chrome 会话中从 `/posts/new` 发起四次同源 fetch，沿用 `makeSite({ local })`。日志中的 `prefetchAudit` 记录每次真实响应和当时累计的请求列表。前三个请求的审计列表均为空，普通 fetch 是阳性对照。这里的预取是显式探针，不能解释为提交过程中观察到了自动预取。

| 请求 | 响应 | 审计列表新增项 |
| --- | --- | --- |
| `/posts?_rsc=audit` | 200 text/html | 无 |
| `/posts`，仅带 `next-router-prefetch: 1` | 200 text/html | 无 |
| `/posts?_rsc=flight`，带 `rsc: 1` 与 `next-router-prefetch: 1` | 200 text/x-component | 无 |
| 普通 `/posts` | 200 text/html | GET /posts |

每次因子回放都另用 Playwright 的响应事件记录 POST 是否带有 `next-action`、状态码和 `x-action-redirect`，与验证器的 `requests` 对照。在 PM01 上，数据库成功插入，但响应为 200、无重定向，浏览器停在 `/posts/new`。PM02 返回 303 且到达列表，数据库却仍只有三行。PM03、PM04、PM05 均重定向并插入记录，错误分别在标题字段、列表渲染和作者字段。PM06 的浏览器校验发生在提交前。

## 主实验结果

[GPT 日志](../runs/exp-prisma-gpt62sol-r2.json) 使用 `codex/gpt-6.2-sol` 生成并裁判，源站为 `http://127.0.0.1:44814`。6/6 个块可见突变行。共 24 次生成试验、12 个执行配对、24 次 Chrome 回放。实际生成调用 54 次（每块共享一次 Stage 0），语义判定调用 4 次，均用于 PM05。下表四类中止按原分类器计数。

| 组 | 试验 | 执行配对 | 回放 | 成功区分 | 假通过 | 过早拒答 | 证据不足 | 合理弃权 | 生成无效 | broken_test |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 6 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 |
| B | 6 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 |
| C | 6 | 6 | 12 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |
| D | 6 | 6 | 12 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |
| 合计 | 24 | 12 | 24 | 12 | 0 | 12 | 0 | 0 | 0 | 0 |

A/B 的 12 次中止全发生在动作绑定阶段，因而没有可估计的执行后假通过率。C/D 均区分六个突变，已执行配对的假通过数为 0/12。24 次回放中，22 次各审计到一个 `POST /posts/new`，与 22 个携带 `next-action` 的响应逐一吻合。其中 20 次 303、2 次 PM01 返回 200，另 2 次 PM06 在浏览器端阻止提交。未观察到自然发生的 `_rsc` GET。

**拒答标签的敏感性。** 根据日志中的检索顺序重建源码，逐块比对 `sourceHash`。PM05 的 R2 上下文包含错误外键，但缺少 seed 映射与列表第 20 行的作者渲染。A/B 都提到这一缺口。PM06 的 A/B 则都指出浏览器会拦截空正文。若依照拒答理由将前两次归入证据不足、后两次按原分类说明中的浏览器必填前提归入合理弃权，则四类计数为 8 / 2 / 2 / 0。PM06 的必填属性本身又是被测回归，因此这里仅作敏感性分析。PM02-A 还提到看不到 Prisma 导入，原因是第 1 行的引用被合成路由占用。该次同时明确指出遗漏 await。类别解释不影响 12 次动作绑定中止这一事实。

## 跨模型 A/D 对照

[Gemini 日志](../runs/exp-prisma-gemini4-ad-r2.json) 使用 `antigravity/gemini-4-hydrogen-sonar` 生成，`codex/gpt-6.2-sol` 裁判，源站为 `http://127.0.0.1:45154`。每个突变独立执行 Stage 0。PM05 的 A 和 D 均通过语义检查区分了新文章的作者，四次裁判调用的结论与 SQL 中的作者外键一致。

| 组 | 试验 | 执行配对 | 回放 | 成功区分 | 假通过 | 过早拒答 | 证据不足 | 合理弃权 | 生成无效 | broken_test |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 6 | 4 | 8 | 4 | 0 | 2 | 0 | 0 | 0 | 0 |
| D | 6 | 6 | 12 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |
| 合计 | 12 | 10 | 20 | 10 | 0 | 2 | 0 | 0 | 0 | 0 |

6/6 个块可见突变行，六个源码哈希均与 GPT 对应块相同。生成调用 30 次。A 在 PM04 和 PM06 的绑定阶段中止，后者同样涉及浏览器必填分类。20 次回放中审计到 19 个带有 `next-action` 的 POST，17 次 303、2 次 200，PM06 突变版未提交。没有自然发生的 `_rsc` GET。

**合计与局限。** 两批合计 36 次生成、22 个执行配对、44 次浏览器回放，22 个配对成功区分，0 个假通过。自动分类为 14 次过早拒答，其余三类均为 0。41 个 Server Action POST 与独立网络记录一致。差异集中在能否生成可执行计划。GPT 的 C/D 在这六个块上没有观察到差异，Gemini 仅比较 A/D，无法分离两种门控效应。六个突变共享同一表单，每个模型每组仅运行一次，不能将 44 次回放视为独立样本，也不能据此推断总体假通过率为零。实验仅覆盖此处的 Server Action、重定向和数据读写，未验证独立 Route Handler、登录 cookie 或跨站阻断。

## 复现与范围

从项目根目录按顺序运行。要求已安装相同版本的依赖、可执行的 Chrome、Node 24、可用的 npm 缓存或网络，以及本机 Magpie 网关 `http://127.0.0.1:3425/v1`。下列命令使用新的输出名，避免覆盖本次证据。生成器只读上游，所有构建与数据库都在临时目录。也可将原始计划复制到新的 `prisma-recheck-*-generate` 目录以固定生成结果。

```sh
mkdir -p runs
node src/generate.mjs --repo ../prisma-examples/orm/nextjs \
  --provider openai --model codex/gpt-6.2-sol \
  --intent "$(node -p "require('./evals/prisma-mutants.json')[2].intent")" \
  --out runs/prisma-recheck-repeat-generate
node evals/compare-prisma-local.mjs --proof runs/prisma-recheck-repeat-generate/plan.json \
  --out runs/exp-prisma-repeat-proof.json
node evals/compare-prisma-local.mjs --provider openai --model codex/gpt-6.2-sol \
  --out runs/exp-prisma-repeat-gpt.json
node evals/compare-prisma-local.mjs --provider openai --model antigravity/gemini-4-hydrogen-sonar \
  --judge-model codex/gpt-6.2-sol --arms A,D --out runs/exp-prisma-repeat-gemini.json
```

GPT 运行时逐块构建突变版。为降低编译与 Chrome 同时占用的内存，Gemini 运行和最终脚本先构建全部快照，再启动浏览器。两次实验各自使用独立临时目录和 PostgreSQL 实例，浏览器回放串行执行。模型采样存在随机性，种子仅固定组序。`runs/` 由当前仓库的 `.gitignore` 排除，归档时需单独保留上述证据文件。

