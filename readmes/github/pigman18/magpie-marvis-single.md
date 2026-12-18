# magpie-marvis-single

> ⚠ **已废弃（2026-12-07），仅作技术参考。**
>
> 本仓库的请求形状、Beacon 出票、日志导入与续期逻辑已经全部并入多账号版
> **[pigman18/magpie-marvis](https://github.com/pigman18/magpie-marvis)**（0.2.59）。
> 新装请使用：
>
> ```bash
> magpie plugin add pigman18/magpie-marvis
> ```
>
> 本仓库不再更新、不再保证可用；保留它只是为了记录 single 的协议与设备指纹实现。

magpie / OpenCode 供应商插件：把**本机已经登录的腾讯 Marvis 客户端**接入 magpie 的模型选择器，
单账号、无需扫码、无需 API Key。

## 与旧版 magpie-marvis(0.2.58) 的区别

> 下表中的 single 修正**已全部并入 [magpie-marvis 0.2.59](https://github.com/pigman18/magpie-marvis)**。

| | magpie-marvis 0.2.58 | 本插件 |
|---|---|---|
| 账号 | 多账号（自己 OAuth 登录） | **单账号**（复用客户端登录态） |
| guid | 每个账号随机生成 | **本机真实设备 guid**（来自客户端登录态/日志） |
| 登录 | 扫码 / 粘贴回调 | **一键读取本机登录态** |
| 请求形状 | `scene=agent_chat`，MarvisExt 11 段 | `scene=chat`，MarvisExt 8 段（实测可用） |
| 续期 | 自建 refresh | 同端点，refreshToken 来自客户端 |

## 依赖

1. 本机装过 **Marvis Windows 客户端**并**至少登录过一次**（提供 beacon 四件套）。
2. 插件会按 `MARVIS_NATIVE_DIR` → 插件 `native/` → 客户端安装目录（取最高版本）自动找
   `beacon_napi.node` / `qimei.dll` / `beacon_sdk.dll` / `beacon_wrapper.dll`。

## 安装（已废弃，仅用于本地复现）

> 新装请使用 [pigman18/magpie-marvis](https://github.com/pigman18/magpie-marvis)。
> 下面的命令只用于复现本仓库的技术实现。

```bash
magpie plugin add ./magpie-marvis-single
magpie plugin login marvis      # 选「从本机 Marvis 读取登录态」
magpie plugin                   # marvis (腾讯 Marvis（单账号）, 7 models) signed in
```

## 预览

magpie 的「供应商编辑器 → 账号 → 用量」卡片里会显示你的**账号行与令牌额度**：

```
腾讯 Marvis（单账号）          Marvis · 55C0…B0C1
Deck: 腾讯 Marvis（单账号）
  令牌 · 9,965,662 可用 / 共 10,000,000   [令牌用量]
```

（实际以 magpie 界面排版为准；图标与额度来自上一节的实现。）

## 配置项（环境变量）

| 变量 | 作用 |
|---|---|
| `MARVIS_NATIVE_DIR` | 指定 `win32-native` 目录。默认插件按 `MARVIS_NATIVE_DIR` → 插件 `native/` → 客户端安装目录（取最高版本）的顺序找。**自定义安装/搬机器时用它**。 |
| `MARVIS_QIMEI36` | 指定设备 qimei36（默认从客户端日志抠） |
| `MARVIS_CLIENT_VERSION` | 覆盖写进 MarvisExt 的 clientVersion |
| `MARVIS_MAX_CONCURRENCY` | 并发（默认 1；上游按账号限频，别调大） |

### MARVIS_NATIVE_DIR 是什么、什么时候要设

`MARVIS_NATIVE_DIR` 指向 Marvis 客户端自带的 **`win32-native` 目录**，里面必须有四个文件：
`beacon_napi.node` / `qimei.dll` / `beacon_sdk.dll` / `beacon_wrapper.dll`（四件一起才有用）。

- **默认情况**：Marvis 装在 `C:\Program Files\Tencent\Marvis`（或本插件扫过的已知根目录），
  会自动取 `<版本号最高>` 的 `Application\<版本>\win32-native`，**不用设**。
- **自定义安装 / 搬到别的盘**：设
  `MARVIS_NATIVE_DIR=D:\Marvis\Application\1.60.3700.78\win32-native`
  指向那个具体目录（不要写成 `win32-native` 的上一级）。
- **找不到时的报错**：插件会在登录/请求时说「找不到 Marvis 客户端自带的设备指纹组件（缺 …）」，把
  该 `win32-native` 目录的值填进这个变量即可。

## 已知边界

- 只支持**单账号**：一台机器一个 `qimei36`，多台同时用同一指纹会被上游一起拒（403/4100404）。
- 上游会校验 `uskey` 是否由设备现算、`scene`/`login-type`/`MarvisExt` 是否匹配；改这些字段前先读
  `src/protocol.mjs` 顶部注释。
- 非官方插件，Marvis 接口随时可能变。

## 额度与图标

- `auth.usage` 与 magpie-marvis 的实现一致：读 `POST /v3/marvis_get_wallet`（只读），
  用 `src/quota.mjs` 的构造器生成窗口（`令牌用量` 数量型 + `冻结中` 文本型），
  卡片显示「X 可用 / 共 Y」，按北京时间每天 0 点重置。读不到时只显示错误文案，不影响对话。
- 图标沿用 magpie-marvis 的图标（PNG）：`assets/icon.png` 是源文件，
  `src/icon.mjs` 里是同一份 base64 data URI，`package.json` 的 `magpie.icon` 与之相同。
  三处必须一致。
- 从**文件夹**安装时，magpie 会在账号行标一个「开发」角标，表示这是本地开发安装；发布到 npm、
  或从 git 地址安装后不再显示。


