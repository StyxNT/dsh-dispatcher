# Agent Dispatcher

让 Codex 负责设计、拆解和独立验收，通过 DeepSeek Harness Headless 委派调查、实现和返工。每个写任务使用独立 Git worktree，调度器不会自动合并或发布。

## 安装

准备 Node.js 22+、Git 和已授权的 DSH。将此仓库克隆到 `~/.agents/skills/agent-dispatcher`，已有本地仓库也可在该位置创建指向仓库的目录链接。按 [运行时配置](references/cli.md#运行时) 选择 DSH 入口，在仓库根执行以下检查。

```powershell
node scripts/dispatch.mjs doctor
node --test tests/dispatch.test.mjs
```

诊断命令验证 CLI 能力。测试使用本地替身，不会调用外部模型。真实派工会把任务及工具读取的相关内容发送给 DSH 配置的模型服务，并可能产生费用。

新建 Codex 会话，输入 `使用 $agent-dispatcher 调查这个项目的测试入口，只读，不修改文件`。需要与其他 Skill 自动协作时，将 [默认规则](references/auto.md) 加到获准项目的 AGENTS.md 或个人 Codex 全局指令。规则由模型遵循，无法强制拦截每次编辑。

## 示例

- `用 $tdd 实现空列表求和，按行为逐轮验收。`
- `Delegate：让 DSH 复现这个问题，先给我最小复现和证据。`
- `Solo：这次你亲自修改，不要调用外部模型。`

详见 [Skill](SKILL.md)、[命令与故障处理](references/cli.md) 和 [其他 Skill 协作方式](references/workflows.md)。
