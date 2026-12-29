# Magpie Privacy Ensemble

> 项目版本：`0.3.12`（本仓库 main 第 12 次提交）。

**给 Magpie 的一键式本地隐私模型集成插件。** 从 Magpie 插件市场安装后，打开插件侧边栏中的「隐私集成脱敏」，插件会自动建立隔离的 Python 运行环境、安装全部依赖、下载三路模型和运行时，并把模型路径写入 Magpie 插件选项。用户不需要自己安装 Python、复制模型文件、编辑 JSON 或手动填写权重路径。

## 安装后会自动做什么

1. 安装隔离的 Python 3.13 和 uv，不使用系统 Python。
2. 自动检测 NVIDIA 显卡：检测到可用的 NVIDIA 驱动时安装 PyTorch CUDA 12.6 组合；否则安装 CPU 版 PyTorch。
3. 安装 ONNX Runtime、Tokenizers、GLiNER2、Hugging Face Hub CLI 等全部 Python 依赖。
4. 下载并校验 AstrLink Guard INT8 模型。
5. 下载 GLiNER2-PII 模型。
6. 下载 OpenAI Privacy Filter Q8 模型，以及与 Magpie 当前版本匹配的 pf-serve Windows 运行时。
7. 校验模型文件、生成所选 profile，然后自动调用 Magpie 插件页面接口写入本机模型路径。
8. 在「设置 → 隐私与安全」中选择 **Privacy Ensemble · strict**，即可启用。

首次完整安装需要网络连接和数 GB 磁盘空间。建议预留 **至少 8 GB 可用空间**；下载时长由网络和磁盘速度决定。下载采用可续传方式，失败后重新打开插件页面并点击「重试安装」即可继续，不需要从头手动整理文件。

### 关于 Magpie 的安装时机

Magpie 插件管理器会跳过 npm 生命周期安装脚本，因此插件不能在市场包文件刚下载完成的瞬间安全地执行任意 PowerShell 安装钩子。本项目使用 Magpie 正式支持的插件页面 / Bun 宿主生命周期：**市场安装完成后，首次打开插件页面即自动开始安装**。除打开插件页面外不需要再手工操作；下载和安装在本机后台执行，关闭页面不会主动取消。

## 在 Magpie 插件市场中找到它

本仓库 GitHub Topic 已包含 `magpie-plugin`。Magpie 会将这类公开仓库列入「插件 → 发现 → 非官方（Unofficial）」目录；这是社区发现入口，**不表示 Magpie 官方已审核或背书该插件**。

在 Magpie 的发现页面搜索：

- Privacy Ensemble
- 隐私集成脱敏
- magpie-privacy-ensemble

也可以通过 Magpie 的 GitHub 插件安装入口输入仓库地址，或在终端执行：

~~~powershell
magpie plugin add github:48ytw4q7zg-sudo/magpie-privacy-ensemble
~~~

插件包下载并安装后，打开 Magpie 侧边栏的「隐私集成脱敏」页面，即会自动启动本机安装向导。安装器会自动建立 Python 环境、安装依赖、下载模型与 pf-serve，校验完成后自动登记模型路径。**Magpie 不会在解压插件包时执行 npm `postinstall` 脚本**，因此首次打开插件页面是启动自动安装所需的最后一步；不需要手动打开终端、安装 Python、下载模型或编辑 JSON。

## 自动下载的模型和运行时

