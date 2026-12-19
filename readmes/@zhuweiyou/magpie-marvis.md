# 腾讯 Marvis · magpie 供应商插件

把腾讯 Marvis 的模型接进 magpie 的供应商插件。
非官方插件，与腾讯公司无关。

## 在 magpie 里安装

1. 打开 magpie → **设置 → 插件 → 添加插件**
2. 在安装地址里填 npm 包名 `@zhuweiyou/magpie-marvis`（也可以直接填 GitHub 仓库地址 `https://github.com/zhuweiyou/magpie-marvis`）
3. 装好后到 **设置 → 供应商**，启用 **腾讯 Marvis TENCENT**
4. 在该供应商下点 **添加账号**，用 QQ / 微信登录
5. 在模型列表里选一个 `marvis/...` 模型即可开始对话

命令行等价写法：

```bash
magpie plugin add @zhuweiyou/magpie-marvis
magpie plugin login marvis
magpie provider on marvis
```

## 提供的模型

模型列表（模型列表里以 `marvis/` 开头，模型名就是上游 `api.id`）：

- `deepseek-v4.1-flash-external`
- `deepseek-v4-pro-external`
- `deepseek-v4.1-flash-official`
- `hy3-preview-agent-real`
- `hunyuan-turbos-vision`
- `venus-vision-llm`
- `main-auto`
- `file-auto`
- `computer-auto`
- `browser-auto`
- `app-auto`

## 常见问题

- **`403 risk_blocked`（4100404）**：上游风控拦截，不是登录失效。先停用等待冷却，不要连续重试。
- **登录过期**：重新走一遍「添加账号」的登录方式。
