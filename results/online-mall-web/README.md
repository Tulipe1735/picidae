# 网上商城 Web 实验

2026-12-15，Web 检出 `2adee59`。本地 Qwen3-VL 8B 从两段新意图与 216 份跟踪源码生成两份独立计划。测试设计没有读取维护文档、旧测试和历史提交说明。运行时使用 Chrome 153，视口为 1440×900 和 390×900。

| 用户期望 | 生成的操作与断言 | 悉尼公开页面 |
| --- | --- | --- |
| [手机号输入过短应提示且不发请求](registration.json) | 输入 123，点击获取验证码。语义判定引用“请填写 11 位大陆手机号。”，独立检查操作后的请求列表为空 | 两种宽度均通过 |
| [新员工能从平台登录页进入受邀激活页](invitation.json) | 点击激活员工账号，检查新出现的“受邀账号激活”文字 | 两种宽度均通过 |

### 负对照

在静态构建的隔离副本中给按钮点击附加一次请求。原提示仍正确，两种宽度都因为额外请求失败。用干净构建和同一份注册计划复验，两个失败条目均恢复。这是一个人工故障在两种宽度下的结果，不能据此估计对真实缺陷的召回率。

### 重放

在主仓库根目录完成 `npm ci --ignore-scripts` 后运行。使用新输出目录。

```bash
mkdir -p runs
run=$(mktemp -d "$PWD/runs/sydney-XXXXXX")
node --use-env-proxy src/replay.mjs --origin https://mall.zlslsz.xyz --entries /platform/login \
  --plan results/online-mall-web/invitation.json --out "$run/entry"
node --use-env-proxy src/replay.mjs --origin https://mall.zlslsz.xyz --entries /merchant/register \
  --plan results/online-mall-web/registration.json --out "$run/registration" --provider chatml --model qwen3-vl:8b
```

每份报告记录资源哈希。注册测试的线上构建未独立核对 Git 提交。平台页面的 HTML 摘要与本地构建一致。运行只涉及公开前端和合成响应，未发短信、未提交激活、未验证真实后端。

### 部署工作流

本地 Web 检出已包含 [部署增量](sydney.patch) 和 `tests/intent/`。工作流在悉尼部署确实成功后复验平台邀请入口，核对本轮构建摘要，上传截图与报告。该计划使用字面断言，CI 无需模型令牌。涉及语义判定的注册任务保留在具备模型的运行环境。尚未推送或在 GitHub 上执行。

在相同基线的新 Web 检出中可从本仓库安装这份已生成的回归测试。

```bash
web=$(realpath ../online-mall/web)
git -C "$web" apply --check "$PWD/results/online-mall-web/sydney.patch"
mkdir -p "$web/tests/intent"
cp src/{replay,executor,model,oracle,site}.mjs package-lock.json "$web/tests/intent/"
node -e 'const {scripts,...manifest}=require("./package.json"); console.log(JSON.stringify(manifest,null,2))' >"$web/tests/intent/package.json"
cp results/online-mall-web/invitation.json "$web/tests/intent/plan.json"
git -C "$web" apply "$PWD/results/online-mall-web/sydney.patch"
```

### 解释边界

这两项是开发过程中用于改进 Agent 的场景。早期尝试曾选错文件、混淆触发按钮与结果、猜测控件和附加无关输入。最终计划由模型生成并经过浏览器实测，没有手改生成的计划。仍需使用未参与开发的任务和其他仓库做盲测。
