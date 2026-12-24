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
在任一 Agent 里选这个模型、发一句 3D 模型描述即可：插件用已保存的 Cookie 调 3D Studio 的文生3D 接口
POST /api/game3d/geometry_generation/text2geometry_v2（modelVersion v3.6，面数 2,000,000，4K 纹理），
再用 POST /api/game3d/general_info/get_works_list 轮询 worksId 的 pipelineStatus，完成后把
modelInfo.geometryGenerationRsp 的 glbUrl / fbxUrl / plyUrl / 封面 URL 返回给 Agent。
当前只开 文生3D（text2ModelV3.6，1 次 1 个模型）；图片/多视图类模型需要上传图片，未开放。
注意：同一账号有任务在跑时再提交会 429（errNo 200013 提交的任务过多），等 pipelineStatus=2 再提交；一次约 3–7 分钟，消耗 1 次今日生成次数。

## 不选模型也能用（普通对话模型 + 工具）
不用把模型选择器切到「混元3D 文生3D」。选任意普通对话模型，只要 Magpie 的 MCP 路由开着，插件的 3 个工具会通过「插件工具」MCP 服务器（`/mcp/magpie/tools`，服务器名带插件短名前缀）自动出现在 Agent 的工具列表里。对 Agent 说「用混元3D 生成一个…」，它会调 generate → 拿 worksId → 调 status 轮询到 pipelineStatus=2。不会消耗 3D 模型之外的对话额度。

## 生成工具
- hunyuan3d_generate：参数 prompt 必填。按已登录账号顺序尝试，成功返回该账号和 worksId。
- hunyuan3d_status：参数 worksId，返回 get_works_list 的该任务数据。
- hunyuan3d_quota_snapshot：返回最近一次聚合快照 JSON。

## 它显示什么
POST https://3d.hunyuan.tencent.com/api/3d/quotainfo，body {"sceneType":"3dCreations"}。totalQuota 今日总次数，remainQuota 今日剩余次数（网页端生成闸门只看它），consumeQuota 今日已用，date 额度日期。
映射成 Magpie 用量窗口：used% = (totalQuota - remainQuota) / totalQuota × 100；amount/limit/unit = 已用次数/总次数/次；resetsAt = 次日 0 点（北京时间）。

## 注意
生成会消耗该账号的今日生成次数。已实测：有效 Cookie 走 text2geometry_v2 提交成功（worksId）→ get_works_list 轮询到 pipelineStatus=2 → 返回 glbUrl/fbxUrl/plyUrl，全程约 3–7 分钟。旧 /api/3d/creations/generations 已废弃（400 configInfo not found）。
