# Oint 本地基准

从仓库根目录运行。比较时使用同一台机器、相同 NSH 版本和电源模式，尽量避开编译和其他测试。下列基准不启动 Agent，也不会把本地结果推送到远端。

## 代码量

```powershell
./scripts/bench/collect.ps1 -Revision 1a0345a -ByModule
./scripts/bench/collect.ps1 -Revision 74345b1 -ByModule
./scripts/bench/collect.ps1 -Revision HEAD -ByModule
```

`1a0345a` 是开始软件工厂改造前的基线，`74345b1` 是自动验收交付版。省略 `-Revision` 会包含本地尚未提交、未被忽略的代码。`-ByModule` 只在原报告上增加 `productionModules`，按 crate、扩展、`src` 一级目录和顶层文件汇总。统计物理行（含空行和注释），测试文件单列，生产文件内的 Rust 单元测试保留在原文件计数中。比较提交时不要混用工作树和提交的测试行数。

## 同轮会话增量分组

```powershell
nsh test scripts/bench/tests/conversation-append.test.ts --offline
```

对比提交 `b70136d`（只增加基准，未改实现）和 `bc8020d`（合并一批追加事件）。每个样本先缓存 256 条同轮记录，随后一次追加 64、512 或 2,048 条工具及回答记录。只计第二次 `build`，不计准备数据、全量分组校验或渲染。预热一次，输出随后 11 次的中位数，单位为微秒。基准还核对全量分组结果及旧快照长度。该路径不覆盖跨轮、乱序和协作消息的全量回退。

## 看板调度读取

```powershell
cargo test --locked --offline --release -p oint-core --test project_board bench_board_reads -- --ignored --nocapture
```

在同一个临时数据库内比较整板读取后扫描 (`scan`) 和按任务 ID 查询 (`id`)，均检查任务内容。每组 256 个任务，每任务写入 1、64 或 1,024 条活动，整板读取每个任务最多返回 64 条活动。预热后分别取 21 次中位数。`lookup` 为 `scan / id`，不是看板打开时间或整应用加速比。
