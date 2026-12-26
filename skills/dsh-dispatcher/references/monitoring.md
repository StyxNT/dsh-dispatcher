# 监控与留存

`node $cli dashboard` 返回本机地址，禁用面板时只用 CLI。附加 #任务ID/dialogue/group 查看同会话。每条宿主任务会话共用一个主任务，跨项目也不拆分。同名会话不能合并。Codex 自动使用线程标识和本机索引标题。其他宿主可设置 DISPATCHER_THREAD_ID 与 DISPATCHER_THREAD_TITLE。没有标识时生成并持续复用一份 parent。只有核实原归属后才用 bind 补录。独立副本的 projectRoot 指向已知原项目，仅用于归组。

## 当前待办

`status --current --brief`、`pending --current`、`events --current`、`wait --current --timeout 60` 使用当前宿主线程，每次命令开始时确定集合，排除已通过和已归档任务。超过 64 个待办、没有宿主标识或只负责部分任务时，使用显式 ID 分组。多个观察者独立保存返回的 cursor，不共享消费状态。游标遗失时无游标重查并核对 pending，避免重复裁决。wait_timeout 不取消任务，回合结束不会唤醒主代理。详见[事件协议](cli.md#统一事件等待)。

总览包含同一主任务所有工作区与归档任务。首轮通过率只统计已验收的 reported 首轮。最新轮失败后复核通过的任务计入已验收，单独列出其中的复核通过数，不改变首轮通过率。并行重叠是累计执行时间减去区间并集，无法直接推算节约时间。审批等待仅统计实际进入主代理或用户阶段的已结束区间，同一轮并发等待取并集。Token 包含缓存，仅汇总已上报数据，审批模型另计。

## 记录策略

- 默认保存脱敏任务、过程、审批摘要、预览与报告。DISPATCHER_ACTIVITY=off 仅关闭新增过程正文、审批详情和原目录预览。
- 指定 `retention: metadata` 或 DISPATCHER_RETENTION=metadata 关闭新增请求、回复、验收说明、过程正文、审批详情及原目录预览。需要报告时使用前台 run，后台 result 仅保留检查摘要。不要同时设置 requiredChecks 或 saveBaseline。工具摘要、路径、错误、临时审批参数、任务元数据和 DSH 自身会话仍存在。独立工作树仍可在面板按需查看当前 Diff。
- `archive ID` 隐藏已结束任务，面板勾选“含归档”可查看，`restore ID` 恢复。归档不会清空文件。仅对已通过且已归档任务使用 `cleanup ID` 预览清理列表，明确获准后加 `--apply` 清理请求副本、过程正文与原目录预览。保留报告、审批历史、原稿和检查点。额外指定 `--worktree` 只允许清理无改动且无忽略文件的原始 detached 工作树。未集成内容始终保留。禁止自动清理或强删。
