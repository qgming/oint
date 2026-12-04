# 将 Oint 改为本机 CLI 工作台

用户已确认在现有 Oint 的 Electron／React 基础上重建运行层，将 Agent 执行交给用户安装的 Claude Code、Codex、Pi，以原生适配器提供统一对话和一层跨 CLI 子代理派遣。相比继续维护内置 Pi durable 内核，或整体定制 T3 Code、Orca、Herdr，这一选择保留可用界面基础，并把产品范围限定在本机对话与协作；旧数据不兼容、不迁移，远程、多端、旧插件宿主不在新架构范围。

Oint 负责会话关联、受管进程、目录执行顺序、派遣结果与取消，不能把这些责任视为 ACP 或原生子代理已自动提供。当前实现见 [架构说明](../architecture.md)，验收结果见 [验证记录](../verification.md)。代码已切换到 `src/main/workbench`、`src/renderer/workbench` 与 `src/shared/workbench.ts`，旧内置 Pi 与插件宿主已移除。
