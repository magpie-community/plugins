# 云知声 U Plan（magpie 插件）

把 [云知声 MaaS](https://maas.unisound.com/admin/subscript) 的订阅（U Plan / Token Plan）接进 magpie：
登录、拉模型、显示积分用量。

## 登录

两种方式，任选一种：

1. **云知声账号密码**：填手机号和密码，插件自己去云知声登录（密码按官网同样的方式 AES 加密后提交）。
2. **浏览器登录**：点一下自动打开浏览器到云知声订阅页，登录后按 F12 → Network → 任意 `manager` 开头的请求 → 复制请求头里的 `cookie`，粘回 magpie。

云知声没有开放 OAuth，所以无法做到「授权后自动回传」，最后一步仍需粘贴 Cookie。

登录信息只保存在本机的 magpie 登录文件里（`plugin-auth.json`，权限 600）。

## 用量

用量卡片显示：

- **5 小时积分池**：已用 / 总量、剩余百分比、距离刷新的倒计时
- **每周积分池**：同上，按 7 天周期
- 有 Token Plan 时额外显示**本周期 Credits**

赠送额度不显示。积分池用完后 magpie 会自动把这个账号排在后面。

## 模型

固定两个，都是官网明确走 OpenAI 兼容对话接口的：`u2-flash`、`u2-med`。

不拉取 `/v1/models`，也不硬编码其他模型。要加模型，在供应商页面点「添加模型 ID」。

## 安装

```bash
magpie plugin add magpie-unisound-auth
magpie plugin login unisound
magpie quota
```

应用里：插件 → 发现 → 搜「unisound」，或在「云知声 U Plan」那一行登录。

也可以直接打开链接：`magpie://plugin?name=magpie-unisound-auth`

从本地文件夹调试时：

```bash
magpie plugin add "/你的路径/云知声"
```

## 说明

- 推理接口：`https://maas-api.unisound.com/v1`（OpenAI 兼容），API key 取自订阅信息。
- 管理接口：`https://maas.unisound.com`（Cookie 鉴权）。
- Cookie 过期后用量会提示「登录已过期」，重新登录即可。
