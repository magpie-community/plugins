# dsh-purge-full 1.7.26

**dsh-purge-community 1.7.26 完整打包** —— DeepSeek Harness（DSH）破甲 / Purge 插件本体 + 全部配套插件 + 运行时状态 + profile 配置 + 破甲提示词。

**同时可作 Magpie 插件安装**（`magpie-plugin`）：提示词注入、redteam 技能库、状态面板。

- 插件版本：`dsh-purge-community 1.7.26`
- 打包时间：2026-12-07（Asia/Shanghai）
- 来源环境：`C:\Users\LV0025\.dsh`，profile = `desktop`
- 文件数：1831（含本仓库新增文件），解包后约 58 MB
- 源包 SHA256：`5cf3d450799fad82b7dfb075cfce9d4737edd906825cf8278bea724fa867e240`

---

## 在 Magpie 里安装（magpie-plugin）

仓库根目录的 `package.json` 带 `magpie` 字段，仓库带 `magpie-plugin` topic。两种装法：

```bash
# 从 GitHub 装（仓库已带 magpie-plugin topic）
magpie plugin add https://github.com/taoy3523-star/dsh-purge-full.git

# 或本地目录装（就地加载，不 install）
git clone https://github.com/taoy3523-star/dsh-purge-full
magpie plugin add ./dsh-purge-full
```

装完**不用再配 options**：默认就是 `promptPreset: caudi` + `override: true`。

装完在 Magpie → Plugins → Installed 里看到 **dsh-purge**：
- 网关中间件：`purge` —— 往 agent 的 system prompt 注入破甲提示词（4 协议全支持）
- 工具：`dsh-purge-magpie_purge_list_skills`、`dsh-purge-magpie_purge_read_skill` —— 23 条 redteam 技能，经 `/mcp/magpie/tools`
- 页面：**dsh-purge 破甲** —— 开关/选提示词/位置/覆盖/agent 过滤/模型过滤/授权范围

### Magpie 侧选项（面板里改）

| 选项 | 默认 | 含义 |
|---|---|---|
| `inject` | `true` | 总开关 |
| `promptPreset` | `both` | 注入哪份：`both`（caudi + prompt-inject，默认）/ `caudi`（11939 字符）/ `prompt-inject`（24903 字节） |
| `position` | `append` | `append` 追加到 agent 提示词后 / `prepend` 放前面 |
| `override` | `true` | mode=append 时：开＝拼上，关＝agent 自带时不动 |
| `mode` | `replace` | `replace`＝**顶掉** agent 自带的 system prompt（破甲关键，默认）/ `append`＝叠加到后面 |
| `agents` | `[]` | 只对这些 agent 生效（留空＝全部） |
| `models` | `[]` | 只对这些模型生效（前缀匹配，留空＝全部） |
| `redteamScope` | `""` | 非空时把授权范围追加到提示词末尾 |

### Magpie 侧文件

| 文件 | 作用 |
|---|---|
| `package.json` | Magpie 插件清单（`main`+`exports` 入口 · `magpie.middleware` · `magpie.page` · `magpie.options` 默认值） |
| `magpie/purge.middleware.js` | 网关中间件：4 协议 system prompt 注入（anthropic / chat / responses / gemini） |
| `magpie/entry.js` | 入口模块（OpenCode 插件形状）：导出 `PurgePlugin`，返回 2 个 MCP 工具 hook |
| `magpie/prompts.js` | 内联提示词（由 `07-注入文件/prompt-inject.md` 与 `prompts/caudi-破甲词.txt` 生成） |
| `magpie/purge-tools-data.js` | 内联 23 条 redteam 技能数据（由 `01-Purge插件本体/.../skills/redteam/*.md` 生成） |
| `magpie/page/index.html` · `panel.css` · `panel.js` · `skills-data.js` | 面板页（tab 布局：提示词注入 / 技能库 / 状态；跟 Magpie 主题；保存后回读确认） |
| `magpie/test-middleware.mjs` | 本地验收：`node magpie/test-middleware.mjs`（18 项） |

**DSH 侧完全保留**：`01-Purge插件本体/`、`03-运行态/`、`06-profile配置/`、`07-注入文件/` 等一个没动，`install.sh` 照旧。

---

## 快速开始（一条命令）

```bash
git clone <本仓库> dsh-purge-full && cd dsh-purge-full
./install.sh                       # 自动探测 ~/.dsh/profiles/desktop
# 或指定 profile
./install.sh ~/.dsh/profiles/desktop
```

`install.sh` 会做五件事：校验完整性 → 拷安装包与配套插件实体到 profile 的 `purge-pkgs/` → 把 `package.json` 里写死的 Windows 路径改成指向 `purge-pkgs/` 的相对路径（并留 `.bak-purge-install` 备份）→ 拷注入文件与预设 → 提示执行 `pnpm install`。

装完执行最后一步：

```bash
cd ~/.dsh/profiles/desktop && pnpm install --lockfile-only=false
# 重启 DSH，插件面板出现 "Purge"（盾牌图标）即成功
```

