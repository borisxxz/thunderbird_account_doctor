# Windows Thunderbird acceptance

在体检仓库的 GitHub Actions 页面选择 **Windows Thunderbird acceptance**，在 `main` 分支手动运行。此任务只读本仓库中的测试文件，通过公开地址下载已发布的安装包。它不会创建发布、推送标签或更改更新源。请勿在个人电脑上运行 `run.ps1`。

| 参数 | 可选值 | 默认值 |
| --- | --- | --- |
| `target` | `all`、`doctor`、`renamer`、`assistant` | `all` |
| `channel` | `both`、`github`、`cnb` | `both` |
| `scenario` | `both`、`clean`、`upgrade` | `both` |
| `client` | `153.9.0esr`、`162.0` | `153.9.0esr` |

一次运行只使用一台 GitHub 托管 Windows x64 临时主机。默认四份全新配置共启动客户端十次。新装先永久安装当前版本，再重启验证。升级先安装上一版本，退出后重新打开并复核旧包，使用同一扩展 ID 安装新包，再次重启验证。任务从两个公开更新源核对当前版本和链接，使用下载的 XPI 进行文件升级。它不测试定时轮询、真实邮箱、外部模型或人工桌面操作。

## 邮件助手 0.0.32

单独验收邮件助手时选 `target=assistant`、`channel=both`、`scenario=both`，再分别选择两个客户端各运行一次。每次覆盖 GitHub 和 CNB 两个渠道的 0.0.32 新装、0.0.31 → 0.0.32 文件升级和重启。选择 `all` 会额外校验其他插件的公开清单，需要先核准它们的版本。

两个版本都将 HTTP、HTTPS 网站访问和写信权限 `compose` 列为可选权限，均未声明 `compose.send` 或 `compose.save`。脚本用 [addons.json](addons.json) 中的 `permissions` 核对必需权限，版本内的同名字段优先。可选权限按版本的 `optional_permissions` 核对，未列出时应为空。

每个渠道的 SHA-256 取自该渠道更新清单指向的 XPI。0.0.32 的 CNB 原站包与 GitHub 上同名的 CNB 镜像包解压内容相同，压缩包摘要不同。`cnb` 字段使用 CNB 原站包的摘要。

## 历史验收记录

验收脚本提交 [`09060ca7`](https://github.com/borisxxz/thunderbird_account_doctor/commit/09060ca77845c4753b7d94ac83f29b2071315a88) 在 153.9.0 ESR 和 162.0 上均完成了四个场景。两次运行都选择了全部插件、两个渠道和两种安装方式。下表为这两次运行的版本记录。

| 插件 | 升级起点 | 新装及升级终点 |
| --- | --- | --- |
| 账号体检 | 0.0.10 | 0.0.11 |
| 账号更名 | 0.0.5 | 0.0.6 |
| 邮件助手 | 0.0.28 | 0.0.29 |

公开更新清单由验收脚本在启动前读取。另一次 Linux ESR 测试在隔离网络用本机 HTTPS 服务回放清单，显式触发客户端后台检查。两个测试都没有等待客户端按计划从公网获取更新。

2027-01-01，账户体检在 Linux 和一次性 Windows Server 2022 x64 虚拟机中另行通过了[双渠道定时自动更新验收](../scheduled/README.md)。Thunderbird 153.9.0 ESR 和 162.0 都在首次定时检查时从对应公网渠道将插件从 0.0.10 升级至 0.0.11。后续的 Windows 复测见[项目交接](../../项目交接.md)。每日重复轮询仍待验证。

## 执行方式与边界

任务只解压 [Mozilla 官方归档](https://archive.mozilla.org/pub/thunderbird/releases/)，不启动安装器。分别检查安装包和客户端的签名、固定摘要及应用构建号，随后对临时副本中的可执行文件设置出站阻止规则。客户端以无界面离线模式运行。每份配置只使用本地合成账号和两封样本邮件，模型请求由本机回环服务应答。测试结束后清理临时目录和规则，只保留作业日志与摘要。

检查本地扩展页面需要 Marionette 的应用界面上下文。依照 [Mozilla 自动化文档](https://source.firefox.dev/docs/remote/Security.html) 和[启动参数变更记录](https://bugzilla.mozilla.org/show_bug.cgi?id=2054896)，仅为临时 Thunderbird 子进程设置 `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`。不要把它写入系统环境或用户配置。Marionette 和模拟模型仅使用本机回环连接。失败日志只显示阶段和固定错误类别。

- 体检插件检查本地账号跳过、未知账号错误和再次执行。
- 更名插件检查中文标签、名称冲突保护和重启保留。
- 邮件助手检查旧设置、应用前确认、单封移动、原标签与新标签、未选邮件及重启状态。升级前的旧版和新装或升级后的新版均应没有默认网站访问权限。脚本仅为新版授予 `http://127.0.0.1/*`，重启后复查授权范围。各阶段都核对未获授 `compose` 及其子权限。此步骤不覆盖手动授权弹窗、智能回复的生成与写入或全文翻译。

更新安装基线时，先从两个发布站点核对新旧 XPI 的版本、ID、权限和 SHA-256，再评审 `addons.json`。升级客户端前需核对 Mozilla 的 `SHA512SUMS`、安装包和客户端的签名、解压后程序的 SHA-256 和 `application.ini` 的构建号。同步更新工作流可选版本与 [clients.json](clients.json) 的 `Archive`、`Client`、`Build`，证书变化时一并复核 `run.ps1` 的签名检查。定时更新和本任务共用这份客户端基准。如果清单变化、签名无效、网络隔离失败或安装结果不符，任务会失败。

本地可用 `python -I -B test/windows/test_acceptance.py` 运行模拟测试，无需启动 Thunderbird。
