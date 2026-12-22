# hunyuan3d

Magpie 插件：腾讯混元3D 网页端「今日生成次数」的用量显示、全账号聚合面板与生成工具。

## 功能
- 模型调用（Agent 直接用）：模型选择器里出现「腾讯混元3D → 混元3D 文生3D」（模型 id text2ModelV3.6）。任何 Agent 选它发一句文字描述，插件就调用网页端 3D 生成并等结果。
- 每个账号的额度窗口（auth.usage）：magpie quota / 用量卡里显示 今日生成次数、已用、剩余、重置时间。
- 用量 › 概览 底部「混元3D 额度总览」面板：把该 provider 下所有登录账号的额度按窗口名+单位相加，显示总剩余/总量与账号数（每 8 秒刷新；快照由宿主写 panel/live.js，页面只读）。
- 三个工具（magpie tools 里可见）：hunyuan3d_quota_snapshot、hunyuan3d_generate、hunyuan3d_status。

## 安装与多账号
```bash
magpie plugin add github:a995835683-creator/opencode-hunyuan3d-quota
# 或在 Magpie 插件页 → 发现 → 非官方插件·GitHub 找 opencode-hunyuan3d-quota（https://usemagpie.ai/p/github/a995835683-creator/opencode-hunyuan3d-quota）
magpie plugin login hunyuan3d
magpie plugin login hunyuan3d --account 账号B   # 再登一个账号；每个账号各登一次
magpie quota
```
## 登录（推荐：网页登录）
1. 在 Magpie 插件页的账号登录里点「腾讯混元3D 网页登录」。
2. 插件会自动打开专用的 Chrome 登录窗口：在窗口里点「登录」→ 用微信扫码 / QQ / 邮箱登录。
3. 登录成功后会自动保存这个账号并关闭窗口，不用复制 Cookie。
再登一个账号：重复点「腾讯混元3D 网页登录」登另一个账号即可；所有账号的额度会自动加进聚合面板。

高级方式：登录方式里仍可选「高级：粘贴网页 Cookie」手动粘贴。浏览器登录 https://3d.hunyuan.tencent.com → 开发者工具 → Network → 点任意 api/3d/quotainfo 请求 → Request Headers → 复制 Cookie 整行。Cookie 过期就重新登录。

## 模型调用（Agent 直接用）
登录账号后，Magpie 的模型选择器 / 供应商页会出现「腾讯混元3D → 混元3D 文生3D」。
在任一 Agent 里选这个模型、发一句 3D 模型描述即可：插件会用它已保存的 Cookie 调用网页端
/api/3d/creations/generations（带签名），轮询 /api/3d/creations/detail，把 result 里的 modelUrl3d 等 JSON 返回给 Agent。
当前只开 文生3D（text2ModelV3.6，1 次 1 个模型）；图片/多视图类模型需要上传图片，未开放。

## 生成工具
- hunyuan3d_generate：参数 prompt 必填，count 1-4（默认 1），modelType 默认 text2ModelV3.6。按已登录账号顺序尝试，成功返回该账号和 creationsId。
- hunyuan3d_status：参数 creationsId，返回 /api/3d/creations/detail 的数据。
- hunyuan3d_quota_snapshot：返回最近一次聚合快照 JSON。

## 它显示什么
POST https://3d.hunyuan.tencent.com/api/3d/quotainfo，body {"sceneType":"3dCreations"}。totalQuota 今日总次数，remainQuota 今日剩余次数（网页端生成闸门只看它），consumeQuota 今日已用，date 额度日期。
映射成 Magpie 用量窗口：used% = (totalQuota - remainQuota) / totalQuota × 100；amount/limit/unit = 已用次数/总次数/次；resetsAt = 次日 0 点（北京时间）。

## 注意
生成会消耗该账号的今日生成次数。有效 Cookie 的真实生成链路未实测（[存疑]），接口与签名从前端包取证；无 Cookie 实测 HTTP 401。
