# Modeldial

**在 magpie 里给每个模型一个分数。** 网关和全部供应商的模型，对照 [modeldial.com](https://modeldial.com) 的实测榜单排名、打分——编程、自主执行、文本、抗幻觉四个榜单随时切换，综合分与各项细分一目了然，看中哪个直接启用，看不上的随手关掉。

裸比比分数，比完就能动手：这就是它存在的意义。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="Modeldial 页面：模型按综合分排名，列出五轴评分、评测用时、费用，以及各供应商的启用开关" src="docs/screenshot-light.png">
</picture>

<img alt="文本榜：同一张表换成理解与写作的八个维度" src="docs/screenshot-writing.png">

<sub>截图中的供应商为演示数据，评分取自 2026-12-25 的 modeldial.com 榜单。</sub>

## 它帮你做什么

- **选型不再靠猜。** 四个榜单各有自己的评分维度，例如编程榜是后端工程 / 前端工程 / 自主交付 / 视觉审美 / 可维护性五轴，全部来自榜单的实测数据；附带的用时、费用与输出速度也是那次评测档位的数字（不是对各供应商分别测速或计费）。同一个模型被多个供应商同时提供时，它们会合并成一行对比，不让你在重复项里找不同。
- **不用切来切去。** 全部供应商的所有模型都在这一页——挑模型不必先回 Providers 页勾选、再去别处验证。
- **看中即启用，随手即停用。** 每个模型旁的开关直接改它在网关中的选中状态，**点了立即生效**，效果与你在 magpie 里手动勾选完全一样；写入成功但网关仍看不到该模型（被路由分组、订阅或裸 ID 设置限制）时，页面会直说。
- **点击模型名，看穿底细。** 名字点开就是 modeldial 详情页——每一道评测题的得分细节都在那里。
- **免费的，一眼看见。** 供应商免费提供或标价 $0 的模型带绿色「免费」标。
- **复制即用。** 模型 ID 旁的复制按钮给出可直接使用的模型 ID（`供应商/模型`），贴进任何 agent 的配置就能用。

## 安装

插件是 magpie 的页面插件：页面本体加一个只在本机运行的服务（`magpie.page.service`）。magpie 的 Bun 宿主随应用运行（默认如此）。任选一种安装方式，侧边栏「插件」分组里随即出现 Modeldial 页：

- **应用内**：插件 → 添加插件 → 填入本文件夹路径；
- **本地文件夹（CLI）**：`magpie plugin add <本文件夹的绝对路径>`；
- **npm**：`magpie plugin add npm:magpie-plugin-modeldial`；
- **GitHub**：`magpie plugin add github:mokeyjay/magpie-plugin-modeldial`。

第一次打开页面时，magpie 会按 `magpie.page.service` 把宿主拉起来（最多等 7 秒），不需要重开插件。

## 使用

- 点开侧边栏的 Modeldial 页即可；右上角刷新按钮重读网关与榜单；
- 顶部切换榜单：编程、自主执行、文本、抗幻觉；表头悬停可看该维度的含义与权重，排名悬停可看它在全榜的名次；
- 测过多个档位的模型带「N 个档位」按钮，点开可逐项比较各档位的分数、用时与费用；排名取最高分的档位；
- 右上角可按模型或供应商搜索，「仅已启用」只留下网关里开着的；
- 每个模型行下的开关对应它在网关中的选中状态；空闲时切走再切回，页面会自动重读外部改动；
- 模型名可点击，跳到它的 modeldial 详情页。

## 桌面与 magpie web

- **桌面窗口**：页面直接访问本机 `127.0.0.1:<端口>`。
- **`magpie web`**：页面由 magpie 反向代理到同一地址下的 `_magpie/service/`，与页面同源，因此从另一台电脑的浏览器访问也能用；服务本身仍只监听 `127.0.0.1`。

两种形态都由 magpie 自己决定，插件不需要、也不猜 `magpie.service` 之外的东西。

## 选项

服务端口默认 `3477`，可被插件选项 `port` 覆盖：

```
magpie plugin options <安装标识> '{"port":3483}'
magpie plugin options <安装标识>            # 查看当前选项
```

`<安装标识>` 与安装时写法一致（npm 名、`github:…` 或文件夹路径）。改选项后宿主会重启，重新打开页面即可。

## 已知限制

- **模型与榜单的对应是启发式匹配。** 有评分的模型按榜单排名展示；匹配不到的模型在评分可用时不显示（各榜收录的模型不同；modeldial 在编程榜上隐藏的模型，这里也不列），表格底部会注明数量。版本号与档位词（flash、pro、mini 等）必须一致才算同一个模型，写明的快照日期（如 1214）也必须一致；没写日期的按最新发布的一版算。榜单没有收录的版本不会借用相近版本的分数。
- **网关离线时**页面照常展示模型清单，但开关隐藏（没法写入）。
- **「已选中」与「网关可见」可能不同。** 开关改的是供应商的模型选集；路由分组、订阅资格、裸 ID 等设置会让选集里的模型仍不可见。写入成功但状态未变时页面会提示原因方向。
- **写入走 magpie 自己的 CLI**（`magpie provider models`），因此 UI 与 `magpie` 命令对同一供应商的选区改动以 magpie 自身的文件锁为准；插件内部对写入串行化。CLI 依次在 `MAGPIE_EXECUTABLE`、宿主旁边的 `magpie`、`PATH`、`MAGPIE_BIN_DIR`、平台安装路径（Windows 为 `%LOCALAPPDATA%\Programs\magpie\magpie.exe`，macOS 为 `magpie.app/Contents/MacOS/magpie`）中查找。

## 数据与安全

- 模型清单读自你**本机**（magpie 的网关与配置文件，只读）；评分来自 modeldial.com 的公开数据（CC BY 4.0，表格底部注明来源与发布日期），由本机服务拉取并缓存十分钟；厂商图标由服务代取并缓存，页面不直连外网。
- 服务的每个 `/api` 接口都要求页面内嵌的一次性 token；页面文档本身只回应导航请求，其他网页（包括其沙箱 iframe）读不到这份 token。插件服务重启后旧 token 失效，已打开的页面会自动重新载入并取得新的，排序与滚动位置保留。
- 页面脚本只从服务自身来源加载（CSP `script-src 'self'`），没有内联脚本；样式仍允许内联（进度条宽度等由脚本设置样式属性）。
- 服务只接受 `127.0.0.1` / `localhost` 的 Host（DNS rebinding 校验），浏览器端的调用只接受沙箱页面的 `Origin: null`。
- 插件不接触、不存储任何 API key；写操作不直接改你的配置文件。
- 复制模型 ID、打开 modeldial 详情页走 magpie 窗口自己的 `text.copy` / `url.open`：只在本页可见、由读者的点击触发。

## 卸载

应用内：插件 → 已安装 → 移除；CLI：`magpie plugin rm <安装标识>`（本地文件夹安装时用安装时的绝对路径）。

注意：经开关（即 magpie CLI）写入的模型选集会保留；要恢复原状，到 magpie 的 Providers 页调整勾选即可。

## 开发与发布

- 仓库根目录即本文件夹；推送到 GitHub 后给仓库加 `magpie-plugin` topic，magpie 的发现会把它列出来。
- `npm publish` 前先 `npm pack --dry-run` 核对内容；包内文件由 `files` 白名单决定。

## License

代码以 MIT 协议发布，见 [LICENSE](LICENSE)。

本仓库中的 Modeldial wordmark、micro 图标等品牌图形版权归其权利人所有，依据其许可用于本项目展示，**不在 MIT 协议覆盖范围内**；代码的 MIT 授权不构成对这些第三方图形的任何转授。