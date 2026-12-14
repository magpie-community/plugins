# DeepSeek Harness 原生会话标题

在 DSH 中启用这个可选的 Cordis 插件后，发送消息就会更新 DSH 侧栏的会话标题。比如「修复登录」先显示为「(进行中) BUG-修复登录」，收到「测试通过」的回复后更新为「(已完成) BUG-修复登录」。进度由本地规则估算。

本插件使用 DSH 的 `sessionTitle` 服务，无需额外的模型调用。它在 DSH 内独立运行，覆盖该配置下的本机会话，即使消息没有通过 Magpie。手动命名的会话沿用 DSH 的固定标题。主动使用 DSH 的「重新生成标题」会解除固定。标题可能包含提问片段，并由 DSH 随原生会话保存。

## 安装

1. 使用支持 `sessionTitle.register` 和 `sessionTitle.refresh` 的 DSH。本地验证版本为 `0.2.1-rc.2`。将插件放在稳定目录，保持 `native/dsh/index.mjs` 与插件根目录的 `title-policy.mjs` 的相对位置。
2. 在要启用的 DSH 配置目录中查看 `cordis.yml`，找出正在使用的标题提供器。默认是 `session-title-llm`，启用实验性多轮标题时通常是 `optional-session-title-all-prompts`。DSH 仅允许一个提供器。保留 `session-title` 服务和其他插件。
3. 备份同目录的 `cordis.patch.yml`。将下面的片段追加到现有 YAML 列表，按实际情况替换第一项的提供器 ID 和文件绝对路径。如果没有启用其他提供器，省去第一个条目。生成的 `cordis.yml` 无需修改。

```yaml
- id: session-title-llm
  disabled: true
- insert:
    - id: smart-title-dsh
      name: 'F:/AI/magpie-smart-title/native/dsh/index.mjs'
```

4. 完成正在进行的任务后重新打开 DSH。新建会话发送「修复登录」，检查左侧栏出现进度标题。手动修改标题，再发一条消息，确认保留手动命名。

## 停用和恢复

从该配置的 `cordis.patch.yml` 中仅删除刚添加的片段，保留其他改动，重启 DSH。原有标题提供器会恢复。历史会话已生成的标题仍然保留。仅停用 Magpie 中的插件不会停用该 DSH 插件。

## 验证

源码目录下运行 `node --test native/dsh/dsh.test.mjs`。测试覆盖多轮进度、子会话隔离、用户改名、取消和卸载。若已安装 DSH 的 SDK，还可以从插件根目录运行 `node --expose-internals native/dsh/smoke.mjs /path/to/dsh/node_modules/@deepseek-ai`，用真实的 Cordis 和会话服务执行内存测试。测试不加载用户配置或调用模型。
