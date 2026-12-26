---
name: dsh-dispatcher-init
description: 首次安装 DSH Dispatcher 后初始化 Auto 委派规则，或修改项目和全局的模型、思考强度、工作目录模式与审批默认值。仅用于设置偏好，不派发开发任务。
---

# 初始化 DSH Dispatcher

1. 在当前项目根目录执行。找到同级 `dsh-dispatcher/scripts/dispatch.mjs`，下文记作 `$cli`。缺失时先说明需同时安装主 Skill。运行 `node $cli doctor` 检查运行时，用 `'{}' | node $cli configure` 查看全局和项目路径、已有设置。不要读取或输出账号凭证。环境不完整时可保存偏好，要说明运行时未验证。
2. 范围未定时先问仅项目、仅全局或两者。两者都选时先定全局，再问项目覆盖。首次初始化用同一轮问卷展示以下四道独立单选题，禁止把多项打包成固定套餐。每题将推荐项置首并标明「推荐」，允许逐题改选或一次提交。宿主没有问卷时用四个编号问题。已明确的值不重复问，仅修改某项时保留其他项。
   - **默认模型用哪个？** 推荐 DeepSeek Flash（`deepseek-flash`）。列出已知可用的其他模型，允许填写 deepseek-account 的模型 ID。doctor 不验证账号权限。
   - **默认思考强度用哪档？** 推荐 `max`，可选 `high` 等模型支持的档位。允许填写强度 ID。若所选模型与档位不兼容，只追问冲突项，不擅自降级。
   - **写任务在哪里执行？** 推荐 `auto`，普通串行用原目录，干净仓库的并行写入、重构和实验用独立工作树。也可选 `direct` 固定原目录串行，或 `worktree` 固定从干净 HEAD 隔离开发。隔离变更需另行集成，auto 正常验收通过后可自动回收干净工作树及已逐文件核实主分支提交的工作树。
   - **写任务如何审批？** Desktop 推荐 `tiered`，AI 明确放行的低中风险提权可含单次完全访问。另列 `graded` 逐工具审查、`supervised` 主代理逐项核准、`strict` 禁止提权。独立 CLI 只支持 `strict`。只读任务默认 direct + strict。

   重新配置时优先推荐保留当前有效值。项目每题提供「继承全局」并显示继承值，尚无项目覆盖时优先推荐继承。未改动的字段省略，明确取消已有覆盖时传 null。预选不代表用户已提交。
3. 用选定范围构造 JSON，省略未选范围。仅安装 [Auto 模板](../dsh-dispatcher/references/auto.md) 可传对应空对象。以下仅为示例。

```powershell
$json = @{ global=@{ model='deepseek-flash'; reasoningEffort='max'; workMode='auto'; approval='tiered' }
           project=@{ workMode='worktree'; approval='strict' } } | ConvertTo-Json
$json | node $cli configure
```

4. 先核对预览并说明目标、配置、Auto 规则和项目覆盖。默认文件为 AGENTS.md，只有 AGENT.md 时沿用并提示确认宿主是否加载。已有「开发任务委派」章节会保留，核对是否冲突。项目文件可能随 Git 分享，禁写私密信息。只在用户授权的范围执行 `$json | node $cli configure --apply`。标记冲突或写入失败时停止，重新查看各层状态，不覆盖原文。
5. 用同一 JSON 再预览，确认 changed 为 false，汇报最终覆盖值和路径。提醒重开宿主会话加载提示词，新派工自动读取设置，续派保留原值。项目指令改动未提交时 auto 需串行，固定 worktree 预检会阻止写入，不能擅自提交或 stash。
