# P3 复现

[研究结果和适用范围](../../results/p3/README.md) · [先导实验前的协议](protocol.md)

## 离线核验

仓库根目录，Node 24.12，安装仓库依赖后运行。第一条直接比对提交的摘要，第二条重新生成摘要。无需模型或桌面。

```sh
node --test test/p3.test.mjs
node evals/p3/analyze.mjs
```

分析器核对冻结计划哈希、两臂断言、绑定器输入字段、每个项目的随机顺序、版本配对、项目唯一性和原生矩阵。逐任务文件含模型轨迹，*.cross.json 含点击、焦点、输入、断言和独立显示记录。

## 从头运行

使用单独的工作副本，先将该副本的 results/p3 整目录移到副本外留作比较，再建空的 results/p3/pilot 和 runs/p0。多个采集脚本拒绝覆盖已存在的输出。若只做 Web 回放，保留 witness.json、pilot 和各任务冻结 JSON，仅移出 *.cross.json。汇总全部结果需要 Web 与 Windows 记录，Terra 可缺省。单平台可直接调用 analyze.mjs 的 web() 或 native('windows')。

### 仓库、独立验证和生成

Windows Chrome 159.0.8154.59，可执行路径通过 CHROME 设置。prepare 按 cases.json 拉取 GitHub 指定版本，验证父提交和工作树。初次预检发现远程字体和显示读取问题，最终统一返回空的 Google Fonts 和 cdnfonts CSS 并读取显示文本。外部请求继续受限。

```powershell
node evals/p3/prepare.mjs
node evals/p3/witness.mjs
npm install --prefix runs/p0 --ignore-scripts node-llama-cpp@3.22.4
Invoke-WebRequest 'https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF/resolve/master/Qwen3-4B-Q4_K_M.gguf' -OutFile runs/p0/model.gguf
node evals/p3/generate.mjs --pilot
node evals/p3/generate.mjs
```

generate.mjs 校验权重 SHA-256。Vulkan，10240 上下文，温度 0，种子 42。硬件可能影响生成结果。pilot 使用原提示，正式实验仅增加统一格式示例，详见脚本。保留两次输出。

### Web

WSL Ubuntu，Chrome for Testing 143.0.7499.40，设置 Linux CHROME 路径，安装 Xvfb、Openbox 和 xdotool。共享上一步的 runs/p3/sites 和 results/p3。每个分片先推进完整随机序列再筛选项目。也可不设 P0_IDS 一次跑完。请仅使用下列隔离显示入口。

```bash
P0_IDS=zero0,del11,pt13,dv4,n1,n3,n5 bash evals/p0/display.sh --p3
P0_IDS=zero6,pt2,pt17,dv5,dv6,n2,n4 bash evals/p0/display.sh --p3
```

### Windows

交互式 Windows 桌面，.NET Framework 4，Rust 1.94.0 x86_64-pc-windows-gnu 和 MinGW。实验二进制单独构建在 runs/p3/native，−Tiered 通过运行参数切换。初次试跑透明窗口无法稳定定位，最终使用屏幕外不透明窗口。仅使用自有夹具。

```powershell
npm install --prefix runs/p3 --ignore-scripts pngjs@7.0.0
node evals/p3/build-native.mjs
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll /out:runs\p3\Fixture.exe evals\p3\Fixture.cs
node evals/p3/windows.mjs --pilot
node evals/p3/windows.mjs
node evals/p3/windows.mjs --feedback
node evals/p3/windows.mjs --concurrent
node evals/p3/analyze.mjs
```

可选的 windows.mjs --terra 需要本地 Terra Responses 服务，可设置 P3_TERRA_ENDPOINT。此次没有可用服务，保留连接失败记录。追加的反馈与并发测量属于探索性实验。重跑时延、活动次数和二进制哈希可能不同，回归测试中的具体计数针对已提交的数据。
