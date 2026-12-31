# magpie-redact-aliases

在 magpie 窗口里编辑脱敏替身词和密钥规则——`settings.json` 的 `redactAliases`（词 → 上行替身）与 `redactRules`（密钥前缀/正则）不用再登录机器手改 JSON 文件了。

## 它做什么

magpie 的脱敏（Settings → Privacy）里，用户词表 `redactWords` 里的每个词上行时会被换成 `{{TERM_…}}` 占位符。装了带 `redact-aliases` 补丁的 magpie 构建（见下）之后，这个表里写了映射的词改用指定的替身词上行、回程自动还原——但这张表没有网页编辑入口，只能改 `settings.json`。

这个插件就是那个入口：一个页面插件，行对行编辑：

- 每行是一个词 + 它的替身（留空 = 继续用占位符）；
- 词本身也能直接改：改名即旧词删除、新词加入词表，替身跟随到新词；把词框清空则删掉这个词；
- 词表里还没有替身的词也能直接在这里加一行（词会上行脱敏名单，替身可空）；
- 在 Privacy 页删掉的词，其替身留着不动、显示为「休眠」（不生效、不挡保存）；在本页点「删除」则词和替身一起删干净，不保留；
- 「复制」把整张表（词表与密钥规则）复制为 JSON 对象 `{"words":[…],"rules":[…]}`（一条一行，如 `{"word":"…","standIn":"…"}`；休眠行带 `"dormant":true`，替身为空写 `""`；规则带 `"prefix"` 或 `"regex"`）；在另一台 magpie 上点「导入…」粘贴回来即可。「导入…」也接受每行一条：整行只是一个词，或 `词=替身` / `词<Tab>替身`（表格粘贴，只含词）。粘贴时实时预览将新增、将改替身的词行与将新增的规则，点「导入」只改本页草稿，点「保存」才写入 settings.json；已有词替身相同（或只给了词）跳过，不同则改成粘贴的替身，新词加为新行；已有规则（名称+模式相同）跳过，新规则加为新行；
- 页面下半部分是密钥规则（`redactRules`）：每行是名称 + 前缀或正则。规则必须只命中 `shapeOf` 能同形的值（字母、数字、`-`、`_`、`.`；至少 8 字节；有可识别的密钥前缀或数字；可替换的字母数字至少 6 个）——字符组或字面量里出现冒号、加号、斜杠、等号等无法同形的字符会直接拒绝。新增或改过的规则还必须填一个真实样例密钥，页面用它验证规则命中且可同形后才允许保存（样例只用于校验，不写进 settings.json）；未改动的旧规则没有样例也能保存。服务端同样按 `redact.CheckRules` 与 `shapeOf` 的镜像校验，拒绝时不写文件。
- 保存前用网关自己的校验规则（与 `redact.CheckAliases` 同步）整表校验：替身不能含引号/空格、不能长成占位符形状、两个词不能共用一个替身、替身不能等于原词或本身也是个被脱敏词等。通过了才写文件，拒绝的理由原样显示在页面上——不会写出一份让下次网页保存被拒的坏表。

插件页面在沙箱 iframe 里（`connect-src 'none'`），什么都请求不了，所以它做的第一件事是把自己的帧跳转到插件的本地服务（127.0.0.1）根地址——编辑页本身由服务在根路径提供（带服务自己的 CSP），页面的请求走相对地址 `api/state`。服务只碰 `settings.json` 的 `redactWords`、`redactAliases` 与 `redactRules` 三个键，写回用临时文件 + rename 原子替换，保留原文件权限（0600）。网关每个请求都重读 `settings.json`，所以保存后下一个请求即生效，不用重启。

## 前置要求

网关必须是带 `redactAliases` 支持的 magpie 构建（cli-tools 的 `magpie/redact-aliases.patch`，即 zydou/magpie-binary 的构建）。原生 magpie 不认识这个字段：脱敏不会用替身，且下次网页保存设置时会把它丢掉。替身不设最短长度是该构建 `54e6ef9`（`minAliasLen = 0`）之后的行为；再旧的构建里 3 字符替身能用但会挡网页保存，建议用新构建。

## 安装

```sh
magpie plugin add github:zydou/magpie-redact-aliases
```

或本地目录：

```sh
magpie plugin add /path/to/magpie-redact-aliases
```

在 magpie 的 Plugins 页把这个插件打开（On），窗口侧栏 Plugins 组里就有「脱敏替身词」页。卸载 = 在 Plugins 页关掉（服务随宿主重启停掉），表已经写进 `settings.json`，关掉插件后已保存的映射照常生效。

## 安全说明

- 这是 page + service 型插件：宿主侧 JS 在 magpie 的 Bun 宿主进程里，工作目录就是 `settings.json` 所在目录，能按当前用户身份读写本机文件——这是 magpie 对 hooks 与 page service 的既定模型，Plugins 页在开启前会明示「can read local files」。只应安装你信任的代码。
- 服务只回传 `redactWords`、`redactWordsAnyCase`、`redactWordsWhole`、`redactAliases`、`redactRules` 五个键给页面，其余设置（密钥、地址等）从不离开服务进程。
- 服务校验 Host 必须是本机回环名、Origin 必须缺失或为 `null`（沙箱帧），别的网站从浏览器里打 `127.0.0.1` 端口会被拒。
- 服务与网页设置保存并发的瞬间理论上可能互相覆盖（与手改 JSON 同样风险）；服务是读-校验-原子写一条龙，窗口很短。

## 配置

只有一个选项，服务端口：

```jsonc
{ "port": 3487 }
```

在 Plugins 页插件的 Options 里改（`magpie.page.service.option`）。页面连服务时：`magpie web` 下走 magpie 的代理（按此选项解析），桌面窗口直连 `127.0.0.1` 的这个端口。

## 开发

```sh
bun test   # 替身与规则的校验逻辑 + 服务的读写/拒绝用例
```

Bun 直接跑 TypeScript-free 的纯 mjs，无构建步骤。
