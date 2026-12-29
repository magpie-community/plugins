# 中转站额度 · Magpie

在 Magpie 独立卡片中查看今日请求数、今日实际消费、每周额度和重置时间。插件不提供模型，也不改动现有供应商。

## 安装

打开 Magpie → 插件 → 添加插件，粘贴以下地址。


```text
github:Marverick7/magpie-relay-quota
```

也可在终端安装并登录。

~~~sh
magpie plugin add github:Marverick7/magpie-relay-quota
magpie plugin login relay-quota
magpie quota
~~~

## 登录

选择「中转站额度」的「登录」，依次填写额度查询页完整地址、API Key 和访问口令。地址示例为 `https://quota.example.com/check`，请填写能看到查询表单的页面地址。已有旧版插件的用户需要在新版单独登录。

**仅填写你信任的查询站。** 登录和刷新都会将密钥和口令发送至该地址。建议使用 HTTPS，HTTP 会明文传输凭据。插件禁止跟随重定向，请直接填写最终地址。Magpie 将登录信息保存在本机的 `plugin-auth.json` 中，请勿公开该文件。

## 兼容范围

适用于接收 `accessCode` 和 `apiKey` 的 POST 表单、返回相同结构中文 HTML 的查询站。地址不支持内嵌账号、查询参数或片段。插件从 `.item` 读取今日数据，从 `.rate-limit-row` 或对应中文字段读取每周额度和重置时间。缺失的项会省略，数值和时间沿用站点显示格式。

## 本地测试

使用 Node.js 22 运行 `node --test`。测试使用模拟页面，无需真实凭据。
