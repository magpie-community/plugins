# my-privacy-rules

零外部依赖的 Magpie 本地 `privacyRules` 脱敏插件，采用 **「一次编译多平台静态引擎 + 外挂 JSON 热重载规则」** 架构。
同一插件目录可直接在 **macOS (`arm64`)** 和 **Linux Docker 容器 (`arm64` / `amd64`)** 中运行。

## 目录结构

```text
my-privacy-rules/
├── package.json                 # 符合 Magpie 官方规范的插件清单（不含 main/exports）
├── Makefile                     # 一键测试、三平台静态编译、清单同步
├── go.mod                       # 零第三方依赖（仅 Go 1.22 标准库）
├── bin/
│   ├── detect                   # POSIX /bin/sh 多平台自动分发入口
│   ├── detect-darwin-arm64      # macOS arm64 静态二进制
│   ├── detect-linux-arm64       # Linux arm64 静态二进制（Docker on Apple Silicon）
│   └── detect-linux-amd64       # Linux amd64 静态二进制（常见 Linux 服务器）
├── cmd/detect/                  # CLI 入口（--rules / --validate / --check / --sync-manifest / --version）
├── internal/
│   ├── protocol/                # Magpie stdin/stdout 小端序二进制协议
│   ├── validator/               # 内置校验器与过滤原语注册表
│   ├── engine/                  # 多目录外挂规则加载、热重载、预筛、上下文与冲突消解
│   └── manifest/                # package.json 生成与一致性校验
├── rules.d/                     # 内置外挂 JSON 规则目录（免重编译热更新）
│   ├── 10-cn-pii.json           # 中国及港澳台个人隐私
│   ├── 20-finance-pii.json      # 金融与支付（银行卡 / CVV / IBAN / SWIFT）
│   ├── 30-ai-llm-keys.json      # AI / 大模型平台 API 密钥
│   ├── 40-cloud-devops-secrets.json # 云厂商 / 代码托管 / SaaS / Webhook
│   ├── 50-auth-infra.json       # 私钥块 / JWT / Auth Header / DB 密码 / 高熵赋值 / 内网 IP / MAC
│   ├── 60-crypto.json           # 加密私钥与钱包地址
│   └── 90-local.json            # 个人/公司私有扩展、overrides、全局白名单
└── testdata/cases.json          # 数据驱动正例/反例回归测试集
```

## 安装到 Magpie

### 通过 GitHub 安装（推荐，配合公开通用规则 + 私有外挂目录）

```bash
magpie plugin add github:<你的GitHub用户名>/<仓库名>
# 或指定版本 tag：
magpie plugin add github:<你的GitHub用户名>/<仓库名>#v0.1.0
```

仓库已包含预编译的三平台静态二进制（`bin/detect-*`）、`icon.svg`、`LICENSE` 及 GitHub Actions 工作流：
- `.github/workflows/ci.yml`：每次 Push / PR 自动校验零外部依赖、跑 `go test -race`、基准测试、三平台交叉编译、规则与 `package.json` 同步校验。
- `.github/workflows/release.yml`：推送 `v*` 标签自动打包 `my-privacy-rules-<tag>.tar.gz` 与 `SHA256SUMS.txt` 并发布 GitHub Release。
- 在 GitHub 仓库 Topics 中添加 `magpie-plugin`，即可被 Magpie「发现」页收录。

### 本机 macOS
```bash
magpie plugin add ./my-privacy-rules
```

### Docker 容器中的私有规则外挂（与公开仓库完全解耦）

将个人/公司敏感规则（内部域名、私有 token 前缀等）放在容器持久化卷 `/config/magpie/privacy-extra-rules/` 中，**不要提交到公开仓库**：

```yaml
environment:
  MAGPIE_PRIVACY_EXTRA_RULES_DIR: /config/magpie/privacy-extra-rules
```

- 即使该目录启动时**尚不存在或为空**，插件也会正常启动；一旦创建目录并写入 `*.json` 文件，就会自动热重载生效。
- 推荐在私有 JSON 中复用已有分类（如 `"label": "CUSTOM"`），这样连 `package.json` 都不用改，升级公开仓库插件也不会覆盖你的私有规则。

