# 仓库贡献指南（Repository Guidelines）

## 项目结构

- `skills/dsh-dispatcher/` 是主技能目录。先读其中的 `SKILL.md` 了解派工流程，再从 `scripts/dispatch.mjs` 查看命令入口。运行时代码放在 `scripts/`，监控面板的页面、脚本、样式和字体放在 `web/`。
- `skills/dsh-dispatcher-init/SKILL.md` 定义首次配置流程。修改主技能的 `scripts/settings.mjs` 中的配置项或默认值时，同步更新初始化说明。
- 操作手册放在 `skills/dsh-dispatcher/references/`，设计说明放在 `docs/`，测试放在 `tests/`。安装后的技能应能独立运行，不依赖仓库根目录下的文档和测试。

## 本地开发

准备 Node.js 22 或更高版本和 Git，在仓库根目录运行以下命令。命令行工具和监控面板可直接从源码运行，无需安装 npm 依赖或构建。

| 命令 | 用途 |
| --- | --- |
| `node --test tests/*.test.mjs` | 运行全部自动化测试 |
| `node --test tests/worktrees.test.mjs` | 单独运行工作树管理回归测试 |
| `node skills/dsh-dispatcher/scripts/dispatch.mjs doctor` | 检查本机 DSH 版本和命令行参数支持情况 |
| `node skills/dsh-dispatcher/scripts/dispatch.mjs dashboard` | 启动本地监控面板并输出访问地址 |

修改面板服务端代码后，先在面板启动命令末尾加上 `stop` 停止服务，再执行原命令并刷新浏览器。

## 编码规范

使用 ES 模块、单引号和分号，导入 Node.js 内置模块时加上 `node:` 前缀。新建运行时模块使用两个空格缩进，修改已有文件时沿用周边风格。函数名用小驼峰，模块文件名用小写字母和连字符，例如 `approval-detail.mjs`。统一使用 LF 换行。仓库暂未配置格式化或静态检查工具。

## 测试与安全

使用 `node:test` 和 `node:assert/strict`，测试文件命名为 `tests/<功能名>.test.mjs`。行为变更应补充回归用例，覆盖正常流程和应当拒绝操作的情况。仓库暂未设置最低覆盖率。

使用临时 Git 仓库和 `tests/worker.mjs` 模拟 DSH，避免测试调用真实模型。技能流程的人工回归场景见 `tests/skill-scenarios.md`。

真实派工可能将文件内容发送给模型服务商。测试数据和截图中不得包含真实凭证、个人路径或实际任务日志。

## 提交与拉取请求

提交标题使用简短的中文动宾短语，例如 `修复工作树回收前的状态检查`。提交拉取请求时，说明行为变化，关联相关议题，并列出验证命令和结果。涉及面板外观或交互的改动，请附脱敏截图。
