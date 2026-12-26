# 从 GitHub 安装并验收 DSH Dispatcher

给新主代理的执行清单。若用户只要求安装，到验收为止，不对用户项目派工。需要能运行本机命令，只有网页阅读能力时请说明限制。以下示例使用 PowerShell 7，其他宿主可用等价的文件操作和 UTF-8 标准输入调用同一个 Node CLI。

## 1. 确认环境和目录

- 检查 `node --version`（22 或更新）、`git --version`、Windows 下的 `$PSVersionTable.PSVersion`（7+）。不需要 npm install。缺依赖时通过用户认可的渠道安装。DSH 请从 [DeepSeek Harness 官方仓库](https://github.com/deepseek-ai/deepseek-harness) 获取，账号登录由用户在可信客户端完成。
- 识别宿主的 Skill 搜索路径。下面以兼容 `~/.agents/skills` 的宿主为例。若宿主不支持 Skills，将仓库放在独立工具目录，并在获准的宿主指令中引用其 SKILL.md 绝对路径。不要放在业务仓库内。
- 需要 GitHub 仓库读取权限。若已检出或目录是指向仓库的链接，直接复用，检查来源和本地修改，禁止覆盖。安装链接分别指向 skills/dsh-dispatcher 与 skills/dsh-dispatcher-init 子目录。旧链接若指向仓库根，先核对目标，再移除链接本身并重建，保留源目录。

```powershell
$repo = Join-Path $HOME 'src/dsh-dispatcher' # 已检出时改为实际仓库根目录
if (!(Test-Path -LiteralPath $repo)) {
  git clone https://github.com/StyxNT/dsh-dispatcher.git $repo
  if ($LASTEXITCODE) { throw 'Clone failed' }
}
$source = Join-Path $repo 'skills/dsh-dispatcher'
if (!(Test-Path "$source/SKILL.md")) { throw 'Check repository layout' }
$skill = Join-Path $HOME '.agents/skills/dsh-dispatcher'
if (!(Test-Path -LiteralPath $skill)) {
  New-Item -ItemType Directory -Force -Path (Split-Path $skill) | Out-Null
  $kind = if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }
  New-Item -ItemType $kind -Path $skill -Target $source -ErrorAction Stop
}
$init = Join-Path (Split-Path $skill) 'dsh-dispatcher-init'
$initSource = Join-Path $repo 'skills/dsh-dispatcher-init'
if (!(Test-Path "$initSource/SKILL.md")) { throw 'Missing setup skill' }
if (!(Test-Path -LiteralPath $init)) {
  $kind = if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }
  New-Item -ItemType $kind -Path $init -Target $initSource -ErrorAction Stop
}
if (!(Test-Path "$init/SKILL.md")) { throw 'Check setup skill link' }
$cli = Join-Path $skill 'scripts/dispatch.mjs'
foreach ($item in 'SKILL.md','scripts/dispatch.mjs','scripts/flash-max.yml','references/cli.md','web/index.html') {
  if (!(Test-Path -LiteralPath (Join-Path $skill $item))) { throw "Missing $item" }
}
```

## 2. 选择一个运行时

Windows DSH Desktop 从 0.3.0-rc.4 起默认兼容。新版仍需验证 Headless 参数和审批插件握手。通过快捷方式目标或正在运行的应用确认主程序绝对路径，检查相邻的 resources/app.asar。不要猜路径或运行来源不明的文件。以下命令在新 PowerShell 会话运行，将占位符换成实际路径。

```powershell
$exe = (Resolve-Path -LiteralPath '<DSH 桌面主程序绝对路径>').Path
if (!(Test-Path -LiteralPath (Join-Path (Split-Path $exe) 'resources/app.asar'))) { throw 'Missing desktop package' }
$env:DSH_DESKTOP_EXE = $exe
node $cli doctor
if ($LASTEXITCODE) { throw 'DSH probe failed' }
```

确认返回 source 为 desktop、headless 为 true、defaultApproval 为 tiered。reviewCompatible 应为 true，version 不低于 minimumReviewVersion，否则不能认为原生审批可用。不要自行降级、替换模型或更改权限。要让新会话也能找到桌面端，可在用户授权范围内保存路径。

```powershell
$state = $env:DISPATCHER_HOME ?? (Join-Path $HOME 'AppData/Local/dsh-dispatcher')
if (![IO.Path]::IsPathFullyQualified($state)) { throw 'Expected absolute state path' }
[void][IO.Directory]::CreateDirectory($state)
$config = Join-Path $state 'desktop.json'
if (!(Test-Path -LiteralPath $config)) {
  @{exe=$exe} | ConvertTo-Json | Out-File -LiteralPath $config -Encoding utf8NoBOM -NoClobber
}
```

已有配置不覆盖。用新会话重设 $skill、$cli 并复查 doctor，确认环境和持久配置一致。状态目录放在项目外。读取顺序为 DSH_DESKTOP_EXE、DSH_CLI、desktop.json，非 Windows 最后可从 PATH 查找 dsh。

仅用独立 CLI 时，在宿主环境设置 `DSH_CLI` 为实际可执行文件或 Node JS 入口绝对路径，不能用 .cmd、.bat 或 .ps1。移除冲突的桌面端环境覆盖后运行 `node $cli doctor`，预期 source 为 cli 或 node，默认 strict。独立入口仍须支持本仓库的账号与模型预设，不能假设支持桌面审批插件。

## 3. 离线验收与宿主接入

```powershell
Push-Location $repo
try {
  node --test tests/*.test.mjs
  if ($LASTEXITCODE) { throw 'Tests failed' }
} finally { Pop-Location }
node $cli dashboard
```

测试使用本地替身，需允许子进程、临时 Git 工作树和本机监听。检查零失败和跳过数。面板返回本机 URL，确认能打开。禁止向公网转发。受限环境无法启动时单列为未验证。重载宿主或开启新会话，验证主代理可定位 SKILL.md 和 CLI。首次配置请在目标项目调用 `$dsh-dispatcher-init`，按授权选择项目、全局或两者。只要求安装时不写用户指令。无自动会话标识的宿主按 [主任务分组](cli.md#主任务分组) 配置。

## 4. 真实验收

doctor 只探测版本和参数。实际派工会将任务和工具读取的内容发送给模型，可能消耗额度。仅在已获授权时执行，向用户提供上一步面板链接和任务 ID。使用独立空目录和随机校验码，不把答案写入任务。

```powershell
$id = 'check-' + [guid]::NewGuid().ToString('N')
$sample = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) $id)
$code = [guid]::NewGuid().ToString('N')
Set-Content -LiteralPath (Join-Path $sample.FullName 'check.txt') -Value $code
@{ workspace=$sample.FullName; role='investigate'; permission='read-only'
   task='仅使用 read 读取 check.txt，只返回文件中的校验码。禁止写入、提权、运行命令或访问其他文件。'
   timeout=120 } | ConvertTo-Json | node $cli start $id
if ($LASTEXITCODE) { throw 'Check startup status' }
node $cli wait $id --timeout 130
$j = node $cli result $id | ConvertFrom-Json
if ($j.status -ne 'reported' -or $j.answer -cnotmatch "(?<![0-9a-fA-F])$code(?![0-9a-fA-F])" -or $j.tools -ne 1) { throw 'Inspect task before acceptance' }
```

检查时间线只有指定读取且无异常审批，再执行 `node $cli review $id accept --attempt $j.attempt`。若收到意外提权请求，不批准，按 [审批操作](cli.md#三级权限审批) 处理。宿主不保留后台进程时先核对原任务状态和残留进程。中断任务不能直接续派，确认无重复执行风险后使用新 ID 和前台 run。

若出现 MISSING_CREDENTIAL，桌面登录可能尚未在 Headless 启用。在已验证的桌面版本中，先确认用户同意复用账号，这会影响其他 Headless 任务和额度。备份已有的 `~/.dsh/profiles/headless/cordis.patch.yml`，仅合并以下三个插件开关，保留其他设置，避免重复 ID。没有对应插件或结构不符时停止修改并报告。不要读取凭证文件或打印完整配置。

```yaml
- id: credentials
  disabled: false
- id: authorization
  disabled: false
- id: deepseek-account
  disabled: false
```

修正后使用新 ID 再测。无法验证时明确报告卡在哪一步。交付时列出安装目录、运行时与版本、默认规则、测试结果、面板链接、真实验证结果和持久修改。更新前检查本地变更，干净的同源分支可用 `git pull --ff-only`，重启旧面板并复验。回退时恢复备份和宿主规则，保留用户任务记录与未合并工作树。
