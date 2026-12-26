# 使用与排障

需要 Node.js 22+、Git 和支持 Headless JSON、会话恢复、权限选项的 DSH。Windows 用 PowerShell 7。把 `$skill` 指向实际 Skill 根目录。命令保持在目标项目根目录执行。

## 初始化与默认值

可调用 `$dsh-dispatcher-init` 引导设置，也可在项目根用主 Skill 的 CLI。下面以 PowerShell 为例。

```powershell
$cli = Join-Path $HOME '.agents/skills/dsh-dispatcher/scripts/dispatch.mjs'
'{}' | node $cli configure  # 查看已有设置和文件位置
$json = @{global=@{model='deepseek-flash';reasoningEffort='max';workMode='auto';approval='tiered'}
          project=@{approval='strict'}} | ConvertTo-Json
$json | node $cli configure          # 预览
$json | node $cli configure --apply  # 写入选定范围
```

- 全局在 `CODEX_HOME`（默认 `~/.codex`），项目为 configure 的当前目录，派工按 `workspace` 读取，不使用展示用的 projectRoot。优先 AGENTS.md，仅有 AGENT.md 时沿用，宿主是否加载单数文件需自行确认。
- 仅传 global 或 project 可单独配置。各层只更新传入字段，null 删除该层字段以恢复继承，空对象只安装模板或刷新已有区块。只替换 dsh-dispatcher 标记内的内容，已有同名开发任务委派章节保留。标记重复或内容损坏时先修复。两个文件分别写入，失败后重新查看状态。
- 新任务的 model、reasoningEffort、workMode、approval 分别按单次 JSON、项目、全局、内置默认值取值。只读默认 direct 和 strict。续派不重新读取配置。项目设置可能随仓库共享，预检时核对来源和审批范围，不可信项目显式指定 strict。项目指令文件未提交时 worktree 会因工作区不干净而阻止启动。
- 模型和思考强度使用账号实际支持的 ID，配置仅检查格式，不验证账号权限。不要填写凭证。doctor 返回运行时内置默认值与最低审批版本，plan 显示本次任务的设置。新会话加载 Auto 提示词。

## 派工示例

```powershell
$skill = Join-Path $HOME '.agents/skills/dsh-dispatcher' # 示例路径，按实际 Skill 目录替换
$cli = Join-Path $skill 'scripts/dispatch.mjs'
$id = 'task-' + [guid]::NewGuid().ToString('N')
$spec = @{
  workspace = (Get-Location).Path
  role = 'implement'
  # parallel = $true  # 主代理也写入或多个代理并行写时，从第一项开始声明
  title = '空列表求和'
  workflow = 'tdd'
  scope = @('src/total.mjs','test/total.test.mjs')
  timeout = 1200
  task = '只处理 total([]) 返回 0。先写一条测试并验证预期失败，再做最小实现。运行 node --test test/total.test.mjs，汇报红绿两次退出码和断言。'
  requiredChecks = @('node --test test/total.test.mjs')
  budget = @{ warnTokens = 500000; warnTools = 50; maxElapsed = 900; repeat = 5 }
}
$json = $spec | ConvertTo-Json -Depth 8
$plan = $json | node $cli plan | ConvertFrom-Json
if ($LASTEXITCODE -or !$plan.ready) { throw 'Review preflight before dispatch' }
$json | node $cli start $id
```

[基线与故障恢复](recovery.md)说明 overlap、baseline、saveBaseline 的使用。可选字段 `dependsOn` 为任务 ID 数组，未验收的依赖会阻止启动。集成仍由主代理确认。预算字段均可省略，分别按 Token、工具次数、已用秒数、连续相同参数的工具调用次数给出每轮一次的 `budget_warning`，repeat 最少 2。预算不会自动取消，timeout 仍为硬超时。

