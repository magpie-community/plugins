# HFUT AI

在 [Magpie](https://usemagpie.ai/) 或其他 OpenAI 兼容客户端中使用合肥工业大学 AI4S 平台的模型。社区维护，非学校官方客户端。

**使用前请准备好学校账号和 AI4S API Key。** 学校统一认证用于访问平台，API Key 用于调用模型。两者都需要。

## 接入 Magpie

需要 macOS、Google Chrome、Node.js 22+ 和 Magpie。请按学校要求连接校园网。

### 1. 安装插件

```bash
git clone https://github.com/imeggjun/hfut-ai.git
cd hfut-ai
npm ci
magpie plugin add "$PWD"
```

如果终端找不到 `magpie`，可将最后一行换成 `/Applications/magpie.app/Contents/MacOS/magpie plugin add "$PWD"`。插件从本地目录加载，安装后请保留该目录。

### 2. 填写密钥并登录

1. 打开[学校信息门户](https://one.hfut.edu.cn/)，进入「业务系统 → 教学科研 → AI4S 科研一体化平台」，在「API 与模型接入 → API 密钥」创建密钥。已有密钥可跳过。
2. 在 Magpie 的「插件 → HFUT AI → 填写 AI4S API Key」粘贴密钥本身，**不要加 `Bearer` 前缀**。
3. 如果弹出专用 Chrome 窗口，请完成学校统一认证。插件会在获取有效模型列表后确认登录成功。

### 3. 验证调用

在 Magpie 选择一个 `hfut-ai/` 开头的模型，发送一条短消息。账号卡片可查看今日额度、近 30 天及分模型用量。

模型示例包括 `DeepSeek-V4.1-Flash`、`GLM-5.3`、`GLM-5.3-Flash` 和 `Qwen3.8-Flash`。可用模型和额度以平台账号页面为准。[查看四款模型的小样本评测](bench/REPORT.md)

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 学校已登录，仍提示缺少或无效 API Key | 在插件里重新填写 AI4S 密钥。仅登录学校账号无法调用模型。 |
| 学校会话过期，或误关登录窗口 | 在插件卡片点「切换登录窗口」，完成认证后重试。无需更换有效密钥。 |
| 能看到模型，但对话失败 | 在平台检查该模型的调用权限、剩余额度和限流提示。 |
| 代理版本或目标不匹配 | 确认端口上运行的是旧版 HFUT AI 后，在项目目录执行 `node bin/hfut-ai.mjs stop`，再重试。 |

## 其他 OpenAI 兼容客户端

在项目目录执行 `node bin/hfut-ai.mjs start`，按提示登录，并保持终端运行。若 Magpie 已启动代理，可直接使用以下配置。

| 设置 | 填写内容 |
| --- | --- |
| Base URL | `http://127.0.0.1:8787/v1` |
| API Key | AI4S 平台签发的密钥 |
| Model | 平台返回的原始模型 ID，例如 `GLM-5.3`，不加 `hfut-ai/` |

```bash
node bin/hfut-ai.mjs status  # 检查学校登录状态
node bin/hfut-ai.mjs usage   # 查看额度，需要代理运行
node bin/hfut-ai.mjs stop    # 关闭代理和专用 Chrome，保留登录资料
node bin/hfut-ai.mjs logout  # 清除专用 Chrome 的学校登录状态
```

## 隐私与开发

代理仅监听本机 `127.0.0.1`。学校登录使用独立的 Chrome 用户目录，插件不读取日常浏览器的 Cookie。API Key 由 Magpie 或调用方管理，请勿将密钥、Cookie 或含凭据的截图提交到仓库或 Issue。

运行 `npm test` 检查插件和代理逻辑。运行 `npm run test:e2e` 使用真实 Chrome、模拟网关和测试凭据验证登录、四路并发、流式响应及会话恢复，无需学校账号。

代码采用 [MIT 许可](LICENSE)。[校徽](assets/hfut-logo.png)来自[合肥工业大学官网](https://www.hfut.edu.cn/images/favicon.ico)，版权归学校所有。
