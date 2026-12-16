# Jet Hub

把 deepseek-harness-codearts 的路由中枢原样装进 magpie：内嵌 cordis 容器运行本体，复用其账号池、静默续期、积分选号与本地 OpenAI 兼容网关，凭据直接共用 DSH 的 `.credentials.yaml`，不依赖 DSH 进程。

装上之后，magpie 的供应商列表会多出 32 家渠道，用的是你在 DSH 里已经登录好的那批账号 —— 不需要重新登录，也不需要复制凭据。

## 安装

```sh
magpie plugin add github:Johorion/magpie-Jet-Hub
```

## 本次更新

- vendor 同步到上游 6e40c8e（0.3.0-rc.1）
- 新增 QuWork、Today 两家渠道
- 测试夹具改用相对时间（原写死的 2026-11-30 已过期）