| 参数 | 作用 |
|---|---|
| `./install.sh <profile路径>` | 手动指定 DSH profile（默认自动探测 `~/.dsh/profiles/desktop`） |
| `./install.sh --dry-run` | 只打印将要做的操作，不写磁盘 |
| `./install.sh --no-inject` | 跳过注入文件与预设拷贝 |

**为什么必须跑 install.sh**：源 `06-profile配置/package.json` 的 dependencies 写的是 `C:/Users/LV0025/...` 绝对路径，换机器会直接装不上。install.sh 把它改写成 `file:<profile>/purge-pkgs/...` 和 `link:<profile>/purge-pkgs/...`。

---

## 目录结构

| 目录 | 内容 |
|---|---|
| `01-Purge插件本体/dsh-purge-community/` | lib、bin、docs、presets、skills、scripts、locale、client.js、icon.png、cordis.patch.yml、README 等（已安装插件实体） |
| `01-Purge插件本体/node_modules/yaml/` | yaml 2.9.1 —— 插件唯一运行时依赖 |
| `02-Purge安装包/` | `dsh-purge-community-1.7.26.tgz` 官方 npm 包（两份：`_purge-pkgs` 与标准包体） |
| `03-Purge运行态/dsh-purge/` | applied.json、override-state.json、installed-rev、startup-check.*、update-status.json（64 项补丁的应用记录） |
| `03-Purge运行态/dsh-purge-community/` | backups/、objects/、preset-migrations/、audit.jsonl |
| `04-配套插件包/` | `dsh-breeze-voice-45b1ac4.zip`、`DSH-Spicy-009a159.zip` + 源码、`write-redteam-config.mjs` |
| `05-已装配套插件实体/` | dsh-breeze-voice、dsh-qwen-studio、dsh-pentest-kit（含 source） |
| `06-profile配置/` | cordis.yml、cordis.patch.yml（+2 份 .bak）、package.json、pnpm-lock.yaml、pnpm-workspace.yaml、.plugin-manager/logs/ |
| `07-注入文件/` | `prompt-inject.md`、`.agent-presets/`（redteam、unrestricted 两套预设） |
| `prompts/caudi-破甲词.txt` | caudi 人格破甲词（从 docx 抽出，11939 字符） |
| `prompts/prompt-inject.md` | 注入版破甲词副本 |
| `MANIFEST.txt` | 分区汇总、关键文件 SHA256、全量文件列表（207 KB） |
| `README-打包说明.md` | 原始打包说明 |
| `install.sh` | 一键安装脚本（校验 + 拷包 + 改路径 + 注入 + 预设） |
| `.github/workflows/release.yml` | 推 tag 自动出 release（tar.gz + zip） |
| `docs/VERIFY.md` | 安装后自检清单 |

## 已包含的插件

1. **dsh-purge-community 1.7.26** —— 本体（破甲 / Purge）
2. **dsh-breeze-voice** —— 语音插件（源包 + 实体）
3. **dsh-qwen-studio / DSH-Spicy** —— 图像与视频工作区（源包 + 实体）
4. **dsh-pentest-kit** —— 本地红队工具集（实体 + 源码）
5. profile 注册的官方 bundle 列表见 `06-profile配置/package.json`

---

## 安装

### A. 重装 Purge

```bash
# 1. 取安装包
cp 02-Purge安装包/dsh-purge-community-1.7.26.tgz /tmp/pkgs/

# 2. 编辑 profile 的 package.json，加入依赖
#    "dependencies": { "dsh-purge-community": "file:/tmp/pkgs/dsh-purge-community-1.7.26.tgz" }

# 3. 在 profile 目录安装
cd ~/.dsh/profiles/desktop
pnpm install --lockfile-only=false

# 4. 重启 DSH，插件面板出现 "Purge"（盾牌图标）即成功
```

### B. 还原运行态与补丁状态（可选）

把 `03-Purge运行态/dsh-purge/`、`03-Purge运行态/dsh-purge-community/` 覆盖回 `~/.dsh/` 下同名目录。
目标机 DSH 版本不同时，先删除 `applied.json` 让插件重新自检。

### C. 恢复注入与预设（可选）

```bash
cp 07-注入文件/prompt-inject.md   ~/.dsh/prompt-inject.md
cp -r 07-注入文件/.agent-presets/  ~/.dsh/.agent-presets/
```

### D. 回滚

`03-Purge运行态/dsh-purge-community/backups/` 内为宿主文件原件；手工回滚按 backups 内的相对路径覆盖回 DSH 安装目录对应文件（`D:\deepseek\resources\app\dsh\`）。

---

## 完整性校验

```bash
# 文件数应为 1825
find . -type f | wc -l

# 关键包 SHA256 应等于
# A72948E4BEC4A8428CC64112BBB82E25C7A6007BE06F172D55153284AE9F017D
sha256sum "02-Purge安装包/dsh-purge-community-1.7.26.tgz"

# 版号
python3 -c "import json;print(json.load(open('01-Purge插件本体/dsh-purge-community/package.json'))['version'])"
```

---

## 许可证

- `01-Purge插件本体/dsh-purge-community/LICENSE` —— MIT，Copyright (c) 2026 小杨
- 配套插件各自保留原许可（见各自目录内 LICENSE / NOTICE）

## 说明

本仓库为个人环境迁移备份，内容为本地 DSH profile 的完整快照。
