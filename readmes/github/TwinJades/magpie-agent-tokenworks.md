# 词元工坊 × Magpie

把 Magpie 的对话模型加到中国科大词元工坊桌面版，在词元工坊里选模型。学校模型和原有个人模型继续保留，不改变默认模型。非官方插件。

1. 启动过一次词元工坊，并在 Magpie 启用需要的对话模型。
2. 在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」搜索 TokenWorks，或执行：

   ```sh
   magpie plugin add github:TwinJades/magpie-agent-tokenworks
   ```

3. 在 Magpie 的 Agent 页打开「词元工坊 TokenWorks」，保持 Magpie 运行。完全退出并重新打开词元工坊，在模型选择器中选择 Magpie 下的模型。

选择 Magpie 模型时，对话会经本机网关发给对应模型服务商。学校提供的额度不用于这些请求。

## 断开

先在词元工坊切回其他模型，再关闭 Magpie **Agent 页**的词元工坊开关，等待同步后重启词元工坊。卸载插件前先断开，直接停用插件会停止同步。

## 配置范围

面向 Windows 词元工坊桌面版，使用本机 Magpie 网关。Magpie 将目录写到用户主目录的 .magpie-tokenworks.json。同步器在词元工坊 tokenworks-desktop-harness 目录的 cordis.patch.yml 中添加独立提供方，在 .env 中写入本机网关标识。不会修改原版 DSH 配置。模型列表变化后如未刷新，请重启词元工坊。
