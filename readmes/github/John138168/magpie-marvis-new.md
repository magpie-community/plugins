**这是 Linux 版，不是 Windows 版。**

# 腾讯 Marvis · magpie 供应商插件（Linux 版）

> **派生自 [pigman18/magpie-marvis](https://github.com/pigman18/magpie-marvis)**（v0.3.1，MIT）。
> 本仓库 `magpie-marvis-new` 是它的 **Linux 版**：修掉 Linux 上的浏览器探测 bug，加了
> `uskeyUrl` 选项，并补上 Linux 的出票（uskey）部署方式与脚本。原版的功能、协议、模型列表都与上游一致。
>
> 非官方插件。Marvis 是腾讯的产品，本插件只是把它自己的模型网关接到 magpie 上，与腾讯无关。
> 动手前请先读文末「已知边界」。

把 **腾讯 Marvis**（应用宝 AI 助手）背后的模型接进 [magpie](https://usemagpie.ai) —— 不用 API key，
用你的 **QQ / 微信** 登录。

## Linux 版改了什么

1. **修了「找不到 Chromium 内核浏览器」的 bug**：上游在 Linux 上把候选写成了
   `~/.config/google-chrome/chrome`（那是 profile 目录，不是浏览器），所以 `findBrowser()` 永远返回
   null。现在会找 `google-chrome-stable` / `chrome` / `chromium` / `brave-browser` 等真实二进制
   （`/usr/bin`、`/usr/local/bin`、`/snap/bin`、`$PATH`、`/opt/google/chrome/chrome`）。
2. **新增插件选项 `uskeyUrl`**：在 magpie 供应商卡片「选项」的 JSON 里填一行
   `"uskeyUrl": "http://127.0.0.1:4617/uskey"`，不用再去写 `native/uskey-url.txt` 或环境变量。
   优先级：选项 `uskeyUrl` → `MARVIS_USKEY_URL` → `native/uskey-url.txt`。
3. **Linux 出票文档**：Linux 加载不了 Windows 的 Beacon SDK，出票走外部服务。
   - **本机出票（推荐）**：用 Android 版的 `libqimei.so`（Marvis APP 里提取），按
     [Marvis-proxy-public](https://github.com/yy158358/Marvis-proxy-public) 的 local / qemu 通道跑出票服务；
     仓库里附了桥接脚本 `tools/uskey-local-linux.py`。
   - **另一台 Windows 出票**：`tools/uskey-server.mjs` + `tools/uskey-server-windows.bat`。
4. 重写了这份 Linux 版 README。

## 装

```bash
magpie plugin add John138168/magpie-marvis-new
```

装不上就手动下 ZIP，解压到 magpie 的
`~/.config/magpie/plugins/node_modules/magpie-marvis-new/`。

装完在 magpie 里 **供应商 → 添加 → 腾讯 Marvis**。

> 如果你原来装过原版 `magpie-marvis`，先 `magpie plugin rm magpie-marvis` 再装这个，别两个一起装。

## 登录（QQ / 微信）

- **QQ / 微信登录**：自动开一个隔离的 Chromium 窗口（Chrome/Chromium 都行）→ 授权完窗口自己关
- **粘贴回调地址**：magpie 跑在没有浏览器/显示的机器时用：授权页在你自己的浏览器打开，登录完把
  地址栏里 `…marvis_oauth?login_type=…&code=…&state=…` 整条贴回 magpie

登录成功后卡片上能看到账号（如 `QQ·大哥哥`）和每日额度（1000 万计费 token）。

## 关键一步：出票（uskey）

每次请求插件都要拿当前 `busInfo` 现签一张 **uskey**（设备指纹票），否则上游 `4100404` 风控。
签发它需要腾讯的 Beacon SDK，而 Windows 的原生文件（`beacon_napi.node` 等 4 个是 PE 二进制）
Linux 加载不了。所以 Linux 上要有一个「出票」的地方，然后把地址填进插件选项的 **`uskeyUrl`**：

```
magpie → 供应商 → 腾讯 Marvis → 选项（JSON）：
{
  "uskeyUrl": "http://127.0.0.1:4617/uskey"
}
```

### 方式 A（推荐）：本机出票 —— Android libqimei

不用 Windows、不用第二台机器。原理：Android 版 Marvis APP 里的 `libqimei.so` 能出票，
[Marvis-proxy-public](https://github.com/yy158358/Marvis-proxy-public) 已经把本机出票通道做好了：

| 本机 | 出票通道 |
|---|---|
| Linux aarch64 | `local`（直接加载 libqimei.so + 垫片） |
| Linux x86_64 | `qemu`（仓库自带 qemu-aarch64 + aarch64 glibc + 垫片，需内核允许执行异构 ELF） |
| Android / Termux | `local` |

步骤：

```bash
# 1. 拉 Marvis-proxy-public（里面自带 qemu / bionic 垫片 / libqimei_patched.so）
git clone https://github.com/yy158358/Marvis-proxy-public

# 2. 准备好 qimei36（36 位十六进制）。没有就从它的 tools/qimei36_gen.py 申请一枚
export MARVIS_QIMEI36=<36位十六进制>

# 3. 用本仓库的桥接脚本起一个「出票服务」（POST /uskey，兼容插件）
MARVIS_PROXY_DIR=~/Marvis-proxy-public python3 tools/uskey-local-linux.py --port 4617

# 4. 自检
curl http://127.0.0.1:4617/health
```

`/health` 返回 `{"status":"ok","uskey":true,"qimei36Length":36,...}` 就可以把
`http://127.0.0.1:4617/uskey` 填进 `uskeyUrl`（或写 `MARVIS_USKEY_URL`）。

> 这一步的资产（libqimei.so、qimei36）来自腾讯客户端，不随本仓库分发；做法与细节看
> Marvis-proxy-public 的 README（`deploy/check.py` 可以体检本机能不能出票）。

### 方式 B：另一台 Windows / 虚拟机跑 `uskey-server`

在那台 Windows 上装 Marvis 官方客户端（`https://marvis.qq.com/download/exe`，要带浏览器 UA 下载，
否则 567；安装时点「一键安装」），然后：

1. 找到安装目录的 `win32-native`：`beacon_napi.node`、`beacon_sdk.dll`、`beacon_wrapper.dll`、`qimei.dll`
2. 在 Windows 的 magpie 插件目录里装一份本插件（或原版），把这 4 个文件拷到插件的 `native\` 目录
3. 双击 `tools\uskey-server-windows.bat`（等价于
   `node tools\uskey-server.mjs --host 0.0.0.0 --port 4617`），保持窗口开着
4. 自检 `http://127.0.0.1:4617/health` → `"native": true`、`qimei36Length` 36 左右

然后 Linux 这边把 `uskeyUrl` 填成 `http://<windows-ip>:4617/uskey`
（VirtualBox NAT 下宿主机是 `10.0.2.2`）。

> Marvis 客户端本身不用一直开着 —— 它只用来提供那 4 个 native 文件。

### 方式 C：不想装插件？

[Marvis-proxy-public](https://github.com/yy158358/Marvis-proxy-public) 本身是一个
OpenAI 兼容代理（自出票），可以直接当 magpie 的普通上游，不用这个插件。

## 验证

```bash
# 1. 出票服务
curl http://127.0.0.1:4617/health

# 2. 经 magpie 网关跑一条
curl -s http://127.0.0.1:3425/v1/chat/completions \
  -H "Authorization: Bearer magpie" -H "Content-Type: application/json" \
  -d '{"model":"marvis/deepseek-v4-flash-ga-260731","messages":[{"role":"user","content":"hi"}],"max_tokens":20}'
# → 200，正常出字
```

## 常见问题

| 现象 | 原因 / 解决 |
|---|---|
| `没有找到可用的 Chromium 内核浏览器` | 上游的 Linux bug，本仓库已修。确认装了 chrome / chromium 且在 `$PATH` 或 `/usr/bin` |
| `503 header_unavailable` | 出票失败：出票服务没起、`uskeyUrl` 没填对、地址不可达 |
| `503` + `4100404 请求被风控拦截` | uskey 是随机/伪造的，或轮换太快。用真出票服务，别用 `MARVIS_ALLOW_RANDOM_USKEY` |
| `/health` 里 `native:false`（方式 B） | Windows 那台缺 `native/` 的 4 个文件 |
| `/health` 里 `uskey:false`（方式 A） | 本机出票通道没就绪：看 Marvis-proxy-public 的 `deploy/check.py` 体检 |
| `context deadline exceeded`（额度卡片） | 出票服务慢/不可达时的连带现象，先解决出票 |

## 环境变量

| 变量 | 作用 |
|---|---|
| `uskeyUrl`（选项，不是 env） | 出票服务地址，优先级最高 |
| `MARVIS_USKEY_URL` | 同上（环境变量） |
| `native/uskey-url.txt` | 同上（文件） |
| `MARVIS_ALLOW_RANDOM_USKEY=1` | 随机 uskey 兜底，仅开发用（上游必 4100404） |
| `MARVIS_QIMEI36` | 设备 qimei36（36/40 位） |
| `MARVIS_CLIENT_VERSION` | 客户端版本（MarvisExt / Beacon init 用） |
| `MARVIS_CLIENT_ROOT` / `MARVIS_NATIVE_DIR` | 仅 Windows：Marvis 客户端目录 |

## 已知边界

- **非官方**：Marvis 随时可能改协议，改了就提 issue。
- **跨平台**：`native/` 的 4 个文件是 Windows 二进制；Linux 必须走外部出票（方式 A 或 B）。
  「从本机 Marvis 导入」登录路也只在 Windows 可用。
- **登录态 30 天**：token 刷新是成对轮换的，插件已串行化；在 Marvis 客户端里登同一个号会互踢。
- **额度**：免费账号每天 1000 万计费 token（缓存命中免费，输入输出五折）。
- 腾讯的客户端文件 / `libqimei.so` / `qimei36` 属于腾讯资产，**不要打包进本仓库**，让用户从自己的
  客户端里取。
- 代码基于上游（MIT，见 `LICENSE`），协议细节、模型清单、面板等看上游文档
  （`GUIDE.md` / `FIX-4100404.md` / `CHANGELOG.md`）。