| 组件 | 来源与版本 | 作用 | 许可 |
|---|---|---|---|
| AstrLink Guard INT8 | [QuantumNous/astrlink-guard](https://huggingface.co/QuantumNous/astrlink-guard)，v0.1.3 | 中文 / 英文快速 PII 与凭据检测 | Apache-2.0 |
| GLiNER2-PII | [fastino/gliner2-privacy-filter-PII-multi](https://huggingface.co/fastino/gliner2-privacy-filter-PII-multi)，固定模型 revision bb79244 | 多语言上下文实体检测 | Apache-2.0 |
| Privacy Filter Q8 | [LocalAI-io/privacy-filter-GGUF](https://huggingface.co/LocalAI-io/privacy-filter-GGUF)，固定 revision 935d86882f4b5dc6e0eef05aae48ae5ba0a82a7a | 补充检测常见敏感信息 | Apache-2.0 |
| pf-serve | [Magpie pf-v5 发布包](https://github.com/yetone/magpie/releases/tag/pf-v5) | 运行 Privacy Filter 的本机进程，优先 Vulkan，兼容 CPU | 以 Magpie 上游许可为准 |

AstrLink ONNX 图、外部权重、tokenizer、Privacy Filter Q8、pf-serve ZIP 和 uv ZIP 均使用固定 SHA-256 校验。GLiNER2 使用固定 Hub revision；Hugging Face Hub 下载器负责模型文件传输和缓存校验。模型权重不会提交到本仓库，也不会由本项目重新分发。

## 档位与硬件

默认自动安装 **strict** 档位，三个检测器全部启用。安装器、服务端、页面和推理桥接均正式支持 daily、safe、balanced、strict 四个档位；其中 safe 使用 AstrLink 单模型并降低阈值以提高召回。仓库同时保留四套 profile 模板。

| 档位 | 检测器 | 默认策略 |
|---|---|---|
| daily | AstrLink | 低延迟 |
| safe | AstrLink | 降低快速检测阈值，提高召回率 |
| balanced | AstrLink + GLiNER2 | 速度与检测覆盖折中 |
| strict | AstrLink + GLiNER2 + Privacy Filter | 更重视检测覆盖，计算和内存开销更高 |

当前自动安装器会把全部三个模型都下载到本机；默认选用 strict。自动检测到 NVIDIA 后会先尝试 CUDA 12.6 依赖，如果该依赖组合安装失败，会重建隔离环境并自动回退 CPU；手动指定 CUDA 时则保留明确错误，不偷偷更改用户选择。后续可以替换模型目录下的 profile.json 来调整档位，模型本身无需重复下载。

硬件行为：

- **AstrLink** 使用 ONNX Runtime CPU 路径。
- **GLiNER2** 根据 PyTorch 环境使用 CUDA（如可用），否则在 CPU 上运行。
- **Privacy Filter** 先尝试 Magpie 发布包中的 Vulkan 启动程序；无法启动时回退 CPU 程序。
- NVIDIA CUDA 12.6 是可选项；没有 NVIDIA 显卡仍可使用 CPU 运行。

## 系统要求与支持范围

- Windows 10 / 11 x64。
- Magpie 支持 magpie.page.service 与 magpie.privacyModels 的版本。
- 首次安装需要能访问 GitHub Releases、PyPI / PyTorch 下载源和 Hugging Face。
- 建议至少 8 GB 可用磁盘空间；严格档位会占用更多内存和推理资源。
- 不需要预先安装 Python、uv、PyTorch、ONNX Runtime 或 Hugging Face CLI。

**自动安装器当前只支持 Windows x64。** 本机其他操作系统即使能在 Magpie 市场看到插件，也不会自动安装该 Windows pf-serve 包；Linux/macOS 的安装器、二进制和模型路径尚未纳入本版本的可用范围。

## 隐私、安全与资源管理

- 模型文件与 Python 运行环境安装在当前用户的本机应用数据目录：%LOCALAPPDATA%\Magpie\PrivacyEnsemble。
- 所有推理在本机执行。首次安装会访问上游下载站点；安装完成后推理路径不需要远程模型 API。
- 插件不会上传输入文本、检测跨度或本机模型权重。
- 安装器会校验关键下载的 SHA-256，并把安装清单写入 installer-manifest.json。
- 本机安装页限制为 Magpie 回跳地址，拒绝不透明来源的跨源请求，并禁止被其他网站 iframe 嵌入。
- 失败重试会保留首次安装所选的 profile 和 accelerator，不会悄悄切换用户设置。
- 模型下载失败时保留 Hub 缓存和已完成文件；可从插件页面重试。
- 不会覆盖系统 Python，也不会更改全局 PATH。
- 不要把真实个人信息、密钥或账号数据作为 issue / 日志附件上传。

PII 检测仍可能漏报或误报。模型输出只能作为本地脱敏链路的一环，不能代替访问控制、数据分类、人工审查或合规评估。

## 项目结构

~~~text
.
├─ index.mjs                    # Magpie Bun 插件宿主入口
├─ package.json                 # 插件市场元数据 / page / privacyModels 声明
├─ PROJECT_VERSIONING.md        # 项目提交计数与版本规则
├─ bridge.py                    # Magpie pf-serve 协议桥接与三路检测融合
├─ page/                        # Magpie 插件页面及安装完成后的模型登记
├─ service/
│  ├─ server.mjs                # 127.0.0.1 本机安装服务与进度 API
│  └─ ui/                       # 安装进度、日志、失败重试页面
├─ scripts/
│  ├─ setup.ps1                 # 自动安装 Python、依赖、权重和 pf-serve
│  ├─ run.cmd                   # Magpie 隐私模型启动器
│  └─ doctor.py                 # 安装结果静态检查
├─ variants/                    # daily / safe / balanced / strict profile
├─ tests/                       # 协议、安装器页面与 manifest 测试
├─ docs/                        # 架构、协议、自动安装和排障文档
├─ requirements.txt             # CUDA 12.6 依赖锁定
└─ requirements-cpu.txt         # CPU 依赖锁定
~~~

## 手动诊断（仅用于排障）

一般用户不需要运行任何命令。安装完成后如需诊断：

~~~powershell
& "$env:LOCALAPPDATA\Magpie\PrivacyEnsemble\venv\Scripts\python.exe" ".\scripts\doctor.py" --weights-root "$env:LOCALAPPDATA\Magpie\PrivacyEnsemble\models\strict"
~~~

如果页面报错，先检查网络代理是否能访问上述下载源，再重新打开插件页面并点击「重试安装」。日志不会包含用户输入文本。

## 开发与测试

不下载模型也可以运行仓库自带测试：

~~~powershell
py -3.13 -m compileall -q bridge.py scripts tests
py -3.13 -m unittest discover -s tests -v
node --test tests/*.test.mjs
~~~

CI 会运行 Python 3.13 的 Windows / Linux 协议测试、Node 页面服务与插件清单测试，以及 Windows PowerShell 脚本解析检查。CI 不下载数 GB 的模型，也不把「静态检查通过」冒充成真实模型推理通过。

## 上游与引用

- [Magpie](https://github.com/yetone/magpie) — 插件页面、magpie.privacyModels 与 pf-serve 协议。
- [AstrLink Guard](https://huggingface.co/QuantumNous/astrlink-guard) — INT8 模型。
- [GLiNER2-PII](https://huggingface.co/fastino/gliner2-privacy-filter-PII-multi) — 多语言实体模型。
- [OpenAI Privacy Filter](https://github.com/openai/privacy-filter) — Privacy Filter 模型及实现。
- [Magpie pf-v5 runtime](https://github.com/yetone/magpie/releases/tag/pf-v5) — Windows pf-serve。

## 许可

本仓库代码、配置、脚本和文档使用根目录 LICENSE 中的 MIT + NO ANTHROPIC License（MITNA-Strict-1.0）自定义条款。它不是标准 MIT 许可证，也不是 OSI 认可的开源许可证。第三方模型、运行时与依赖遵循各自上游许可证；本仓库许可不覆盖或改变它们。