示例 `/config/magpie/privacy-extra-rules/99-private.json`：
```json
{
  "rules": [
    {
      "id": "private-acme-sk",
      "label": "CUSTOM",
      "priority": 90,
      "score": 0.98,
      "prefilter": { "contains_any": ["acme_sk_"] },
      "regex": "\\b(acme_sk_[A-Za-z0-9_-]{16,})\\b",
      "capture_group": 1,
      "not_placeholder": true
    }
  ],
  "overrides": {
    "infra-private-ip": { "enabled": false }
  },
  "global_allowlist": {
    "exact": ["my-internal-safe-word"]
  }
}
```

`bin/detect` 是纯 POSIX `/bin/sh` 入口脚本，会自动按 `uname -s` / `uname -m` 调用对应平台的静态二进制（`CGO_ENABLED=0`），兼容 Alpine / Debian / Ubuntu。

## 免重编译扩展规则

### 1. 在已有分类下新增规则 / 覆盖 / 白名单
- 直接编辑 `rules.d/90-local.json`，或放在 `MAGPIE_PRIVACY_EXTRA_RULES_DIR` / `--extra-rules-dir` 指定的目录中。
- `package.json` 已默认开启 `--reload --quiet`：文件修改后自动热重载，平时不产生多余 stderr 日志；若新规则有语法或正则错误，会输出错误到 `stderr` 并**保留上一版有效规则**，不会中断脱敏。

### 2. 新增全新的 `label`（在设置页多一个中文开关）
依然**不需要重编译** Go 二进制，运行：

```bash
make sync
```

然后在 Magpie 中重新加载该插件即可。

## 支持的 CLI 参数与环境变量

| 参数 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `--rules` | — | `false` | 启动 Magpie stdin/stdout 二进制协议 |
| `--rules-dir` | `MAGPIE_PRIVACY_RULES_DIR` | `rules.d` | 主规则目录 |
| `--extra-rules-dir` | `MAGPIE_PRIVACY_EXTRA_RULES_DIR` | 空 | 可选附加规则目录（合并覆盖主目录） |
| `--reload` | `MAGPIE_PRIVACY_RELOAD` | `false`（manifest 传 `--reload`） | 开启文件变更热重载 |
| `--quiet` | `MAGPIE_PRIVACY_QUIET` | `false`（manifest 传 `--quiet`） | 静默常规 reload 日志（保留错误/警告） |
| `--validate` | — | `false` | 校验所有规则与 `package.json` 一致性 |
| `--check` | — | `false` | 从 stdin（或 `--text`）扫描并输出 JSON 结果 |
| `--sync-manifest` | — | `false` | 将规则中的 `categories` 同步回 `package.json` |
| `--version` | — | `false` | 输出插件版本号 |

## 内置校验器（在 JSON 中通过 `validator` / `validators` 引用）

- `luhn`：银行卡号 / IMEI（自动忽略空格与 `-`）
- `gb11643`：18 位中国大陆居民身份证（含出生日期与校验位）
- `gb32100`：18 位统一社会信用代码
- `hkid`：香港身份证（支持全角/半角括号及无括号）
- `twid`：台湾身份证 / 新式统一证号
- `iso3779`：17 位车架号（VIN）
- `iban`：国际银行账号（MOD-97）
- `bech32`：Bech32 / Bech32m（Bitcoin SegWit/Taproot、Cardano、Cosmos 等）
- `base58check`：Bitcoin 风格 Base58Check（Tron `T...`、BTC Legacy `1.../3...` 等）
- `jwt_valid`：JWT Header/Payload Base64URL 与 JSON 结构校验
- `not_placeholder`：过滤重复字符、简单序列及常见占位词（`example`、`changeme`、`YOUR_` 等）

## 常用命令（`Makefile`）

```bash
make test    # 运行全部单元测试（含 -race）
make bench   # 运行多场景基准测试
make build   # 交叉编译 darwin/arm64、linux/arm64、linux/amd64 静态二进制
make sync    # 同步并校验 package.json
make all     # 依次执行 test + build + sync
```
