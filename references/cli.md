# 使用与排障

需要 Node.js 22+、Git 和支持 Headless JSON、会话恢复、权限选项的 DSH。Windows 用 PowerShell 7。把 `$skill` 指向实际 Skill 根目录。命令保持在目标项目根目录执行。

```powershell
$skill = Join-Path $HOME '.agents/skills/agent-dispatcher'
$cli = Join-Path $skill 'scripts/dispatch.mjs'
node $cli doctor
$id = 'task-' + [guid]::NewGuid().ToString('N')
@{
  workspace = (Get-Location).Path
  role = 'implement'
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
- Windows 状态根目录为用户的 `AppData/Local/agent-dispatcher`，其他系统为 `~/.local/state/agent-dispatcher`。可用绝对路径 `DISPATCHER_HOME` 替换。`tasks/<id>` 保存每轮报告和当前状态。DSH 自身还会独立保存会话。报告可能含路径和业务信息，不要发布。调度器不保存中间推理或原始工具流。

## 复验和整合

```powershell
$j = node $cli result $id | ConvertFrom-Json
git -C $j.cwd status --short --untracked-files=all
git -C $j.cwd diff --check $j.base
git -C $j.cwd diff $j.base --
```

单独读取新增文件，检查未追踪与忽略项。复跑任务的测试并确认目标仓库 HEAD 和本地改动。选择性移植已确认的修改，可用补丁或编辑工具，先检查冲突。复测后仅清理已安全整合的派工目录，不得丢弃未保存改动。调度器不会自动提交、推送、合并或强删 worktree。

## 运行时

- Windows 桌面版在状态根下的 `desktop.json` 保存 `{"exe":"<桌面版主程序绝对路径>"}`，或显式设置 `DSH_DESKTOP_EXE`。使用桌面安装包内置 CLI，不调用命令行批处理。已验证 0.3.0-rc.4，升级后重跑 `doctor`。
- 独立 CLI 可指定 `DSH_CLI` 为可执行文件或 JS 入口绝对路径，JS 入口需匹配其 Node 要求。未指定桌面端时，非 Windows 系统可直接解析 PATH 中的 `dsh`。
- `doctor` 仅检查版本和参数。出现 `MISSING_CREDENTIAL` 时，检查 Headless 所选模型和账号插件。桌面版登录不保证 Headless 自动启用账号。只使用明确授权的本地凭证配置，不读取或打印密钥，不把令牌写入参数或任务正文。
- 若沙箱阻止 DSH 初始化或调用服务，在当前环境允许的范围内申请对应授权。不要改用全权限执行。对写沙箱无法运行的编译工具，由 Codex 在获准的环境复验。
