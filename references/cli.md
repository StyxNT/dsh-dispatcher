# 使用与排障

需要 Node.js 22+、Git 和支持 Headless JSON、会话恢复、权限选项的 DSH。Windows 用 PowerShell 7。把 `$skill` 指向实际 Skill 根目录。命令保持在目标项目根目录执行。

```powershell
$skill = Join-Path $HOME '.agents/skills/agent-dispatcher' # 示例路径，按实际 Skill 目录替换
$cli = Join-Path $skill 'scripts/dispatch.mjs'
node $cli doctor
$id = 'task-' + [guid]::NewGuid().ToString('N')
@{
  workspace = (Get-Location).Path
  role = 'implement'
  title = '空列表求和'
  workflow = 'tdd'
  scope = @('src/total.mjs','test/total.test.mjs')
  timeout = 1200
  task = '只处理 total([]) 返回 0。先写一条测试并验证预期失败，再做最小实现。运行 node --test test/total.test.mjs，汇报红绿两次退出码和断言。'
} | ConvertTo-Json | node $cli run $id
```

`run` 和 `resume` 在前台等到子进程退出。并发时用独立终端会话和任务 ID。另一终端可查询或取消。

```powershell
node $cli status
node $cli status $id
node $cli result $id
'仅修复已确认的失败断言，并复跑相同命令。' | node $cli resume $id
# 如需取消仍在运行的任务
node $cli cancel $id
```

- ID 用字母或数字开头，允许连字符和下划线，最长 64 字符，不重复使用。任务和反馈从标准输入读取。超时为 1–7200 秒，默认 1200。
- `investigate`、`review` 在指定目录只读执行。`implement`、`test` 必须给干净 Git 根目录绝对路径和非空 `scope`。目录用仓库相对路径、正斜杠，不写尾斜杠或通配符。`scope` 用于提示与事后检查，操作系统级写入范围是 worktree。忽略文件和外部副作用不在 Git 比对内。
- 权限按角色固定为 `read-only` 或 `workspace-write`。每轮附带 `--approval-policy never`，需要审批的操作会被拒绝。`cancel` 发送取消请求，等状态结束再操作。强制关闭终端可能留下锁，确认没有仍在工作的进程后再人工恢复，禁止盲删。
- 只有退出码 0、会话匹配且收到完成事件和非空报告时返回 `reported`。超出文件范围或改动 Git 基线将失败。`failed`、`timeout`、`cancelled` 都不是验收通过。确认会话可恢复、工作区未移动且无越界变更后，可在相同权限内重试。
- Windows 状态根目录为用户的 `AppData/Local/agent-dispatcher`，其他系统为 `~/.local/state/agent-dispatcher`。可用绝对路径 `DISPATCHER_HOME` 替换。`tasks/<id>` 保存每轮报告和当前状态。DSH 自身还会独立保存会话。报告可能含路径和业务信息，不要发布。调度器不保存原始工具输入和输出。

## 本机任务监控

