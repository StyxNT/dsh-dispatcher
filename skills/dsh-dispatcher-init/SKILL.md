---
name: dsh-dispatcher-init
description: 首次安装 DSH Dispatcher 后初始化 Auto 委派规则，或修改项目和全局的模型、思考强度、工作目录模式与审批默认值。仅用于设置偏好，不派发开发任务。
---

# 初始化 DSH Dispatcher

1. 在当前项目根目录执行。找到同级 `dsh-dispatcher/scripts/dispatch.mjs`，下文记作 `$cli`。缺失时先说明需同时安装主 Skill。运行 `node $cli doctor` 检查运行时，用 `'{}' | node $cli configure` 查看全局和项目路径、已有设置。不要读取或输出账号凭证。环境不完整时可保存偏好，要说明运行时未验证。
2. 沿用用户已经明确的选择，一次问清缺少的范围和偏好。可选仅项目、仅全局、两者。两者分别设置，项目只填写需要覆盖的字段，未指定的沿用已有设置，明确恢复继承的字段传 null。给出建议组合并允许直接接受。
   - 模型用当前 deepseek-account 账号可用的模型 ID，默认 `deepseek-flash`。思考强度用该模型支持的 ID，默认 `max`，例如支持时可用 `high`。doctor 不验证账号可用性。
   - 写任务默认 `direct` 原目录就地修改，`worktree` 需要干净且有提交的 Git 仓库，分支变更需另行集成。
   - Desktop 默认 `tiered`，AI 明确放行的低中风险提权可含单次完全访问。可选 `graded` 逐工具审查，`supervised` 主代理逐项核准，`strict` 禁止提权。独立 CLI 选 strict。只读仍默认 direct + strict。
3. 用选定范围构造 JSON，省略未选范围。仅安装 [Auto 模板](../dsh-dispatcher/references/auto.md) 可传对应空对象。以下仅为示例。

```powershell
$json = @{ global=@{ model='deepseek-flash'; reasoningEffort='max'; workMode='direct'; approval='tiered' }
           project=@{ workMode='worktree'; approval='strict' } } | ConvertTo-Json
$json | node $cli configure
```

4. 先核对预览并说明目标、配置、Auto 规则和项目覆盖。默认文件为 AGENTS.md，只有 AGENT.md 时沿用并提示确认宿主是否加载。已有「开发任务委派」章节会保留，核对是否冲突。项目文件可能随 Git 分享，禁写私密信息。只在用户授权的范围执行 `$json | node $cli configure --apply`。标记冲突或写入失败时停止，重新查看各层状态，不覆盖原文。
5. 用同一 JSON 再预览，确认 changed 为 false，汇报最终覆盖值和路径。提醒重开宿主会话加载提示词，新派工自动读取设置，续派保留原值。项目指令改动未提交时 worktree 预检会阻止写入，不能擅自提交或 stash。
