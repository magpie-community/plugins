<h1 align="center">MagProbe</h1>
<p align="center">在 Magpie 里检测模型指纹，查看回复最接近哪款模型。</p>
<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>
<p align="center">
  <a href="https://github.com/Jov3c/MagProbe/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Jov3c/MagProbe/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/License-MIT-278457?style=flat-square"></a>
  <a href="https://www.typescriptlang.org/"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&amp;logo=typescript&amp;logoColor=white"></a>
  <a href="https://bun.sh/"><img alt="Bun" src="https://img.shields.io/badge/Bun-171717?style=flat-square&amp;logo=bun&amp;logoColor=white"></a>
  <a href="https://nodejs.org/"><img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-43853D?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white"></a>
  <a href="https://esbuild.github.io/"><img alt="esbuild" src="https://img.shields.io/badge/esbuild-FFCF00?style=flat-square&amp;logo=esbuild&amp;logoColor=black"></a>
  <a href="https://playwright.dev/"><img alt="Playwright" src="https://img.shields.io/badge/Playwright-2E7852?style=flat-square"></a>
</p>

MagProbe 是 [Magpie](https://github.com/yetone/magpie) 的侧边栏插件。它复用已配置的供应商，通过 Magpie 网关向所选模型发送采样请求，再用 [Dubias](https://github.com/Ikaleio/dubias) 指纹库在本地生成候选排名。无需在插件中重新填写 API 密钥。

## 安装

使用 Magpie 命令行安装插件。

```sh
magpie plugin add github:Jov3c/MagProbe
```

也可以[下载仓库 ZIP](https://github.com/Jov3c/MagProbe/archive/refs/heads/main.zip)，解压后在 Magpie 的插件管理页添加包含 `package.json` 的目录。仓库已包含运行文件，安装插件无需自行编译。

## 开始检测

1. 启用插件，在侧边栏打开 **插件 → MagProbe**。
2. 选择供应商，搜索模型，核对 **检测目标** 中的完整 ID，例如 `demo/deepseek-v4.1-flash`。路由组可能把三次请求分配给不同的后端。
3. 点击 **开始检测** 查看采样进度。检测结束后，先看最接近的模型，再对照候选排名。展开 **采样明细** 可查看每次请求的状态和失败原因。

模型列表中的 **已检测** 表示当前页面保留了该模型最近一次检测的结果。切回时可直接查看，点击 **重新检测** 才会再次采样。重新加载或关闭页面会清空这些结果。若刷新模型列表后原模型已下架，请重新选择检测目标。

打开 **指纹库**，可搜索模型名称或 ID，按系列筛选并查看参考样本数和指纹库更新时间。例如搜索 `hy4` 可查看混元系列。切换页面不会中断检测。

> 每轮依次发送 3 次 Chat Completions 请求，供应商可能收费。取消会停止后续采样，已经发出的请求仍可能计费。

![MagProbe 中文界面，展示检测目标、有效样本数、置信度和候选模型排名](docs/preview.zh-CN.png)

*图中使用模拟数据，仅演示如何阅读结果。*

## 如何解读结果

| 结果 | 含义 |
| --- | --- |
| 候选排名和置信度 | 收到 3 份有效样本且校准可用。默认显示前 8 名，可展开完整排名。 |
| 仅有排名 | 有效样本不足 3 份，或当前排名缺少校准数据。 |
| 暂时无法判断 | 回复特征与参考库差异较大，或有效样本不足以生成排名。 |
| 请求失败 | 展开采样明细，检查认证、限流、超时或模型拒答等原因。 |

**置信度只反映指纹库内候选模型的相对匹配程度。** 例如，图中的 81.3% 不能证明供应商实际调用了该模型。库外模型也可能与某个候选项相似。

## 网络与隐私

- **请求通过本机 Magpie 网关发送。** 打开检测页或刷新时，插件向本机网关获取模型列表。点击检测后，插件将所选模型 ID 和自动生成的测试提示词发给网关，由网关转发给配置的供应商。浏览指纹库无需联系供应商。模型列表和采样请求均拒绝重定向。
- **评分在本机完成。** 指纹库随插件分发。MagProbe 不读取 Agent 会话，也不保存模型回复或网关密钥。网关和供应商各自的日志设置仍然生效。
- **安装时可能出现权限提示。** Magpie 可能提示“向外发送数据”或本地文件访问权限。插件运行本地服务，读取界面和指纹库文件。切换语言时，插件只在用户配置目录的 `magprobe/language` 文件中保存 `zh-CN` 或 `en`。

## 本地开发

使用 Node.js 24 和 npm。插件在 Magpie 中由 Bun 加载，开发时也可以用 Node.js 单独启动。

```sh
npm ci --ignore-scripts
npm run check
npx playwright install chromium
npm run test:browser
npm start
```

访问 [本地页面](http://127.0.0.1:3497)。默认网关为 `127.0.0.1:3425`。在插件环境中，Magpie 提供 `MAGPIE_ADDR` 和 `MAGPIE_KEY`。测试使用模拟网关，手动点击检测会向所选供应商发送真实请求。

提交前请阅读 [开发约定](https://github.com/Jov3c/MagProbe/blob/main/AGENTS.md) 和 [CI 规范](https://github.com/Jov3c/MagProbe/blob/main/.github/CI.md)。

## 致谢与许可

感谢 [Magpie](https://github.com/yetone/magpie) 提供插件平台和网关，感谢 [Dubias](https://github.com/Ikaleio/dubias) 提供检测算法与参考数据。

MagProbe 采用 [MIT 许可证](LICENSE)，完整保留 [Dubias 原始 MIT 许可](https://github.com/Ikaleio/dubias/blob/main/LICENSE)及版权声明 `Copyright (c) 2026 xqy2006`。随包分发的依赖及其许可见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
