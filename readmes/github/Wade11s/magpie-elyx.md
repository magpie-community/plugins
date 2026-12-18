# Magpie Elyx Agent

单仓库、仅 GitHub 分发的 Magpie Agent 插件：让 **Elyx 的 Agent Provider 接入本机 Magpie Gateway**。安装时自动适配 macOS、Windows 和 Linux，不需要 npm，也不需要用户手动运行安装脚本。

```text
Elyx Agent
  │ OpenAI Chat Completions，loopback，无 API Key
  ▼
Magpie Gateway (/v1)
  │ 协议转换、路由组、故障切换、多账号
  ▼
各模型上游
```

## 一键安装

```bash
magpie plugin add github:Wade11s/magpie-elyx
```

也可以安装某个已发布标签：

```bash
magpie plugin add github:Wade11s/magpie-elyx#v0.3.0
```

安装后，在 Magpie 中明确连接，并重启 Elyx：

```bash
magpie elyx magpie
# 然后重启 Elyx，选择 Magpie Gateway 及模型
```

断开并恢复接管前的 Provider 配置：

```bash
magpie elyx disconnect
# 再次重启 Elyx
```

卸载插件前应先断开。

## 安装时如何自动适配平台

仓库同时声明两个入口：

```json
{
  "main": "./runtime.mjs",
  "magpie": {
    "agent": "./.generated/agent.mjs"
  }
}
```

1. `main` 在 Magpie 的 **Bun 插件宿主**中运行，可以访问 `process.platform`、环境变量和文件系统。
2. 运行时检测当前机器的 Elyx `userData`，在插件自己的 `.generated` 目录原子生成当前平台的 Agent。
3. Magpie 的文件监视自动加载生成结果，不需要运行安装器，也不需要 install script。
4. 平台、插件版本、源文件指纹和 `userData` 均未变化时不会重写文件，避免插件宿主反复重启；源码变化则只重新生成一次。

提交到仓库的 `.generated/agent.mjs` 是**安全占位**：`config` 为空，生成前不能写入任何位置。CI 也会检查占位文件，防止把开发机器的绝对路径误提交。

## 支持的目录

| 平台 | 自动检查的位置 |
| --- | --- |
| macOS | `~/Library/Application Support/Elyx`（含 Preview/Nightly） |
| Windows | `%APPDATA%\Elyx`（含 Preview/Nightly） |
| Linux | `$XDG_CONFIG_HOME/Elyx`、`~/.config/Elyx`、Flatpak `~/.var/app/design.elyx.app/config/Elyx`（均含渠道版本） |

只有**唯一存在**的目录会自动选中。找到多个目录或一个都没找到时，运行时会停止并列出候选路径，不会猜测写入。

可通过插件 options 指定确切目录：

```bash
magpie plugin options github:Wade11s/magpie-elyx '{"userData":"/absolute/path/to/Elyx"}'
```

或设置环境变量：

```bash
ELYX_USER_DATA="/absolute/path/to/Elyx"
```

WSL、Snap、MSIX、便携版和自定义 `--user-data-dir` 也可以使用这两种方式。含 `$` 的路径会明确拒绝，因为 Magpie 会展开 `$VAR`，无法保证按字面路径写入。

## 重要限制

1. **只允许 loopback Gateway。** 生成的 Provider 是 `keyless: true`，插件会拒绝 LAN/公网地址，也不会把 `gateway.key` 写入明文 JSON。远程 Magpie 请先建立 SSH 隧道，再使用本机回环地址。
2. **接管期间管理整个自定义 Provider 数组。** 连接后其他自定义 Provider 暂时让位，内置 Provider 不受影响；`disconnect` 会恢复原 Provider 数组和无关顶层设置。恢复后 JSON 内容一致，但 Magpie 可能规范化数组缩进。
3. **修改后重启 Elyx。** Elyx 1.0.1 在启动时读取配置；连接、断开或模型目录同步后都需要重启。
4. **安装目录必须可写。**运行时只写插件自己的 `.generated` 目录。Git 安装缓存通常可写；只读目录会明确报错。
5. **首次安装可能下载 Bun。**这由 Magpie 处理，可能增加等待时间。占位 Agent 在运行时生成前可能短暂记录未完成状态。
6. 如果需要**保留其他自定义 Provider 同时使用**，不要使用接管开关，改用下方的手动添加方式。

