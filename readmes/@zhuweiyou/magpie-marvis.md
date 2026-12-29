# 腾讯 Marvis · magpie 供应商插件

把腾讯 Marvis 的模型接进 magpie 的供应商插件。
非官方插件，与腾讯公司无关。

## 在 magpie 里安装

<p>
  <a href="https://usemagpie.ai/p/@zhuweiyou/magpie-marvis">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://usemagpie.ai/img/add-to-magpie-light.svg">
      <img src="https://usemagpie.ai/img/add-to-magpie.svg" alt="Add to magpie" width="176" height="40">
    </picture>
  </a>
</p>

点击上面的按钮会打开 magpie 的插件页并弹出 `@zhuweiyou/magpie-marvis` 的详情，确认后点「安装」即可（链接本身不会自动安装）。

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

> [!IMPORTANT]
> **模型实际对应关系与上下文上限**
>
> - `deepseek-v4-flash-official` 实际是 `deepseek-v4.1-flash-1214`
> - `deepseek-v4.1-flash-official` 实际是 `deepseek-v4.1-flash-1017`
>
> 若用最新版插件时遇到 429（限流 / 风控），请把你的 Agent 上下文上限调到 **500K**（实测稳定）；上下文到 900K+ 时会触发 429。
>
> 插件不再使用基于时间的长冷却，改为设备级请求闸门（同设备 2 并发、5 秒 2 个发起点，其余排队），避免上游已恢复后仍被本地锁死。

模型列表（模型列表里以 `marvis/` 开头，模型名就是上游 `api.id`）：

- `deepseek-v4.1-flash-external`
- `deepseek-v4-pro-external`
- `deepseek-v4.1-flash-official`
- `deepseek-v4-flash-official`
- `deepseek-v4-pro-official`
- `deepseek-v4-flash-volcengine`
- `hy3-preview-agent-real`
- `hy4`
- `hy4-flash`
- `hunyuan-turbos-vision`
- `venus-vision-llm`
- `main-auto`
- `file-auto`
- `computer-auto`
- `browser-auto`
- `app-auto`
- `marvis-image`（文生图，在 magpie 的「生图模型」里用，不走对话）

## 文生图

`marvis-image` 是图像生成模型，走 `/v1/images/generations`（OpenAI images 形状），不走 `/v1/chat/completions`。

### 在 magpie 里配置

1. 安装/升级插件后，模型列表里会出现 `marvis/marvis-image`
2. 打开 **设置 → 模型 → 生图模型**（图像生成），选择 `marvis/marvis-image` —— 不选或选「自动」时，magpie 可能会挑别的生图模型
3. 可选：在 **设置 → 模型 → 生图超时** 调整等待时间（默认 5 分钟，可设 1~60 分钟；插件自己轮询上限 15 分钟，到点由 magpie abort）
4. 要在 Agent 里用：在 magpie 的 **资源库** 把 **Magpie Image** 添加给对应 Agent（Claude Code / Codex / DSH 等；也可以在「生图模型」页面点「把 Magpie Image 添加给 Agent…」）。Agent 会得到 `generate_image` / `generation_result` 工具，图片默认保存在当前项目的 `generated-images/`，可以用 `path` 指定位置
5. 不通过 Agent 时，也可以直接调用 magpie 的 `/v1/images/generations`：

```bash
curl -s http://127.0.0.1:3425/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{"model":"marvis/marvis-image","prompt":"一只坐在窗台上的橘猫，水彩风","size":"1024x1024","n":1}'
```

返回 `{"created":…,"data":[{"b64_json":"…"}]}`（PNG base64）。

### 边界

- 生成较慢：实测 512×512 约 50 秒，尺寸越大越慢；Magpie Image 的工具调用约 20 秒没完成会先返回 id，再用 `generation_result` 等结果
- `size` 写 `宽x高`（如 `1024x1024`）；不写或写 `auto` 由上游自己定
- `n` 最多 4（逐个排队生成，时间翻倍）
- 不支持 `/images/edits`（返回 400）；Magpie Image 的 `reference_images` 编辑/合成也不可用
- 在对话里选 `marvis-image` 会返回本地 404（提示去「生图模型」里选）

## 常见问题

- **`429 risk_blocked`（4100404）**：上游设备级风控拦截，不是登录失效。插件不再做基于时间的长冷却，只保留设备级请求闸门（同一设备 2 并发、5 秒内最多 2 个发起点，超出的排队等待），撞到风控后 fail-fast，交回宿主换号或稍后重试；别连续重试，建议在供应商设置里把每分钟请求数（maxRPM）设为 20 左右。
- **登录过期**：重新走一遍「添加账号」的登录方式。
