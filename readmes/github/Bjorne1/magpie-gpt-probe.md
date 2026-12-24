# GPT Probe（GPT 降智检测）— Magpie 插件

一款面向 [Magpie](https://github.com/yetone/magpie) 的原生侧边栏检测插件，用于一站式检测接入的官方或第三方 GPT 供应商是否存在静默降智、偷换底层模型或能力阉割。

> 打开页面**零后台请求**，所有检测均按需手动触发；复用 Magpie 网关的 `X-Magpie-Account` 账号锁定能力，无需填写任何 API Key。

## 核心能力（三级漏斗 + 短接省 Token）

| 层级 | 检测原理 | 适用场景 | 预估消耗 |
|---|---|---|---|
| **L1 · 硬信号探针** | 改造自 `codex-probe`：`top_p` 采样参数偏移检查（`1.0` vs `0.98`）+ 内存合成 0.5 秒 440Hz→880Hz WAV `input_audio` 音频模态识别（兼容 Responses & Chat Completions，并识别上游剥离音频的伪 200 回复） | 官方订阅账号日常体检、第三方第一道门禁 | 极低（~90 新增 tokens） |
| **L2 · 行为指纹识别** | 接入 [Dubias (`lmfpd-sdk`)](https://lm.ikale.io/docs/principles) 本地离线算分，通过整数抽样分布识别底层真实模型；参考指纹库按需缓存到本地，API Key 与回复不出本机 | 第三方中转验真（防止伪造 `top_p` 或单独转发音频） | 中等（1 轮 ~700 / 3 轮 ~2000 tokens，流式早停） |
| **L3 · 视觉盲测** | 生成单文件 HTML/SVG 动画（默认「长腿青蛙骑自行车 2D 动画」，**支持自定义修改提示词并持久化保存**），在隔离沙箱 iframe 中多账号并排播放与导出 | 怀疑被压低思考深度或激进量化时人眼终审 | 较高（按需开启） |

- **短接省流**：多选组合（如 `L1 + L2` 或 `L1 + L2 + L3`）时，默认在 L1 判定降智或失败后立即停止该账号后续层，节省后续 token。
- **思考强度分离配置**：L1 / L2 默认 `low`（省流提速），L3 默认 `medium`（可自由调整）。
- **多账号并发检测**：支持单选或多选多家服务商/账号并发体检与横向对比。

## 安装方式

要求 Magpie 支持 `page.service`（建议最新桌面版）以及 Bun 运行时。

```bash
# 从 GitHub 直接安装
magpie plugin add github:Bjorne1/magpie-gpt-probe

# 或在 Magpie 客户端中搜索安装：
# Plugins → Discover → 搜索 "GPT Probe" 或 "magpie-gpt-probe"
```

安装后在 Magpie 左侧边栏打开 **GPT 降智检测**，或在任意 Provider 菜单中点击 **检测 GPT 降智**。

## 插件选项（可选）

可在 Magpie 插件设置中配置：

```json
{
  "port": 3496,
  "gateway": "http://127.0.0.1:3425"
}
```

## 本地开发与测试

```bash
bun install
bun test
bun run dev
```

## 致谢与参考

- [yetone/magpie](https://github.com/yetone/magpie)
- [ninehills/codex-probe](https://github.com/ninehills/codex-probe)
- [Ikaleio/dubias (`lmfpd-sdk`)](https://github.com/Ikaleio/dubias)

## License

MIT