运行 `node $cli dashboard` 启动或复用后台服务。点击返回的地址，默认 [任务监控](http://127.0.0.1:47831/)。仅监听 IPv4 回环，可用 `DISPATCHER_PORT` 选择 1024 至 65535 端口。`node $cli dashboard stop` 停止面板，派工进程继续运行。没有设置开机自启。重启电脑后可用同一条启动命令，或等下次 Skill 派工。

- 收件箱按“派工对话”“执行时间线”“代码变更”排序，默认显示派工对话。链接可在任务 ID 后加 `/dialogue`、`/flow` 或 `/diff`。打开指定任务时，若当前筛选排除了目标任务，会切换到目标工作区。
- 拖动分隔条可调节列表宽度，双击恢复默认。聚焦分隔条后，可用左右方向键微调，Home 和 End 跳到两端。浏览器记住所选工作区和列表宽度。窄屏下使用任务下拉框。点击“专注阅读”可隐藏列表、顶部工具栏和摘要，按 Esc 或点击“退出专注”恢复。
- 下拉框列出已有派工的工作区和各自的总任务数。状态计数跟随工作区和搜索词，任务列表再按状态筛选。“需关注”包括返工、失败、停止、中断和超时。手机用“当前任务”下拉框切换详情。
- 默认以原始派工的 `workspace` 归组，不使用 DSH 创建的临时工作树。针对项目下的子仓库或隔离副本，可在 `run` 输入中传入可选的 `projectRoot`，指向所属主代理项目现有目录的绝对路径。此值仅记录在本机任务目录的 `project.json`，不加入派工提示，也不会扩大权限。没有该字段的历史任务按原目录显示。面板使用文件夹名和目录标识，同名目录显示短标识。这里不读取主代理的项目列表或自定义显示名称。
- 面板约每秒读取状态，可搜索任务、切换轮次和加速回放。每轮保留最近 160 次工具操作、返回状态、可安全识别的命令和数字摘要。未上报的 Token 显示为破折号，已知步用量不等于最终账单。工具返回与命令成功分开判断。旧版任务没有可回放的工具明细。
- 点击详情顶部的 Token 查看本轮明细。生成速度估算为有计时的输出 Token 总数除以对应步骤总秒数，按步骤启动至首个已提交的内容或工具调用计时，包含请求等待，排除工具运行时间。缓存命中率仅统计上报缓存读取量的步骤，分母是这些步骤的普通输入、缓存读取和缓存写入之和。
- 上下文按最近完整步骤的输入与输出之和估算，Flash 预设按 DSH 默认窗口 1,048,576 Token 计算百分比。重试、压缩、工具结果及服务端窗口调整会影响实际占用。续派重新累计用量，沿用会话的历史内容仍计入输入。旧记录没有分项时显示破折号。
- 代码变更页显示最新工作区相对初始基线的当前改动，含范围内未跟踪的文本文件。最多预览 30 项、单文件 15000 字符、总计 50000 字符。敏感文件、越界路径和部分敏感行隐藏，仍需在本机复核完整 diff。历史轮次没有独立代码快照。
- “派工对话”按轮次展示主代理的任务正文或续派反馈、DSH 的最终回复和本地验收记录。附加 `#任务ID/dialogue` 可直达最新一轮对话。指令与报告之间的执行过程在运行时默认展开，结束后自动收起。点击标题可回看，手动选择的开合状态在同一阶段刷新时保留。过程包含按顺序排列的工具摘要、DSH 上报的 `thinking` 块（点击展开）和工具调用前的 `text` 进度。按已提交的事件更新，未上报的内容无法展示。通过轮次选择器查阅以前的交互。缺失的内容会明确标注。验收状态由主代理在本机登记。
- 调度器保存每轮脱敏请求副本 `tasks/<id>/request-N.json`。回复取自本轮任务报告。面板按需加载对话，每条最多展示 32000 个字符。不会加载主代理的完整对话、系统提示、内部推理或原始工具流。旧记录可能只有回复或工具摘要。
- 过程正文单独保存在本机 `tasks/<id>/activity-N.json`，不进入 CLI 状态、结果或下一轮派工提示。每轮最多保留最近 160 段、合计 96000 字符，每段最多 8000 字符。脱敏可能遗漏业务信息。派工或续派前设置环境变量 `DISPATCHER_ACTIVITY=off` 可禁用本轮过程正文记录，工具摘要、任务正文、最终报告和 DSH 自身会话不受影响。
- 可选的 `title` 是 1 到 70 字的展示名称。请勿在标题、派工和反馈中写入凭证或个人信息。对话、工具摘要与 Diff 的自动脱敏有局限，本机其他进程可访问端口，勿转发或共享屏幕中的敏感内容。
- 点击“停止任务”并确认后，等待状态结束。只请求停止当前轮次，不回滚文件。验收由主代理在 CLI 完成，使用 `node $cli review $id accept` 或 `node $cli review $id revise` 更新面板，续派会重置当前轮次的验收标记。

## 复验和整合

```powershell
$j = node $cli result $id | ConvertFrom-Json
git -C $j.cwd status --short --untracked-files=all
git -C $j.cwd diff --check $j.base
git -C $j.cwd diff $j.base --
```

单独读取新增文件，检查未追踪与忽略项。复跑任务的测试并确认目标仓库 HEAD 和本地改动。选择性移植已确认的修改，可用补丁或编辑工具，先检查冲突。复测后仅清理已安全整合的派工目录，不得丢弃未保存改动。调度器不会自动提交、推送、合并或强删 worktree。

## 运行时

- 调度器在 `run`、`resume` 和 `doctor` 的 Headless 检查中使用 `--patch` 加载 `scripts/flash-max.yml`，指定 `deepseek-account`、`deepseek-flash` 和 `reasoningEffort: max`。需要支持此配置的 DSH 及对应模型权限。面板显示派工预设，不代表服务端计费证明。此配置不修改桌面或其他 Headless 会话的默认值。

- Windows 桌面版在状态根下的 `desktop.json` 保存 `{"exe":"<桌面版主程序绝对路径>"}`，或显式设置 `DSH_DESKTOP_EXE`。使用桌面安装包内置 CLI，不调用命令行批处理。已验证 0.3.0-rc.4，升级后重跑 `doctor`。
- 独立 CLI 可指定 `DSH_CLI` 为可执行文件或 JS 入口绝对路径，JS 入口需匹配其 Node 要求。未指定桌面端时，非 Windows 系统可直接解析 PATH 中的 `dsh`。
- `doctor` 仅检查版本和参数。出现 `MISSING_CREDENTIAL` 时，检查 Headless 所选模型和账号插件。桌面版登录不保证 Headless 自动启用账号。只使用明确授权的本地凭证配置，不读取或打印密钥，不把令牌写入参数或任务正文。
- 若沙箱阻止 DSH 初始化或调用服务，在当前环境允许的范围内申请对应授权。不要改用全权限执行。对写沙箱无法运行的编译工具，由主代理在获准的环境复验。