## 生成的 Provider

```json
{
  "providers": [
    {
      "id": "magpie",
      "name": "Magpie Gateway",
      "baseUrl": "http://127.0.0.1:3425/v1",
      "api": "chat-completions",
      "keyless": true,
      "headers": {
        "User-Agent": "Elyx magpie-elyx"
      },
      "defaultModel": "provider/model",
      "models": [
        {
          "id": "provider/model",
          "contextWindow": 200000,
          "maxOutputTokens": 32000,
          "images": true,
          "reasoning": true
        }
      ]
    }
  ]
}
```

- `contextWindow` / `maxOutputTokens` 只在 Magpie 给出正整数时写入，否则使用 Elyx 的默认值。
- `images` 映射图片输入能力；`reasoning` 由 Magpie 的 `efforts` 推导。
- 空模型目录、重复模型 ID、畸形 URL 和非回环地址都会拒绝写入。
- 显式 `User-Agent` 让无 Key 请求在 Magpie Usage 中归为 `elyx`。
- 不读取、不复制 Elyx 的登录态或加密凭据，不修改 Elyx 安装包。

## 手动添加方式（可与其他 Provider 共存）

1. 打开 Elyx 的 `Project Settings → Agents → Add Custom Provider`。
2. Base URL 填写 `magpie status --json` 所显示地址加 `/v1`，本机通常是 `http://127.0.0.1:3425/v1`。
3. Wire API 选择 `Chat Completions API`。
4. 仅限本机回环时，API Key 可填占位值 `magpie`；它会由 Elyx 加密保存。**不要用于 LAN 或公网地址。**
5. 点击 `Fetch Models`、选择模型并添加。此方式不会替换已有自定义 Provider。

## 可选的命令行安装器

自动化场景仍可使用现有 CLI，但 Git 一键安装不依赖它：

```bash
node scripts/install.mjs --user-data "/absolute/path/to/Elyx"
node scripts/install.mjs --no-add --user-data "/absolute/path/to/Elyx"
```

CLI 和运行时共用同一套目录检测、原子生成、标记比较与失败恢复模块。

## GitHub Actions

`.github/workflows/ci.yml` 在 `ubuntu-latest`、`windows-latest` 和 `macos-latest` 上执行：

- 全部单元、运行时和安装器测试
- JavaScript 语法检查
- `npm pack --dry-run` 内容检查（仅检查，不发布 npm）
- 安全占位检查，防止提交机器绝对路径

推送 `v*` tag 且全部矩阵通过后，工作流会创建对应的 GitHub Release。**不会执行 npm publish。**

## 开发验证

```bash
npm test
npm run check
npm pack --dry-run
```

当前测试覆盖配置映射、回环安全、Windows/Linux/macOS 路径、安装器冲突、原子故障恢复、运行时生成、源文件指纹更新、重复执行幂等、多 Profile 拒绝和占位文件安全。

## GitHub 渠道与收录

- 仓库 Topic 使用 `magpie-plugin`，使仓库可自动出现在 `Plugins → Discover → Unofficial`。Magpie 最多约每 10 分钟查询一次 GitHub。
- 当前不维护 npm 渠道，因此不使用需要同名 npm 包的外部 registry 收录路线。
- Git 安装直接读取仓库根目录；运行所需文件必须提交，不能只存在于本地构建目录。
- 插件图标内嵌在 `package.json` 的 `magpie.icon` 中（取自 Elyx 原应用图标的 256×256 PNG data URI），Git 安装和本地生成的插件使用同一图标。

## 参考

- Magpie 插件文档：<https://usemagpie.ai/docs/plugins>
- Magpie Agent plugins：<https://usemagpie.ai/docs/plugins#agent-plugins>
- 社区插件规则：<https://github.com/magpie-community/plugins>
- Electron `app.getPath()`：<https://www.electronjs.org/docs/latest/api/app#appgetpathname>