报告默认要求 JSON，按角色检查依据、审查发现、实际文件与命令退出码。`requiredChecks` 供实现和测试任务声明公开无敏感信息的验证命令，检查逐字匹配且退出码为零的报告项。同一命令先红后绿时，最后一次同名命令退出码为 0 才算报告通过，仍标记非零记录供主代理核对预期失败。续派沿用 requiredChecks，如需更换则新建任务。独立工作树的变更列表相对初始 HEAD 累计。报告缺口见 `audit.flags`，自由文本仍保留。禁止直接运行返回的命令。

`start ID` 等价于 `run ID --background`。启动成功后返回 `id`、`attempt`、`pid`、`status`、`approval`、`permission`、`workMode`、`started`。此时仍需观察运行结果。每个并行任务分别提交，使用不同 ID。省略后台选项的 `run` 和 `resume` 会在前台等到本轮结束。

```powershell
node $cli status --current --brief
node $cli status $id --brief
$j = node $cli result $id | ConvertFrom-Json
# 仅在独立验收确认需要返工后
@{reason='断言失败'; evidence='已核验实际输出'} | ConvertTo-Json | node $cli review $id revise --attempt $j.attempt --evidence
if ($LASTEXITCODE) { throw 'Check review' }
'仅修复已确认的失败断言，并复跑相同命令。' | node $cli resume $id --background
# 如需取消仍在运行的任务
node $cli cancel $id
```

