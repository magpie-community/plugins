# magpie-kt-agent

Pick a model for [KohakuTerrarium](https://terrarium.kohaku-lab.org/) (KT) on
[Magpie’s Agents page](https://usemagpie.ai/docs/plugins#agent-plugins) or with
`magpie kt`. Version 0.2.0 targets [KT 3.0.0](https://github.com/Kohaku-Lab/KohakuTerrarium/releases/tag/v3.0.0).
Tested with Magpie 0.1.7890 on Windows.

[中文说明](#中文说明)

## Install and use

If you used 0.1.x, see [Upgrading](#upgrading-from-01x) first. Start Magpie or
`magpie serve` and use a model listed by `magpie models kt`.

```powershell
magpie plugin add github:FHfanshu/magpie-kt-agent
magpie models kt
magpie kt auto/deepseek-v4.1-flash
kt model show magpie-kt/kt
```

The row appears when `kt` is on PATH or `~/.kohakuterrarium` exists. Reopen Magpie
if the row is missing. Start a **new KT session** to use the selection. Installing
alone leaves the current model in place.

The plugin uses `~/.kohakuterrarium/llm_profiles.yaml`. It sets `default_model` to
`magpie-kt/kt` and manages `backends.magpie-kt` and `presets.magpie-kt.kt`.
Keep these two entries for the plugin. Your existing `magpie` provider and its
presets keep their own gateway and credentials.

- KT 3 can use a local Magpie gateway without a key. If the gateway requires
  authentication or you run KT 2.2, select a model first and run
  `kt login magpie-kt` with a **gateway key**. The plugin never writes a key
  into the model file or copies one from another provider.
- A gateway ID such as `auto/deepseek-v4.1-flash` is stored as the model value.
  Known context sizes set both `max_context` and `context_window`. Missing context
  and output limits fall back to 500,000 and 65,536 tokens respectively.
- The default reasoning effort is `high` for IDs containing `flash` and `medium`
  otherwise, only if listed by the model. Select another advertised level in KT
  with a selector such as `magpie-kt/kt@reasoning=low`. The OpenAI-compatible
  backend sends it as `extra_body.reasoning_effort`.

## Upgrading from 0.1.x

1. If connected, run `magpie kt disconnect` **before** removing the old plugin.
   This restores the previous default and the original `magpie` gateway.
2. If the old plugin left an empty `kt: {}` under `presets.magpie`, back up
   `llm_profiles.yaml` and remove just that empty entry. KT 3 rejects it when
   saving settings. Keep any preset that contains a model.
3. Remove the old plugin with `magpie plugin rm github:FHfanshu/magpie-kt-agent`
   (or its original local path), then install and select a model as above.
   Update explicit references to the plugin preset from `magpie/kt` to `magpie-kt/kt`.

## Disconnect or uninstall

```powershell
magpie kt disconnect
# Optional, to remove the plugin as well
magpie plugin rm github:FHfanshu/magpie-kt-agent
```

Disconnecting restores the previous default and removes the managed preset as
a unit. An empty provider section `magpie-kt: {}` can remain under `presets`.
KT 3 can save this layout. Run `npm test` in the checkout for the mapping tests
(no dependencies).

## 中文说明

这个插件让你在 Magpie 的 Agents 页或命令行里给 KohakuTerrarium 选模型。
0.2.0 已用 Windows 上的 Magpie 0.1.7890 和 KT 3.0.0 验证。

### 从 0.1.x 升级

旧插件仍在接管模型时，先执行 `magpie kt disconnect` 恢复原来的默认模型和网关，
再用 `magpie plugin rm github:FHfanshu/magpie-kt-agent` 卸载。通过本地文件安装的，
卸载时改用原路径。

如果旧版在 `~/.kohakuterrarium/llm_profiles.yaml` 的 `presets.magpie` 下留下了
`kt: {}`，KT 3 保存设置时会报错。先备份文件，只删除这个空条目，保留有模型的预设。
显式引用旧插件预设的地方需将 `magpie/kt` 改成 `magpie-kt/kt`。

### 安装和使用

保持 Magpie 运行。下面的模型只是示例，以 `magpie models kt` 列出的 ID 为准。

```powershell
magpie plugin add github:FHfanshu/magpie-kt-agent
magpie models kt
magpie kt auto/deepseek-v4.1-flash
kt model show magpie-kt/kt
```

只安装不会切换当前模型。如果 Agents 页没有出现 KohakuTerrarium，重新打开 Magpie。
选好模型后，在 KT **新建会话**使用。运行 `magpie kt disconnect` 可恢复原来的默认模型。

- 插件管理独立的 `backends.magpie-kt` 和 `presets.magpie-kt.kt`，原有 `magpie`
  服务商和手动添加的模型继续使用各自的配置。
- KT 3 可以免密连接本机网关。网关要求认证或使用 KT 2.2 时，选好模型后用
  `kt login magpie-kt` 单独保存网关密钥。插件不会把密钥写进模型配置。
- 名称含 `flash` 的模型默认选 `high`，其他模型默认选 `medium`。模型没有该档时
  省略默认值。可在 KT 里选择模型支持的其他档位，如 `magpie-kt/kt@reasoning=low`。
- 断开后可能留下空的服务商分组 `presets.magpie-kt: {}`。KT 3 可以正常保存这种配置。
