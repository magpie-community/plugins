# Magpie Privacy Ensemble

面向 [Magpie](https://github.com/yetone/magpie) 的本地隐私模型插件。它把 AstrLink Guard、GLiNER2-PII 和 OpenAI Privacy Filter 三个检测后端统一到一个 Python 桥接进程，通过 Magpie 的 pf-serve 标准输入/输出协议提供可选的本地脱敏模型。

> [!IMPORTANT]
> 本项目只提供检测与桥接代码，不分发第三方模型权重或 pf-serve 二进制。模型需要由用户从各自上游来源获取，并遵守对应许可。PII 检测存在漏报和误报，不能替代数据分类、访问控制或人工审查，也不构成合规保证。

## 功能概览

| 后端 | 运行方式 | 当前输出类别 | 用途 |
|---|---|---|---|
| AstrLink Guard | ONNX Runtime，CPU | 人名、地址、电话、邮箱、账号/支付卡、密钥 | 必需的快速基线检测器 |
| GLiNER2-PII | PyTorch，CUDA 可用时使用 GPU | 人名、地址、电话、邮箱 | 补充上下文相关实体 |
| OpenAI Privacy Filter | pf-serve，优先 Vulkan、否则 CPU | 仅保留本插件允许的六类标签 | 更严格的上下文检测 |

三个后端的命中按置信度从高到低排序，重叠跨度只保留优先级较高的命中，再按 UTF-8 字节偏移返回给 Magpie。

AstrLink 模型可能还输出 IP、URL、日期等原始标签；当前适配层不会把这些标签转换为插件类别，因此不会将它们输出给 Magpie。这样可以避免将任意公网地址或普通 URL 无差别地当作个人信息。

## 预设档位

模型目录内的 profile.json 决定启用哪些检测器。仓库提供四个模板：

| 模板目录 | 桥接档位 | 检测器 | 参数 | 适用场景 |
|---|---|---|---|---|
| variants/daily | daily | AstrLink | 阈值 0.8 | 延迟优先 |
| variants/safe | daily | AstrLink | 阈值 0.5 | 提高快速模型召回 |
| variants/balanced | balanced | AstrLink + GLiNER2 | GLiNER2 预算 2 秒 | 日常综合 |
| variants/strict | strict | 三路全部启用 | 阈值 0.5；GLiNER2 2.5 秒；Privacy Filter 5 秒 | 更重视召回的场景 |

可配置字段如下：

| 字段 | 类型 | 默认值 | 约束 |
|---|---|---:|---|
| profile | string | daily | daily、balanced、strict |
| threshold | number | 0.8 | 0 到 1，AstrLink 模型阈值 |
| gliner2Budget | number | 2.0 | 0 到 30 秒，单请求总预算 |
| pfBudget | number | 4.0 | 0 到 30 秒，单请求总预算 |
| heavy | boolean | true | false 时关闭 GLiNER2 与 Privacy Filter |

未知字段、无效 JSON、非有限数值和越界预算会被拒绝，不会静默套用其他档位。safe 是目录名称，内部仍使用 daily 档位，只改变 AstrLink 阈值。

## 系统要求

- Windows 10/11 x64。
- Python 3.13 x64。
- Magpie 支持 magpie.privacyModels 的版本。
- 磁盘空间：模型权重与运行时约 3 GB 或更多，实际大小以各上游版本为准。
- NVIDIA GPU 不是必需项。AstrLink 固定走 CPU；GLiNER2 在 PyTorch 检测到 CUDA 时使用 GPU，否则使用 CPU；pf-serve 按其自身构建和 Vulkan 环境选择设备。

本仓库中的 scripts/run.cmd 是 Windows 启动器，因为当前准备的 pf-serve 可执行文件为 Windows 版本。其它系统需要自行提供兼容的启动器与 pf-serve 构建，并验证其协议行为。

## 安装

### 1. 将插件添加到 Magpie

在 Magpie 的插件发现页面安装，或运行：

~~~powershell
magpie plugin add github:48ytw4q7zg-sudo/magpie-privacy-ensemble
~~~

插件只声明 magpie.privacyModels，不需要额外的 JavaScript 插件宿主。Magpie 会从插件目录启动 scripts/run.cmd，并将用户选择的模型目录作为最后一个命令行参数传入。

### 2. 创建 Python 环境

在插件目录打开 PowerShell。默认安装 CUDA 12.6 版 PyTorch：

~~~powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 -Mode cuda126
~~~

仅需 CPU 或希望节省 CUDA 轮子磁盘空间时：

~~~powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 -Mode cpu
~~~

脚本会创建插件专属的 .venv、升级 pip 并安装固定版本依赖，不会下载模型权重。也可以手动执行：

~~~powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
~~~

CPU 环境把最后一行替换为：

~~~powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-cpu.txt
~~~

### 3. 获取并放置模型文件

请从各模型的官方仓库或发布页下载文件，核对上游许可、模型版本和文件校验值。不要将模型权重、API 密钥或个人数据提交到本仓库。

建议按下列结构组织模型目录。以 C:\models\privacy\balanced 为例：

~~~text
C:\models\privacy\balanced\
├─ profile.json
├─ astrlink\
│  ├─ model_int8.onnx
│  ├─ model_int8.onnx_data
│  └─ tokenizer.json
├─ gliner2\
│  ├─ config.json
│  ├─ encoder_config\
│  │  └─ config.json
│  ├─ model.safetensors
│  ├─ tokenizer.json
│  └─ tokenizer_config.json
└─ pf-serve\
   └─ pf-serve-vulkan.exe
~~~

启用 Privacy Filter 时，还需要：

~~~text
C:\models\privacy\strict\
├─ profile.json
├─ astrlink\...
├─ gliner2\...
├─ pf-serve\
│  ├─ pf-serve-vulkan.exe
│  └─ pf-serve.exe
└─ privacy-filter-q8.gguf
~~~

文件要求：

- AstrLink：model_int8.onnx、tokenizer.json，以及该 ONNX 模型使用的外部数据文件（如上游模型提供 model_int8.onnx_data，必须一并放置）。
- GLiNER2：本地模型目录，至少包含模型配置、权重和 tokenizer 文件；以所下载模型仓库的完整文件清单为准。
- Privacy Filter：privacy-filter-q8.gguf 与 pf-serve 可执行文件。优先使用 pf-serve-vulkan.exe；不存在时回退到 pf-serve.exe。

### 4. 复制预设配置

将所需模板复制为模型目录根目录的 profile.json：

~~~powershell
Copy-Item .\variants\balanced\profile.json C:\models\privacy\balanced\profile.json
Copy-Item .\variants\strict\profile.json C:\models\privacy\strict\profile.json
~~~

模板只是配置，不包含模型文件。每个模型目录可以使用不同档位。

### 5. 检查模型目录与依赖

~~~powershell
.\.venv\Scripts\python.exe .\scripts\doctor.py --weights-root C:\models\privacy\balanced
~~~

诊断程序会检查 Python 版本、运行依赖、profile 配置和档位所需文件。它不会加载数 GB 的模型，也不会发送网络请求。

### 6. 在 Magpie 中登记模型

在插件选项中为该插件设置 models。路径必须是绝对路径，模型 ID 只能包含小写字母、数字、连字符和下划线，且必须唯一。minScore 可省略，或设置为 0.5（含）到 1（不含）之间的数值。

~~~json
{
  "models": [
    {
      "id": "daily",
      "name": "轻量日常 · AstrLink",
      "path": "C:\\models\\privacy\\daily",
      "revision": "r1",
      "minScore": 0.5
    },
    {
      "id": "balanced",
      "name": "均衡增强 · AstrLink + GLiNER2",
      "path": "C:\\models\\privacy\\balanced",
      "revision": "r1",
      "minScore": 0.5
    },
    {
      "id": "strict",
      "name": "严格增强 · 三路检测",
      "path": "C:\\models\\privacy\\strict",
      "revision": "r1",
      "minScore": 0.5
    }
  ]
}
~~~

可在 Magpie 的插件设置页面编辑选项，或按 Magpie 当前版本支持的方式修改插件配置。之后到「设置 → 隐私与安全」选择本插件提供的模型。

修改 bridge.py、模型目录中的 profile.json、依赖或启动器后，完全退出并重新打开 Magpie。只修改模型名称或 Magpie 侧的 minScore 时，通常无需重建 Python 环境。

## 运行方式

1. Magpie 启动插件模型进程，并传入所选模型目录。
2. 桥接程序读取 profile.json，加载 AstrLink 并输出一行 JSON 握手。
3. 桥接程序读取 Magpie 的二进制请求帧。
4. AstrLink 使用跨文本窗口批推理；GLiNER2 和 Privacy Filter 在第一条响应之后后台加载，避免把大型模型的冷启动放在首条请求关键路径上。
5. 对各检测器结果执行标签白名单、跨度边界和置信度校验，再按分数与长度去重。
6. 将命中列表作为二进制响应写入 stdout。所有诊断信息写入 stderr。

### 延迟与资源保护

- GLiNER2 和 Privacy Filter 具有单请求累计预算；每个检测调用均有等待时限。
- 慢检测器超时或发生推理错误后，会在当前桥接进程剩余生命周期内停用，避免持续阻塞后续请求。Python 无法安全强杀已运行的推理线程，因此超时线程会作为 daemon 线程退出进程时一并结束。
- 单条文本超过 20,000 UTF-8 字节，或一批超过 40 条文本时，跳过两个慢检测器，只使用 AstrLink。
- 协议防护：每批最多 256 条文本；单条最多 1 MiB；整批最多 4 MiB；每条文本最多返回 512 个跨度。
- 模型文件缺失时不会自动联网下载。必需的 AstrLink 无法加载时，桥接进程会启动失败，避免伪装成完整可用的检测器。

## 隐私与安全边界

- 检测发生在本机；桥接代码不会将输入文本上传到第三方服务，也不会自行调用网络 API。
- 安装依赖与下载模型属于单独的准备过程，会访问相应的软件包或模型分发站点；完成下载后，推理路径不需要远程模型服务。
- 运行日志不应写入完整输入文本；提交问题时也请勿附带真实邮箱、电话、账号、密钥、地址或其他个人信息。
- 本工具不能保证检测所有语言、所有格式或所有类型的敏感数据。未命中的内容仍可能被发送给后续模型。
- 第三方模型、运行时、Python 依赖和 Magpie 本体分别遵循其自身许可与安全政策。

## 项目结构

~~~text
.
├─ .github/workflows/ci.yml    # Windows/Linux 基础 CI
├─ bridge.py                   # pf-serve 协议桥接与检测器融合
├─ scripts/
│  ├─ run.cmd                  # Magpie 调用的 Windows 启动器
│  ├─ setup.ps1                # Python 环境安装脚本
│  └─ doctor.py                # 本地环境和模型目录诊断
├─ variants/                   # daily / safe / balanced / strict 档位
├─ tests/                      # 无模型权重的单元测试
├─ docs/
│  ├─ architecture.md
│  ├─ protocol.md
│  └─ troubleshooting.md
├─ requirements.txt            # CUDA 12.6 PyTorch 依赖组合
├─ requirements-cpu.txt        # CPU-only PyTorch 依赖组合
├─ package.json                # Magpie 插件声明
└─ LICENSE
~~~

## 开发与测试

不需要下载模型即可运行单元测试：

~~~powershell
py -3.13 -m compileall -q bridge.py scripts tests
py -3.13 -m unittest discover -s tests -v
~~~

提交前请确保没有将 .venv、模型权重、缓存、日志或包含真实 PII 的样本加入版本控制。贡献规范见 CONTRIBUTING.md，安全问题见 SECURITY.md。

## 上游项目

- AstrLink Guard：QuantumNous/astrlink-guard
- GLiNER2-PII：fastino/gliner2-privacy-filter-PII-multi
- OpenAI Privacy Filter：openai/privacy-filter
- Privacy Filter 的 pf-serve 运行时：privacy-filter.cpp
- Magpie 插件文档：[插件开发文档](https://usemagpie.ai/docs/zh/plugins)

请以各自上游仓库的当前版本、文件清单和许可证为准。本仓库不重新分发这些项目的模型权重或二进制。

## 许可

本项目代码、配置、脚本与文档使用仓库根目录 LICENSE 中的 MIT + NO ANTHROPIC License（MITNA-Strict-1.0）自定义条款，SPDX 标识符为 LicenseRef-MITNA-Strict-1.0。它不是标准 MIT 许可证，也不是 OSI 认可的开源许可证。第三方模型、运行时和依赖不因本项目许可证而改变其原始许可。
