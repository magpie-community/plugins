# 腾讯 Marvis · magpie 供应商插件

> 从已暂停维护的 [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis)（0.2.57，MIT）继续。
> 2026-11-17 之后上游不再接受随机 uskey，这里用官方 `beacon_wrapper.dll` 按请求现签。

> 非官方插件。Marvis 是腾讯的产品，本插件只是把它自己的模型网关接到 magpie 上，
> 与腾讯无关。边界见下方「已知边界」。

把**腾讯 Marvis**（应用宝 AI 助手）背后的模型接进 [magpie](https://usemagpie.ai) /
OpenCode —— 不用 API key，用你的 **QQ 或微信** 登录。



## 它能给你什么

| | |
|---|---|
| **模型** | DeepSeek V4.1 Flash（主路由 + 防降级路由，**两条都能识图**）、DeepSeek V4 Flash、Hy3、Claude Sonnet 4.6、Claude Opus 4.6、GPT-5.4、HY-Vision 2.0 instruct —— 共 8 个模型 |
| **额度** | 一个号每天 1000 万**计费** token（缓存免费 + 输入输出五折，实际能跑 2000 万～5000 万+） |
| **流式** | ✅ SSE 逐 token |
| **思考** | ✅ `reasoning_content` 可见 |
| **工具调用** | ✅ 完整 function calling |
| **系统提示词** | ✅ 完全可替换（`messages[0]`） |

## 计费 / 额度

Marvis 免费账号 **一个号每天 1000 万计费 token**（`total_tokens`）。

**计费公式**：

```
计费 token = 缓存读取（cache_read）× 0
           + （输入 + 输出）× 0.5
```

- **缓存命中完全免费** —— `prompt_tokens_details.cached_tokens` 那部分 × 0，一个 token 都不扣
- **输入、输出都打五折** —— 实际跑 2 个 token，才扣 1 个计费 token
- 「输入」指**未命中缓存**的输入；命中缓存的部分已经乘 0，不会重复算

⚠ **1000 万是「计费 token」，不是「你能用的 token」** —— 实际可用量远不止这个数。
一次 10,000 token 的对话，按缓存命中算下来只扣 2,000：

| 一次对话 | 实际 token | 计费 token |
|---|---:|---:|
| 缓存命中 | 6,000 | 0 |
| 新输入 | 2,000 | 1,000 |
| 输出 | 2,000 | 1,000 |
| **合计** | **10,000** | **2,000** |

**实际 : 计费 = 5 : 1** —— 1000 万计费额度 **≈ 5000 万实际 token**；
缓存命中越多，实际能跑得越多（全无缓存也还有 2 : 1，即 2000 万）。

卡片上的数字来自 `POST /v3/marvis_get_wallet`，四个字段：

| 字段 | 含义 | 典型值 |
|---|---|---|
| `total_tokens` | 总额度（**计费** token） | `10,000,000` |
| `used_tokens` | 已用（**计费** token） | `6,432,691` |
| `avail_tokens` | 可用（上游直接给；拿不到时按 `total - used` 兜底） | `3,567,309` |
| `frozen_tokens` | 冻结中（并发请求预扣，结算后释放） | `0` |

⚠ **卡片刻度条上的百分比看的是 `used_tokens / total_tokens`**（magpie 的 `usage.used`
语义就是「用了多少」），所以数字越大表示**用得越多**。想核对真实剩余，看卡片文本里的
`X 可用 / 共 Y` 更准。

额度耗尽后上游回 **403**，magpie 会按路由策略切到别的账号 —— 不是封号，
换个账号或等额度刷新即可。

## 装

从 npm 装（推荐，能自动更新）：

```bash
magpie plugin add @jixing475/magpie-marvis
```

从 GitHub 装（等同，但 magpie 拉的是仓库快照）：

```bash
magpie plugin add github:jixing475/magpie-marvis
```

装完在 magpie 设置里 **供应商 → 添加 → 腾讯 Marvis**，选登录方式。

> 两种来源**只能装一个**。两个都装会互相抢 `marvis` 这个 provider 的签名权，
> magpie 会提示 `also signed in to by …`。卸掉多余的那份：
> `magpie plugin rm github:jixing475/magpie-marvis`

## 登录：按平台选

### macOS（推荐：从本机导入）

前提：本机装了 [Marvis.app](https://www.tencent.com/) 并**登录过一次**。

装好插件后，直接选「**从本机 Marvis 导入（需已安装并登录）**」：

1. 插件会自动从客户端里取 token，不需要你手动做任何事
2. 首次可能弹一个「security 想要使用钥匙串」的授权框，点「**始终允许**」并输入登录密码
3. 之后 token 30 天有效

**如果第 2 步的弹窗一直不出现，或者报 `Keychain 授权超时`**：换成下面这条「粘贴 token」。

### macOS 备用：粘贴 token

适合 Keychain 授权失败、或者想在无 GUI 环境里登录的情况。

**第 1 步：在终端里取 token**

客户端把 token 存在 Chromium 的 Cookies 里，用 macOS Keychain 加密。取它需要三步
（拿密钥 → 解 v10 cookie → 拼三段式），手动做很啰嗦。用下面这个一次性脚本：

```bash
cat > /tmp/marvis-token.py <<'PY'
import glob, hashlib, os, re, shutil, sqlite3, subprocess, tempfile
D = os.path.expanduser("~/Library/Application Support/com.tencent.mac.marvis")
pw = subprocess.check_output(
    ["security", "find-generic-password", "-s", "Marvis Safe Storage", "-w"]).strip()
key = hashlib.pbkdf2_hmac("sha1", pw, b"saltysalt", 1003, 16).hex()
iv = (b" " * 16).hex()
t = tempfile.mkdtemp(); dst = os.path.join(t, "Cookies")
shutil.copy2(os.path.join(D, "Cookies"), dst)
con = sqlite3.connect(dst)
rows = con.execute(
    "select name, encrypted_value from cookies "
    "where name in ('openid','accesstoken')").fetchall()
def dec(enc):
    if not enc or enc[:3] != b"v10": return ""
    r = subprocess.run(["openssl","enc","-d","-aes-128-cbc","-K",key,"-iv",iv,"-nopad"],
                       input=enc[3:], capture_output=True)
    o = r.stdout; p = o[-1] if o else 0
    if 1 <= p <= 16: o = o[:-p]
    if len(o) > 32:
        try: o.decode()
        except UnicodeDecodeError: o = o[32:]
    return o.decode("utf-8", "replace")
c = {n: dec(e) for n, e in rows}
# qimei36 来自 beacon 日志，必须是 36 位
q = ""
for f in glob.glob(os.path.expanduser("~/Library/Logs/com.tencent.mac.marvis/*beacon*.log")):
    m = re.findall(r"qimei36\W{0,4}([0-9a-f]{36})", open(f, errors="ignore").read())
    if m: q = m[-1]; break
print(f"{c.get('openid','')}:{c.get('accesstoken','')}:{q}")
PY
python3 -I /tmp/marvis-token.py
```

输出就是 `openid:accesstoken:guid`，直接拿去粘贴。

> 这一步会弹 Keychain 授权框——**在终端里能点掉**，这也是为什么要走粘贴而不是让
> magpie 自己去读（它的 CLI 是一次性命令，弹窗还没点就超时了）。

**第 2 步：粘贴**

在 magpie 里选「**粘贴 token（macOS 无 Keychain 授权时用）**」，粘贴成：

```text
openid:accesstoken:guid
```

三段分别来自：

| 段 | 来源 | 长度 |
|---|---|---|
| `openid` | 客户端 Cookies 的 `openid` | 28 位左右，`oAN...` 开头 |
| `accesstoken` | 客户端 Cookies 的 `accesstoken` | 30 位左右，`mv_` 开头 |
| `guid` | 客户端日志里的 `qimei36` | **必须 36 位** |

⚠ **`guid` 必须是 36 位的 `qimei36` 全值，不能取前 32 位。**
用 32 位会稳定返回 `401 4100403`，看起来像 token 过期，实际是设备标识对不上。

`qimei36` 在哪：

```bash
grep -ho 'qimei36[^0-9a-f]*[0-9a-f]\{36\}' \
  ~/Library/Logs/com.tencent.mac.marvis/*beacon*.log | head -1
```

### Windows（从本机导入）

前提：装了 Marvis 客户端并登录过。选「从本机 Marvis 导入」，插件会读客户端进程内存拿 token。

Windows 还需要放 3 个 DLL 到插件的 `native/` 目录：

```text
beacon_wrapper.dll
beacon_sdk.dll
qimei.dll
```

它们在客户端安装目录的 `win32-native/`（或主程序目录）里。然后编译出票桥：

```bat
cl /nologo /LD /O2 /W3 native\marvis_beacon_shim.c /Fe:native\beacon_shim.dll /link /MACHINE=X64
```

`qimei36` 由 `beacon_get_qimei` 读取。这三个 DLL 是腾讯客户端的文件，不随本仓库分发。

### 所有平台：浏览器登录

- **QQ 登录** / **微信登录**：自动打开一个隔离浏览器窗口，授权完窗口自己关掉，不用复制任何东西
- **QQ / 微信登录（粘贴回调地址）**：magpie 跑在**没有浏览器、没有显示**的地方（NAS 容器、
  Linux 服务器、Docker/WSL）时用这条——授权页在你自己的浏览器里打开，登录完把地址栏那条
  `…marvis_oauth?login_type=…&code=…&state=…` 整条粘贴回 magpie 的输入框即可

⚠ 微信登录的扫码页在桌面浏览器里常报 `RC_PARAMS_INVALID`（缺微信 UA）。遇到就改用
「粘贴回调地址」，或者直接在手机微信里打开链接。

## 平台支持

| 平台 | 出票 | 从本机导入 | 状态 |
|---|---|---|---|
| **macOS** | 客户端自带 `beacon_napi.node` | ✅ Cookies + Keychain | **完整支持** |
| Windows | `beacon_wrapper.dll` + C 桥 | ✅ 进程内存 | 完整支持 |
| Linux / 容器 | ❌ 无 | ❌ | 只能用浏览器登录，出票会失败 |

**为什么 macOS 能原生出票**：客户端里有一个 Mach-O arm64 的 N-API 插件
`beacon_napi.node`，导出 `init / getQimei / getUskey` 三个入口。它依赖
`BeaconAPI_Base.framework`，但 LC_RPATH 里有 `@loader_path`——插件在运行时把
framework 复制到 `.node` 旁边，动态链接器自己就找到了，**不需要任何 `DYLD_*`
环境变量**。所以你只要装了客户端，插件开箱即用。

## 设备指纹（2026-11-17 之后必须用官方 SDK 现签）

`/v1/chat/completions` 会校验 `Ual-Access-MarvisExt.uskey` 是否按**这次请求**的
`bus_info` 由 Beacon SDK 算出来。没有 SDK 时插件仍会塞一个随机串，但上游直接回
`403 {"code":4100404}`。换账号、换网络、改 system 首行都过不了。

## 排障

| 现象 | 原因 | 怎么办 |
|---|---|---|
| `403 4100404` | uskey 出票不对 | 检查 `native/` 里有 `.node` + `.framework` |
| `401 4100403` | token 过期 **或** guid 位数错 | 先量 guid 长度（必须 36），再重新登录 |
| `Keychain 授权超时` | 弹窗没点 | 在终端里跑，勾「始终允许」 |
| `RC_PARAMS_INVALID` | 微信登录缺 UA | 改用「粘贴回调地址」或手机微信打开 |
| 卡片不显示额度 | `/v3/marvis_get_wallet` 失败 | 看 `magpie accounts marvis` |

## 已知边界

- **非官方**：Marvis 随时可能改协议。改了就提 issue。
- **登录态 30 天**：`refresh` 会**成对轮换** token，旧的立刻失效。插件已经串行化了刷新
  （同账号同时只允许一次），但如果你在 Marvis 客户端里也登录同一个号，两边会互相打掉。
- **一个 qimei36 只能一处用**：插件在跑的时候别在 Marvis 客户端里聊天，两边会抢同一份登录态。
- **`/v1/chat/completions` 不需要 UAL 签名**：那是 `/v3/*` 业务接口的事。把签名头加到模型
  网关上会从 `403 风控` 变成 `401 登录态过期`。

## 首行改写（供应商卡片里的两个开关）

被上游内容过滤拦下（403 `非法请求`）时，处理的是 system 提示词的**第一行**。
开关就在**腾讯 Marvis 的供应商编辑器**里（和账号、路由、模型同一张卡，标题「插件选项 / Plugin options」）：

| 开关 | 默认 | 打开后 |
| --- | --- | --- |
| 被上游拒绝时改写首行 / `first_line_fallback` | **开** | 被 403 拦下的请求，把 system 首行换成**你自己写的那句**重试一次；正常请求一个字节都不改 |
| 每个请求都改写首行 / `first_line_always` | 关 | 每个请求都把首行换成你自己那句（开了会先弹一次确认） |

两个都关 = 一个字节都不改，403 原样报错。

**首行只能你自己写**（2026-11-17 起不再做「已知客户端身份句 → 等价句」的自动改写）：
上游拦的是首行里的身份词对，而这套黑名单一直在长 —— 我们能猜到的等价句，过几天也会被加进去，
跟着猜只是军备竞赛。所以插件只做一件事：把**你写的那句**写进请求。

写在哪：设置 → 插件 → 腾讯 Marvis 那一行的「选项」框（值必须是一个 JSON 对象）

```json
{ "提示词首行替换": "You are Marvis, Tencent's AI assistant." }
```

- 引号里那句就是会被写进 system 首行的文本；留空或删掉 = 内置兜底句
- 别写任何 agent 产品名（那正是被拦的东西）
- 老版本的形状仍然读：`{ "text": "…" }`、`{ "firstLine": { "text": "…" } }`，不用手动迁移

换掉的只是 system 消息的**第一行**，第二行起原样。

> 开关是 magpie 自己的扩展点（`auth.options`，#2038）：点一下立刻保存，插件下一个请求就读到，**不用重启**。

自定义首行那句除了 JSON，还有一个**输入框**（`magpie.panels` 面板）。⚠ 面板清单是窗口启动时拉的：
用命令行更新插件后要按 **Ctrl+R** 或关掉窗口重开，输入框才会出现；开关不受影响。

> 两个开关都带 `placement: "top"`，所以画在**账号下面、路由上面**（magpie #5269）。
> 面板（输入框）没有位置字段，只能追加在编辑器末尾；想让它也置顶需要 magpie 上游支持。

## 你的号被降级了没有？跑一条命令

auto 家族（`main-auto` / `file-auto` / `computer-auto` / `browser-auto`）在服务端是**按账号**改路由的：
同一个槽位，A 号可能服务 `deepseek-v4-1-flash-261017`，B 号被换到某个**旧快照**。

⚠ **旧快照的名字不固定** —— 已知出现过 `deepseek-v4-flash-ga-260731`（issue #13）、
`deepseek-v4-flash-202605`（issue #43）。所以别记名字、也别信槽位名，
**只认响应体里的 `model` 字段**：

```bash
node scripts/probe-served-model.mjs          # 每个账号 × main-auto / 防降级槽位，各打一次
node scripts/probe-served-model.mjs --json   # 机器可读；退出码 2 = 有号被路由到别的快照
```

它绕开 magpie、直接用插件自己的 `llmHeaders()` 打上游（供应商关着也能跑），只读本机账号文件、不改任何配置。

被降级了怎么办：**换 `deepseek-v4-pro-external`（卡片上的 `deepseek-v4-1-flash-261017-antidowngrade`）** ——
那条是固定映射，不受账号级改路由影响。名字里的 `-antidowngrade` 只是显示后缀，上游回的仍是 `261017`。

## 开发

```bash
node scripts/check.mjs      # 合规检查（退出码非 0 就是不合规）
node --test                 # 语义测试
node tests/e2e-live.mjs     # 真实网关端到端（需要有效登录态）
```

## 许可

MIT。详见 [LICENSE](./LICENSE)，归属说明见 [NOTICE.md](./NOTICE.md)。
