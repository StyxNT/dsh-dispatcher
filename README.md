# DSH Dispatcher

首次安装、换机或检查环境时，先执行 [安装与验收清单](skills/dsh-dispatcher/references/install.md)。只有本文件时，从 [GitHub 仓库](https://github.com/StyxNT/dsh-dispatcher) 获取完整目录。

DSH Dispatcher（`dsh-dispatcher`）是通用 Agent Skill，供任意具备读取 Skill 和执行 CLI 权限的主代理调用。主代理负责设计、拆解和独立验收，通过 DeepSeek Harness Headless 委派调查、实现和返工。写任务默认按 `auto` 选择原目录或独立 Git worktree。调度器不会自动合并或发布。

## 安装

准备 Node.js 22+、Git 和已授权的 DSH。克隆仓库后，将 `skills/dsh-dispatcher/` 和 `skills/dsh-dispatcher-init/` 分别链接或复制到宿主的同一 Skill 搜索目录（如 `~/.agents/skills/`）。开发文档和测试保留在仓库根目录下。按 [运行时配置](skills/dsh-dispatcher/references/cli.md#运行时) 选择 DSH 入口，在仓库根执行以下检查。

```powershell
node skills/dsh-dispatcher/scripts/dispatch.mjs doctor
node --test tests/*.test.mjs
node skills/dsh-dispatcher/scripts/dispatch.mjs dashboard
```

### 初始化偏好

新会话中调用 [`$dsh-dispatcher-init`](skills/dsh-dispatcher-init/SKILL.md)，例如「全局使用 Flash、max、auto、tiered，这个项目改用 worktree 和 strict」。也可以只设置其中一层。首次配置时，模型、思考强度、工作模式和审批模式各有一道独立选择题，每题提供推荐项。初始化会预览并将 [Auto 委派规则](skills/dsh-dispatcher/references/auto.md) 和设置写入选定的 AGENTS.md，保留原有内容。已安装主 Skill 的用户可单独补装初始化 Skill。

[四项默认值](skills/dsh-dispatcher/references/cli.md#初始化与默认值) 按字段依次采用单次任务、项目、全局、内置值。新任务内置模型为 DeepSeek Flash，思考强度为 `max`。续派保留首轮设置。预设仅在调度器启动的 Headless 进程中生效，需已授权的 `deepseek-account` 账号插件。

诊断命令验证 CLI 能力。测试使用本地替身，不会调用外部模型。真实派工会把任务及工具读取的相关内容发送给 DSH 配置的模型服务，并可能产生费用。

新建主代理会话，输入 `使用 dsh-dispatcher Skill 调查这个项目的测试入口，只读，不修改文件`。需要与其他 Skill 自动协作时，将 [默认规则](skills/dsh-dispatcher/references/auto.md) 加到获准项目的 AGENTS.md 或主代理的全局指令。规则由模型遵循，无法强制拦截每次编辑。

## 日常协作

Auto 下主代理直接完成简单查询和局部小改，跨模块调查、实现和测试交给 DSH。写任务用 `plan` 预检，范围内已有改动需[检查基线](skills/dsh-dispatcher/references/recovery.md)。用 `status --current --brief` 看当前会话待办。每轮报告需要按轮次验收，例如 `review ID accept --attempt 1`。通过后继续新行为，返工先记录 revise。可选 `budget`、`dependsOn`、`requiredChecks` 见 [CLI 手册](skills/dsh-dispatcher/references/cli.md)。

失败任务可请主代理按轮次[人工复核](skills/dsh-dispatcher/references/recovery.md#失败任务人工复核)。核实交付后，面板显示「已复核通过」，原始失败码、审计提示和复核证据仍可查看。复核不会放宽续派、依赖或清理条件。

面板总览按宿主会话汇总跨轮耗时、验收、缓存和角色用量。支持归档筛选、受控清理和仅留元数据，详见[监控与留存](skills/dsh-dispatcher/references/monitoring.md)。升级后需重启本机面板并刷新浏览器。

## 开发目录

`auto` 默认在已有提交的 Git 仓库串行开发。并行写入时由主代理从首项起声明 `parallel: true`，在干净仓库自动隔离。重构和实验也优先使用独立工作树。有未提交改动时保留原目录并串行处理。派工前核对已有改动，执行时避免同时编辑同一目录。取消或失败不会自动回滚。

需要隔离时，告诉主代理“这次用 worktree 开发”，或在[派工参数](skills/dsh-dispatcher/references/cli.md)中设置 `"workMode": "worktree"`。该选项要求原仓库干净，验收后由主代理集成。续派沿用原目录选择。`auto` 选出的工作树在正常验收通过后检查回收条件。干净工作树可直接回收，有改动时需逐文件核实原仓库主分支的提交。先验收后提交时，主代理在提交后补查。打开[工作树管理](http://127.0.0.1:47831/?view=worktrees)可查看大小、保留原因和回收凭据，也可勾选符合条件的工作树批量回收。详见[工作树回收](skills/dsh-dispatcher/references/monitoring.md#工作树回收)。

## 后台并发

主代理用 `start` 启动独立任务，可以同时推进其他工作。有事做时用 `events` 快速检查，空闲时用一次 `wait --any` 等待整组任务，先处理审批，再验收已交付的结果。前台 `run` 和 `resume` 仍可使用。宿主需允许后台子进程存活，聊天结束后没有自动唤醒能力。

详见 [命令示例](skills/dsh-dispatcher/references/cli.md#统一事件等待) 和 [调度设计、故障恢复与验收](docs/background-dispatch.md)。

## 按主任务查看派工

一条主代理任务会话对应一个主任务。Codex 自动按当前线程归组并读取本机任务标题，其他宿主可提供稳定会话标识。同一会话的不同派工阶段和工作区可以一起查看。点击详情中的主任务名称可查看整组，工作区筛选仍能单独使用。详见 [分组和补录方法](skills/dsh-dispatcher/references/cli.md#主任务分组)。

## 三级权限审批

DSH Desktop 自 0.3.0-rc.4 起默认兼容，仍需通过插件握手。新写任务内置审批模式为 `tiered` 第 3 版。沙箱内操作无需额外审查。提权时，低、中风险且 AI 明确允许的操作直接获得一次授权，含单次完全访问。中风险未放行交主代理，高风险、审查异常或参数变化直接拦截。旧任务保留原策略。只读默认 `strict`，显式改选 tiered 将允许单次提权。

`graded` 对每个受支持的工具调用做模型审查。低、中风险明确允许时自动放行，低、中风险的单次完全访问和未放行的中风险交主代理复核，高风险直接拒绝。`supervised` 要求主代理逐项确认可审调用，高风险直接拦截。模型异常或无效申请不放行。`strict` 关闭模型审查且禁止提权（独立 CLI 默认）。

看板分别显示沙箱、DSH 自动审查范围、调度器策略和当轮主代理宿主配置，任务详情显示 `strict`、`tiered`、`graded` 或 `supervised` 等实际规则名。在派工对话的权限审批中点击详情可查看操作摘要、模型建议、可用的拒绝原因与最终裁决。

详见 [权限与审批设计](docs/permissions.md)、[命令和选型](skills/dsh-dispatcher/references/cli.md#三级权限审批) 和 [后台调度](docs/background-dispatch.md)。

## 任务监控

收件箱左侧为任务列表，右侧默认打开派工对话。拖动中间的分隔条可以调整列表宽度，双击恢复默认。浏览器会记住所选工作区和列表宽度。点击“专注阅读”可暂时隐藏列表和摘要，按 Esc 返回。

在“派工对话”中查看主代理本轮的派工指令或续派反馈、DSH 上报的思考与进度、工具调用、最终回复和主代理的验收状态。结构化报告按摘要、风险、变更、命令退出码和审查发现等分区，可以展开查看原文。执行过程在运行时默认展开，结束后自动收起，点击即可回看。思考片段默认折叠。设置环境变量 `DISPATCHER_ACTIVITY=off` 可以关闭后续轮次的过程正文记录。对话只在本机显示，会尝试隐藏常见凭证，仍应避免在任务正文中写入敏感信息。

派工时，主代理提供本机面板链接和关键进度更新。可在 [本地面板](http://127.0.0.1:47831/) 查看并行任务、文件操作、命令摘要、Token 用量、估算生成速度、缓存命中率、上下文占用、执行时间和实际代码变更，切换历史轮次、回放或停止任务。详见 [使用与隐私边界](skills/dsh-dispatcher/references/cli.md#本机任务监控)。

## 示例

- `使用 TDD Skill 实现空列表求和，按行为逐轮验收。`
- `Delegate：让 DSH 复现这个问题，先给我最小复现和证据。`
- `Solo：这次你亲自修改，不要调用外部模型。`

详见 [Skill](skills/dsh-dispatcher/SKILL.md)、[命令与故障处理](skills/dsh-dispatcher/references/cli.md) 和 [其他 Skill 协作方式](skills/dsh-dispatcher/references/workflows.md)。
