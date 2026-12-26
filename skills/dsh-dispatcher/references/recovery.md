# 工作区与恢复

## 基线规则

写任务从有提交的 Git 根启动。先检查 HEAD、暂存、未暂存和未跟踪变更。scope 使用正斜杠相对路径，仅用于提示和事后 Git 检查。忽略文件、临时目录、外部操作不能依赖 Git 核对。

`$spec | ConvertTo-Json -Depth 8 | node $cli plan` 探测本机运行时并预检，不启动模型任务。直接写入遇到已有改动时，先读 overlap 中的文件与已有 Diff。可以收窄 scope，或确认如何保留用户工作后，把本次 plan 返回的 baseline 填到原 JSON。禁止自动照抄、stash 或覆盖。启动时重新核对范围内指纹。直接写锁只约束同一状态根下的调度任务，不能阻止其他编辑器。指纹不能证明修改者。

只有明确允许在本机额外保留原文时才选 `saveBaseline: true`。仅用于已确认的重叠文件。每个文件不超过 32,000 个 UTF-16 单元、96,000 字节，总量不超过 2,000,000 字节。只使用普通非敏感文本，原文存在任务目录 baseline-N.json，增量预览相对该原文。自动检测可能遗漏敏感内容。不会自动恢复，常规清理也不会删除原稿。默认不保存，已有改动的文件不显示正文。工作树隔离仅从干净 HEAD 启动。失败、取消和越界不回滚。

## 恢复顺序

| 情况 | 处理 |
| --- | --- |
| WRITER_BUSY | 先查活动写任务与残留进程，核实锁内任务和 PID，确认无进程继续写入且工作已保全后才可人工处理孤立锁 |
| WORKSPACE_CONFLICT、OUT_OF_SCOPE、MISSING_CHECKPOINT | 检查实际变化和用户工作，保留现场。无法验证基线时不要原地续派，复核后按需新建任务 |
| DEPENDENCY_PENDING | 检查 dependsOn 对应任务的最新轮次，完成验收与必要集成再重新决定是否派工 |
| PROCESS_EXIT、PROTOCOL_ERROR、INVALID_REPORT | 检查退出码、审批、版本和错误信息，勿把 completed 文本当成功 |
| 启动未确认、中断 | 检查原 ID、子进程和变更。interrupted 不可原地续派。宿主回收后台任务时，排除重复执行风险后在可保持的前台用新 ID 运行 run，另开会话等待并处理审批。不能响应时提前说明 |
| timeout、cancelled、failed | 先核实原因、授权与现场。只有会话可恢复、基线有效且确需重试时才使用 resume。取消后不得自动恢复 |

`reported` 必须先按轮次验收。revise 后的续派标记 rework，accept 后标记 continue，失败后可恢复的续派标记 retry。续派沿用原权限、任务范围和会话。更改权限用新任务。