- ID 用字母或数字开头，允许连字符和下划线，最长 64 字符，不重复使用。任务和反馈从标准输入读取。超时为 1–7200 秒，默认 1200。
- `workspace-write` 必须指定已有提交的 Git 根目录和非空 `scope`。使用仓库相对路径、正斜杠，不写尾斜杠或通配符。`scope` 用于提示与事后 Git 检查，忽略文件、平台临时目录与外部效果需另外核实。
- `workMode` 内置默认值为 `auto`。只读始终原目录。普通写入按串行处理。主代理要同时编辑，或有多个并行写任务时，给每个任务传 `parallel: true`。在干净仓库，并行、存在直接写锁、workflow 为 refactor、experiment 或 prototype 时从 HEAD 创建独立工作树。其他工作流需要隔离可显式选 worktree。调度器不会从任务正文猜测并发意图。
- 有未提交改动或指定 baseline 时，auto 走原目录串行并遵守冲突检查与写锁。此时显式并行会被拒绝，先调整计划。固定 direct 与并行声明也不兼容。plan、启动回执与状态的 requestedWorkMode 表示配置，workMode 为实际模式，workModeReason 说明选择原因。启动时会重算，按实际回执安排并发。续派不再选择。
- `direct` 直接在原目录工作，允许存在未提交改动。先核对已有改动，避免并行编辑。同一状态目录对同一仓库只允许一个直接写任务。其他编辑器、提权写入和使用不同状态目录的进程不受此锁保护。失败和取消均不回滚。
- 需要隔离时为写任务传 `"workMode":"worktree"`，从干净仓库的 HEAD 创建独立 detached worktree。只读任务在原目录执行。续派沿用原模式和目录。验收后的回收行为见[工作树回收](monitoring.md#工作树回收)。
- `cancel` 发送取消请求，等状态结束再操作。强制关闭终端可能留下锁，确认没有仍在工作的进程后再人工恢复，禁止盲删。
- 只有退出码 0、会话匹配且收到完成事件和非空报告时返回 `reported`。超出文件范围或改动 Git 基线将失败。`failed`、`timeout`、`cancelled` 都不是验收通过。确认会话可恢复、工作区未移动且无越界变更后，可在相同权限内重试。
- Windows 状态根目录为用户的 `AppData/Local/dsh-dispatcher`，其他系统为 `~/.local/state/dsh-dispatcher`。可用绝对路径 `DISPATCHER_HOME` 替换。`tasks/<id>` 保存每轮报告和当前状态。DSH 自身还会独立保存会话。报告可能含路径和业务信息，不要发布。历史报告不保存原始工具流。需要人工审批时临时保存待确认参数，详见下节。

## 主任务分组

一条宿主任务会话对应一个主任务。同一条会话的后续对话、不同阶段、多个仓库和单独演示工作区共用一个主任务。子任务各用自己的 ID，续派保持最初归属。主任务 ID 与工作区、标题、工作流和轮次无关。

- Codex 启动的命令会读取 `CODEX_THREAD_ID`。调度器从本机 `CODEX_HOME`（默认 `~/.codex`）的 `session_index.jsonl` 查询该 ID 的最新标题，不读取聊天正文。下次派工或运行 `node $cli bind` 时刷新标题。索引不可用时沿用已有标题或显示简短标识。
- 其他宿主可在启动器环境设置稳定的 `DISPATCHER_THREAD_ID` 和 `DISPATCHER_THREAD_TITLE`，优先于自动识别。只使用可在本机看板公开的标题。原始线程标识不传入 DSH，任务目录的 `thread.json` 只保存分组摘要。标题保存在本机状态目录的 `threads` 下。
- 无宿主标识时可以为整个会话生成一次 `parent` 对象，例如 `@{ id = 'lead-' + [guid]::NewGuid().ToString('N'); title = '当前宿主任务标题' }`。所有派工复用它。ID 为 1–64 位英文字母、数字、连字符或下划线，以字母或数字开头。公开标题不得超过 70 个字符。无任何分组信息的历史任务显示在“未分组”。
- 从宿主会话的原始派工记录核实子任务 ID 后，在当前会话运行 `node $cli bind child-a child-b`，可以补录归属。没有宿主标识时命令会失败。操作保留旧的 `parent.json`，优先使用宿主归属，重复绑定同一会话不会覆盖其他会话。旧命令 `$parent | ConvertTo-Json | node $cli group $existingTaskId` 只能添加缺失的手工标签。
- 工作区和主任务可组合筛选。点击详情的主任务标题或打开 `#子任务ID/dialogue/group` 会显示该会话跨全部工作区的派工。手工 parent 只影响展示。自动绑定的宿主线程可使用 --current，裁决与取消仍需显式任务 ID。

## 统一事件等待

有宿主线程时可用 `node $cli events --current`、`node $cli wait --current --timeout 60`、`node $cli pending --current`。规则见[当前待办](monitoring.md#当前待办)。没有宿主标识或只跟踪部分任务时按 ID 查询。

单任务用 `node $cli events $id` 或 `node $cli wait $id --timeout 60`。并行时用 `--any` 显式传入本轮管理的 1–64 个不同任务 ID。下面假定两个任务已经启动，示例中的每次查询都应先处理上一次返回的整批事件。

```powershell
$ids = @('task-a','task-b')
$batch = node $cli events --any @ids | ConvertFrom-Json
$batch.events
# 处理事件并完成一段独立工作。仍有事做时立即检查
$batch = node $cli events --any @ids --cursor $batch.cursor | ConvertFrom-Json
$batch.events
# 处理本批后，若已空闲且还有运行中的任务
$batch = node $cli wait --any @ids --timeout 60 --cursor $batch.cursor | ConvertFrom-Json
$batch.events
```

- 检查退出码。命令失败时保留旧游标并查明原因。成功时 `active` 是仍在运行的 ID。若 `reason=events`，先按临期顺序处理审批，再按返回顺序处理终态和提醒。每条有 `task`、`attempt` 和 `type`。
- `approval_required` 附阶段、请求 UUID、风险和过期时间。先用 `pending` 确认当前参数。转交用户后同一请求会再次通知。保存未决事项，等待用户实际答复。
- `completed` 表示 `reported`，用 `result` 获取报告并独立复验。`failed`、`timeout`、`cancelled`、`interrupted` 用 `status` 诊断。同一 ID 续派时轮次递增。
- `idle` 表示立即检查暂无新事件。`wait_timeout` 表示本次等待到期，任务照常运行。只有 `wait` 接受 `--timeout`，单位为整秒，默认 60，范围 0–3600，0 仅检查一次。`settled` 表示没有运行中任务和新事件。不要反复等待已结束的组。
- `--cursor` 在两个命令间通用。先处理或登记整批再传入返回的游标。不要混用不同会话的游标。丢失游标时不传，重新发现当前待办和最新终态。普通工具进度用 `status` 查看。详见 [设计文档](https://github.com/StyxNT/dsh-dispatcher/blob/main/docs/background-dispatch.md)。

## 三级权限审批

`role` 是调度器的分工。默认 `investigate`、`review` 使用 `read-only`，`implement`、`test` 使用 `workspace-write`。显式 `permission` 可以选择其中任一种，写任务由 `workMode` 选择目录并检查写入范围。例如执行无需写入的测试可以用 `role: test` 加 `permission: read-only`。不能选择常驻完全访问。

| `approval` | DSH 原生策略 | 额外模型审查 | 主代理参与方式 |
| --- | --- | --- | --- |
| `tiered`，桌面写任务默认 | `ask` | 仅原生提权 | 新任务低、中风险且明确允许时单次放行，含完全访问。未放行的中风险交主代理 |
| `strict`，只读和独立 CLI 默认 | `never` | 无 | 禁止提权，不转交 |
| `graded` | `ask` | 每次受支持的实际调用，含提权 | 低、中风险允许时自动放行。未放行的中风险和低、中风险的完全访问申请交主代理 |
| `supervised` | `ask` | 每次受支持的实际调用，含提权 | 逐次复核可审的低、中风险调用 |

四种模式均保留受限沙箱。`tiered`、`graded` 和 `supervised` 均直接拒绝高风险，不进入 `pending`，也不能通过 `decide` 覆盖。审查失败和无效请求均拦截。主代理可将无法决定的申请转交用户。普通沙箱拒绝不会自动转成提权申请。独立 CLI 缺少桌面审批插件，显式指定不支持的模式会失败。适配器按语义版本接受 Desktop ≥ 0.3.0-rc.4，插件握手失败不发送任务。

新 tiered 任务由调度器写入 `approvalVersion: 3`。其他模式仍写入版本 2。第 2 版 tiered 的完全访问仍需主代理复核，无需传入此字段。续派保留原版本、模式、权限和审批时限。需要切换策略时新建任务。

以下示例展示字段格式。宿主信息须按实际配置填写，可以只提供已知项。没有可靠值时省略。

```powershell
@{
  workspace = (Get-Location).Path
  role = 'test'
  permission = 'read-only'
  approval = 'strict'
  approvalTimeout = 300
  lead = @{ agent = 'codex'; sandbox = 'workspace-write'; policy = 'on-request'; reviewer = 'auto_review' }
  task = '仅查看测试入口和配置，列出测试命令，不修改文件。'
} | ConvertTo-Json | node $cli start $id
```

`lead` 是只用于展示的主代理宿主快照。支持 `agent`（codex、claude、other）、`sandbox`（read-only、workspace-write、danger-full-access）、`policy`（on-request、on-failure、untrusted、never）和 `reviewer`（auto_review、user）。初次派工可使用 JSON 字段，续派可在本次命令环境中传入 `DISPATCHER_LEAD` JSON。初次字段优先。未提供时不沿用上轮，也不影响任何授权。禁止写入路径、命令、账号或规则全文。

收到 `native: true` 事件时核对 `target`。`tiered`、`graded` 和 `supervised` 可同时带有模型风险等级 `risk`。用 `pending` 查看工作目录、原始工具参数和理由。请求扩大的是单次工具权限，命令自身仍可能启动其他进程。详见 [授权边界](https://github.com/StyxNT/dsh-dispatcher/blob/main/docs/permissions.md)。

主代理收到审批事件后查看 `node $cli pending $id`，在同一轮内根据返回的请求 UUID 做一次决定。每个 UUID 独立，不能整批批准。下表中的 `$request` 是已核对的单个 UUID。

| 命令 | 适用情况 |
| --- | --- |
| `node $cli decide $id $request allow` | 主代理已核实具体操作在用户授权内 |
| `node $cli decide $id $request deny` | 主代理拒绝 |
| `node $cli decide $id $request escalate` | 转入等待用户，由主代理在当前对话询问 |
| `node $cli decide $id $request user-allow` | 用户已明确批准该项，主代理代录 |
| `node $cli decide $id $request user-deny` | 用户已拒绝该项，主代理代录 |

返回 `submitted` 仅表示回执已提交。复查 `status` 和工具结果。`approvalTimeout` 可设 1–300 整秒，默认 300。主代理和用户共享同一截止时间，还受任务总超时限制。拒绝、超时、取消、断开或参数不匹配均不放行。授权只对当前挂起的这次调用有效。

任务标题旁显示当轮的审批模式，包括还没有产生审批记录的任务。旧记录中未保存的模式标为未记录。在“派工对话”展开“权限审批”，点一条工具调用查看按时间排列的流转步骤，包括 DSH 给出的建议、转交主代理、等待用户和最终处理。用户答复由主代理代录。批准只代表审批结束，执行结果请到时间线核对。

每轮按顺序追加到任务目录的 `approval-history-N.jsonl`，保存请求标识、工具名、时间、阶段、申请的权限或模型风险、处理者、事件和结果。历史不随最近 80 项状态缓存轮换而删除。记录是本机历史，不具备独立身份认证或防篡改保证。旧轮次只有当时保存的状态，不补造缺失步骤。若日志损坏或缺失，面板标明历史不可用并回退到最近状态。已上报的审查 Token 单独统计，不并入主任务步骤用量。启用模型审查时额外发送工具参数和相关会话上下文到当前模型服务。审批 ID 和原始参数对象不进入面板。默认在本机日志保存操作摘要（最多 640 个字符）、AI 建议与可选的拒绝理由（最多 600 个字符），只在对话接口展示。命令和理由可能含项目私有信息，脱敏无法覆盖所有情况。可设置 `DISPATCHER_ACTIVITY=off` 关闭本轮详情和过程正文采集。CLI 的 `pending` 需要展示可核实的具体参数，短期保存在工作树之外的任务目录 `pending-UUID.json`，正常结束后删除，异常断电可能残留。进入审批时，参数超过 4096 个字符、命中敏感词或无法安全展示均可能直接拦截，普通源码也可能误中。自动筛查有局限，禁止派发凭证。CLI 在同一本机账号的信任边界内运行，用户决定由主代理按真实回复代录，没有独立身份认证。保护任务目录，不允许工作代理或其他不受信任的进程写入。

## 本机任务监控

运行 `node $cli dashboard` 启动或复用后台服务。点击返回的地址，默认 [任务监控](http://127.0.0.1:47831/)。仅监听 IPv4 回环，可用 `DISPATCHER_PORT` 选择 1024 至 65535 端口。`node $cli dashboard stop` 停止面板，派工进程继续运行。没有设置开机自启。重启电脑后可用同一条启动命令，或等下次 Skill 派工。

- 收件箱按“派工对话”“执行时间线”“代码变更”排序，默认显示派工对话。链接可在任务 ID 后加 `/dialogue`、`/flow` 或 `/diff`。打开指定任务时，若当前筛选排除了目标任务，会切换到目标工作区。
- 拖动分隔条可调节列表宽度，双击恢复默认。聚焦分隔条后，可用左右方向键微调，Home 和 End 跳到两端。浏览器记住所选工作区和列表宽度。窄屏下使用任务下拉框。点击“专注阅读”可隐藏列表、顶部工具栏和摘要，按 Esc 或点击“退出专注”恢复。
- 下拉框列出已有派工的工作区和各自的总任务数。状态计数跟随工作区和搜索词，任务列表再按状态筛选。“需关注”包括返工、失败、停止、中断和超时。手机用“当前任务”下拉框切换详情。
- 默认以原始派工的 `workspace` 归组，不使用 DSH 创建的临时工作树。针对项目下的子仓库或隔离副本，可在 `run` 输入中传入可选的 `projectRoot`，指向所属主代理项目现有目录的绝对路径。此值仅记录在本机任务目录的 `project.json`，不加入派工提示，也不会扩大权限。没有该字段的历史任务按原目录显示。面板使用文件夹名和目录标识，同名目录显示短标识。这里不读取主代理的项目列表或自定义显示名称。
- 面板运行时约每秒刷新，空闲时约 6 秒、后台标签约 30 秒刷新。点击总览查看跨轮统计，详见[监控与留存](monitoring.md)，可搜索任务、切换轮次和加速回放。每轮保留最近 160 次工具操作、返回状态、可安全识别的命令和数字摘要。未上报的 Token 显示为破折号，已知步用量不等于最终账单。工具返回与命令成功分开判断。旧版任务没有可回放的工具明细。
- 点击详情顶部的 Token 查看本轮明细。生成速度估算为有计时的输出 Token 总数除以对应步骤总秒数，按步骤启动至首个已提交的内容或工具调用计时，包含请求等待，排除工具运行时间。缓存命中率仅统计上报缓存读取量的步骤，分母是这些步骤的普通输入、缓存读取和缓存写入之和。
- 上下文按最近完整步骤的输入与输出之和估算，Flash 预设按 DSH 默认窗口 1,048,576 Token 计算百分比。重试、压缩、工具结果及服务端窗口调整会影响实际占用。续派重新累计用量，沿用会话的历史内容仍计入输入。旧记录没有分项时显示破折号。
- 代码变更页在直接模式下显示本轮结束时保存在本机的脱敏预览（`DISPATCHER_ACTIVITY=off` 时不保存），已有改动的文件默认提示本机核对，显式保存基线后可显示相对预览。独立工作树显示相对初始基线的当前改动，含范围内未跟踪的文本文件。最多预览 30 项、单文件 15000 字符、总计 50000 字符。敏感文件、越界路径和部分敏感行隐藏，仍需在本机复核完整 diff。页面仅开放最新轮次预览。
- “派工对话”按轮次展示主代理的任务正文或续派反馈、DSH 的最终回复和本地验收记录。附加 `#任务ID/dialogue` 可直达最新一轮对话。指令与报告之间的执行过程在运行时默认展开，结束后自动收起。点击标题可回看，手动选择的开合状态在同一阶段刷新时保留。过程包含按顺序排列的工具摘要、DSH 上报的 `thinking` 块（点击展开）和工具调用前的 `text` 进度。按已提交的事件更新，未上报的内容无法展示。通过轮次选择器查阅以前的交互。缺失的内容会明确标注。验收状态由主代理在本机登记。
- 调度器保存每轮脱敏请求副本 `tasks/<id>/request-N.json`。回复取自本轮任务报告。面板按需加载对话，每条最多展示 32000 个字符。不会加载主代理的完整对话、系统提示、内部推理或原始工具流。旧记录可能只有回复或工具摘要。
- 过程正文单独保存在本机 `tasks/<id>/activity-N.json`，不进入 CLI 状态、结果或下一轮派工提示。每轮最多保留最近 160 段、合计 96000 字符，每段最多 8000 字符。脱敏可能遗漏业务信息。派工或续派前设置环境变量 `DISPATCHER_ACTIVITY=off` 可禁用本轮过程正文记录，工具摘要、任务正文、最终报告和 DSH 自身会话不受影响。
- 可选的 `title` 是 1 到 70 字的展示名称。请勿在标题、派工和反馈中写入凭证或个人信息。对话、工具摘要与 Diff 的自动脱敏有局限，本机其他进程可访问端口，勿转发或共享屏幕中的敏感内容。
- 仅对已结束的 `failed` 任务，按[人工复核流程](recovery.md#失败任务人工复核)使用 `review ID accept|revise --attempt N --failed --evidence`。原始状态和失败事件保留，按 `status=failed` 且 `review=accept` 识别复核通过。
- 点击“停止任务”并确认后，等待状态结束。只请求停止当前轮次，不回滚文件。验收由主代理在 CLI 完成，使用 `node $cli review $id accept --attempt N` 或 `node $cli review $id revise --attempt N` 更新面板。N 必须是本次已核实的轮次。相同结论幂等，修改时加 `--correct --evidence` 并从 stdin 提交含 reason 的 JSON，保留原结论，续派会重置当前轮次的验收标记。

## 复验和整合

```powershell
$j = node $cli result $id | ConvertFrom-Json
git -C $j.cwd status --short --untracked-files=all
git -C $j.cwd diff --check $j.base
git -C $j.cwd diff $j.base --
```

单独读取新增文件，检查未追踪与忽略项。复跑任务的测试并确认目标仓库 HEAD 和本地改动。直接模式中上述 Git 命令也包含原有改动，结合派工前记录与本轮 `files` 就地核对。仅在独立工作树模式下选择性移植已确认的修改，可用补丁或编辑工具，先检查冲突。复测后仅清理已安全整合的派工目录，不得丢弃未保存改动。调度器不会自动提交、推送、合并或强删 worktree。

## 工作树管理

- `node $cli worktrees` 列出本机受管工作树、大小、状态和集成提交（含归档和回收记录）。检查不删除文件。
- `node $cli worktrees --auto` 在原仓库根目录运行，对当前仓库中正常验收后因改动保留的未归档 auto 工作树补查，自动移除已完整集成的项目。返回本次尝试的任务及结果，空数组表示没有候选。
- `node $cli reclaim ID` 预览单项，`node $cli reclaim ID --apply` 复验并回收。条件和故障恢复见[工作树回收](monitoring.md#工作树回收)。

## 运行时

Headless 子进程仅继承操作系统目录、用户目录、命令搜索路径、区域设置等基础环境变量。数据库连接、第三方令牌、代理地址及任意项目变量不会自动传入。依赖特定环境的验证由主代理在授权环境复跑。这个限制不隔离文件读取、网络或 DSH 自身配置。

- 调度器在 `start`、`run`、`resume` 和 `doctor` 的 Headless 检查中使用 `--patch` 加载 `scripts/flash-max.yml`，指定 `deepseek-account`、`deepseek-flash` 和 `reasoningEffort: max`。自定义模型和思考强度时按轮次生成任务专用补丁，不改变共享预设。需要支持此配置的 DSH 及对应模型权限。面板显示派工预设，不代表服务端计费证明。此配置不修改桌面或其他 Headless 会话的默认值。

- Windows 桌面版在状态根下的 `desktop.json` 保存 `{"exe":"<桌面版主程序绝对路径>"}`，或显式设置 `DSH_DESKTOP_EXE`。使用桌面安装包内置 CLI，不调用命令行批处理。已验证 0.3.0-rc.4 和 0.3.0-rc.5，后续版本默认兼容，升级后重跑 `doctor`。
- 独立 CLI 可指定 `DSH_CLI` 为可执行文件或 JS 入口绝对路径，JS 入口需匹配其 Node 要求。未指定桌面端时，非 Windows 系统可直接解析 PATH 中的 `dsh`。
- `doctor` 仅检查版本和参数。出现 `MISSING_CREDENTIAL` 时，检查 Headless 所选模型和账号插件。桌面版登录不保证 Headless 自动启用账号。只使用明确授权的本地凭证配置，不读取或打印密钥，不把令牌写入参数或任务正文。
- 若沙箱阻止 DSH 初始化或调用服务，在当前环境允许的范围内申请对应授权。不要改用全权限执行。对写沙箱无法运行的编译工具，由主代理在获准的环境复验。
