# Windows Thunderbird acceptance

在体检仓库的 GitHub Actions 页面选择 **Windows Thunderbird acceptance**，在 `main` 分支手动运行。此任务只读本仓库中的测试文件，通过公开地址下载已发布的安装包。它不会创建发布、推送标签或更改更新源。请勿在个人电脑上运行 `run.ps1`。

| 参数 | 可选值 | 默认值 |
| --- | --- | --- |
| `target` | `all`、`doctor`、`renamer`、`assistant` | `all` |
| `channel` | `both`、`github`、`cnb` | `both` |
| `scenario` | `both`、`clean`、`upgrade` | `both` |
| `client` | `153.9.0esr`、`162.0` | `153.9.0esr` |

一次运行只使用一台 GitHub 托管 Windows x64 临时主机。默认四份全新配置共启动客户端十次。新装先永久安装当前版本，再重启验证。升级先安装上一版本，退出后重新打开并复核旧包，使用同一扩展 ID 安装新包，再次重启验证。任务从两个公开更新源核对当前版本和链接，使用下载的 XPI 进行文件升级。它不测试定时轮询、真实邮箱、外部模型或人工桌面操作。

任务只解压 [Mozilla 官方归档](https://archive.mozilla.org/pub/thunderbird/releases/)，不启动安装器。分别检查安装包和客户端的签名、固定摘要及应用构建号，随后对临时副本中的可执行文件设置出站阻止规则。客户端以无界面离线模式运行。每份配置只使用本地合成账号和两封样本邮件，模型请求由本机回环服务应答。测试结束后清理临时目录和规则，只保留作业日志与摘要。

检查本地扩展页面需要 Marionette 的应用界面上下文。依照 [Mozilla 自动化文档](https://source.firefox.dev/docs/remote/Security.html) 和[启动参数变更记录](https://bugzilla.mozilla.org/show_bug.cgi?id=2054896)，仅为临时 Thunderbird 子进程设置 `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`。不要把它写入系统环境或用户配置。Marionette 和模拟模型仅使用本机回环连接。失败日志只显示阶段和固定错误类别。

- 体检插件检查本地账号跳过、未知账号错误和再次执行。
- 更名插件检查中文标签、名称冲突保护和重启保留。
- 邮件助手检查旧设置、应用前确认、单封移动、原标签与新标签、未选邮件及重启状态。

更新安装基线时，先从两个发布站点核对新旧 XPI 的版本、ID、权限和 SHA-256，再评审 `addons.json`。升级客户端前需核对 Mozilla 的 `SHA512SUMS`、签名证书、解压后程序的 SHA-256 和 `application.ini` 的构建号，然后同步更新工作流可选版本与 `run.ps1`。如果清单变化、签名无效、网络隔离失败或安装结果不符，任务会失败。

本地可用 `python -I -B test/windows/test_acceptance.py` 运行模拟测试，无需启动 Thunderbird。
