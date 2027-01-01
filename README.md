# Account Doctor

**[English](./README.en.md)** | 中文

![Thunderbird](https://img.shields.io/badge/Thunderbird-121%2B-%230F8FFF?logo=thunderbird&logoColor=white)
![Version](https://img.shields.io/badge/version-0.0.14-indigo)
![License](https://img.shields.io/badge/license-MIT-green)

> Thunderbird 账户体检插件：一键检测全部或单个邮箱账户的 IMAP 收件箱同步、POP3 登录和响应耗时。

## 仓库迁移说明

为避免旧 Git 记录中的个人联系方式继续公开，我们把项目迁移到经过清理的新仓库。项目地址、扩展 ID 和更新渠道保持不变。

- **使用 Thunderbird 的用户**可在「附加组件和主题」中检查更新。已安装 0.0.14 的用户无需重装。若自动更新失败，请按原渠道下载 [GitHub 版 XPI](https://github.com/borisxxz/thunderbird_account_doctor/releases/download/v0.0.14/account_doctor-0.0.14-github.xpi) 或 [CNB 版 XPI](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases/download/v0.0.14/account_doctor-0.0.14-cnb.xpi)，从文件覆盖安装，无需卸载。
- **使用源码的用户**请先保存本地改动，再从 [GitHub](https://github.com/borisxxz/thunderbird_account_doctor) 或 [CNB](https://cnb.cool/boris007/thunderbird_account_doctor) 重新克隆。仅移入需要的改动，避免从旧副本推送历史分支、标签或镜像。

## 0.0.14 更新日志

- 点击**检测全部账户**后，如果读取账户列表失败或超时，面板会显示错误，并保留本次会话中仍有效的检测结果、时间和可重试的失败账户。列表恢复后，由你决定何时再检测。
- 另一个面板读到账户变更或完成检测后，当前面板会在下次刷新时同步账户列表、汇总和重试数量。刷新本身不会连接邮箱。
- 如果当前选中的账户被替换，或正在使用的重试按钮因失败记录清空而隐藏，键盘焦点会回到**检测全部账户**。

扩展 ID、权限和两个渠道的自动更新方式保持不变。

## 0.0.13 更新日志

- 全量检测和批量重试都会显示**本轮进度**，例如“已处理 12 / 30”。跳过、无法核对或因变更退出的账户也算已处理。顶部汇总仍按各账户的最近结果统计。
- 点击**停止检测**后，插件不再连接后续账户。已发出的请求会等到返回或超时，已完成的结果会保留。滚动长列表时，进度和停止按钮会留在顶部。关闭面板不会停止检测，重新打开即可查看进度或停止。
- **仅重试失败账户**按钮会显示可重试的数量。点击后只复测列表中仍然失败且未变更的账户。读取名单出错、未检测或已跳过的账户不会加入。中途停止后，尚未复测的账户保留原失败记录，可以再次重试。

## 0.0.12 更新日志

- 面板按账户汇总最近一次检测的正常、失败和跳过数量。读取名单失败会单独提示，复测时保留其他未变账户的结果。
- 单独检测前会核对所选账户。发现账户已移除或变更时，面板会清除旧结果并提示重新选择，键盘焦点也不会转给同编号的新账户。
- 全量检测会在连接前再次核对排队的账户，关闭面板后仍然有效。核对失败或超时的账户显示“未检测”，后续账户继续检测。
- Thunderbird 处于离线模式时，插件会提示联机后手动重试。找不到 IMAP 收件箱时会报告失败，避免同步账户根目录。

## 功能

- **一键全量体检**：点击工具栏按钮 → **检测全部账户**，按协议依次检测每个支持的账户，返回连通状态与耗时（ms）。
- **单账户检测**：点击账户右侧 **检测** 按钮，单独复测指定账户。
- **结果保留**：检测结果保留在后台会话内存中，不会自动重复触发，并显示上次检测时间。
- **双语界面**：自动跟随 Thunderbird 界面语言（中文 / English），适配亮暗主题。

### 如何查看检测结果

顶部按连接正常、连接失败、已跳过汇总本次会话中各账户最近一次已完成的检测。未检测、检测中及读取账户列表失败均不计数。可用 Tab 选择账户，用回车复测。面板会自动刷新已有结果，不会自行启动检测。若后台暂时无法响应，面板会保留上次显示并暂停检测按钮。恢复后请先核对结果，再决定是否重试。

重新打开面板或完成检测时，插件会核对账户列表。确认账户已删除、显示邮箱或名称已变更、协议或跳过原因已改变后，后台会移除旧结果。即使随后读取列表失败或改回原名，旧结果也不会重新计入汇总。轮到某个账户复测时，它上次的结果就退出统计，其他未变化账户的结果仍可查看。

点击单个账户的“检测”时，插件会核对你选择的账户。如果它已被移除，或显示邮箱、名称、协议或可检测状态发生变化，插件会刷新列表并提示重新选择。旧按钮不会触发新账户的连接，也不会清除新账户已有的结果。

全量检测只处理开始时读到的账户。轮到排队等待的账户时，后台会先[单独核对该账户](https://webextension-api.thunderbird.net/en/mv2/accounts.html)，即使面板已关闭也一样。确认已删除或变更的目标会退出本次队列，即使随后恢复原样。核对失败或超过 10 秒时，插件不会连接该账户，面板显示“未检测”，不计入汇总。后面的账户照常检测，你可以稍后单独重试。

正在检测的账户发生变化时，已发出的请求可能继续运行。面板重新核对名单后会移除失效结果，键盘焦点不会转给同编号的新账户。

## 工作原理

- 原生接口返回失败状态码或触发超时后，面板会显示具体原因。
- 面板会立即标红最近一次读取账户列表的错误，不计入连接失败数。单账户复测遇到这个错误时，只有该账户的旧结果会被清除。下次空闲刷新时，面板会优先使用后台新取得的列表，必要时重新读取。
- IMAP 仍使用 Thunderbird 原生收件箱同步，可能按账户设置更新本地缓存。POP3 仅验证登录，认证后结束，不调用收信操作。登录成功不代表已验证下载邮件。其他协议和本地账户显示跳过。
- 插件在每次探测前检查 Thunderbird 的离线模式。离线时会提示联机后重试，不发起新的 IMAP 同步或 POP3 登录。恢复联机后，手动检测才会更新结果。
- Thunderbird 找不到 IMAP 收件箱时，插件会报告失败，避免误同步账户根目录。
- 插件不会发送测试邮件，不扫描或删除历史探测文件夹，即使文件夹名称以 .doctor-probe- 开头。仅声明 accountsRead 权限。实验接口仍有访问 Thunderbird 内部功能的能力。
- 获取账户列表最多等 10 秒，原生探测最多等 20 秒，后台另设 25 秒响应上限。超时后忽略迟到结果，继续检测下一个账户。超时表示已停止等待，不能保证底层网络连接已断开。
- 重复点击只保留正在运行的任务。列表加载失败后可重试。判断依据见 [Mozilla IMAP 文件夹接口](https://searchfox.org/comm-central/source/mailnews/imap/public/nsIMsgImapMailFolder.idl) 和 [POP3 认证流程](https://searchfox.org/comm-central/source/mailnews/local/src/Pop3Client.sys.mjs)。

## 安装与双渠道自动更新

- **国内推荐（CNB 更新源）**：从 [CNB Releases](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases)（或 GitHub Release）下载 `account_doctor-*-cnb.xpi` → Thunderbird `工具 → 附加组件和主题` → 齿轮 → **从文件安装附加组件…**
- **GitHub 更新源**：从 [GitHub Releases](https://github.com/borisxxz/thunderbird_account_doctor/releases) 下载 `account_doctor-*-github.xpi` 同上安装。
- **临时调试**时，选择齿轮 → **调试附加组件** → **Load Temporary Add-on…**，载入发布的 `.zip` 或本地源码目录的 `manifest.json`。临时加载的扩展重启后失效，不参与自动更新。

两个渠道使用同一个扩展 ID，任选其一即可。试用候选版时建议使用独立的 Thunderbird 配置，以免替换日常使用的版本。

## 测试与发布

```bash
node --test test/*.test.mjs
python test/package-check.py
```

第一条命令运行离线模拟测试和升级清单检查。第二条命令使用 Python 3 和 npx 在临时目录按渠道分别打包，首次运行需下载 web-ext 8。脚本检查 ZIP 名称、XPI 内容、CRC、更新地址、插件 ID 和版本，退出后删除临时包。不会安装插件或操作真实邮箱。

可运行 `node --test test/batch.test.mjs test/session.test.mjs test/popup.test.mjs`，用合成账户联测面板、后台和探测接口。测试覆盖批量进度、停止检测、重试失败账户、删户、改名、协议变化、名单读取失败时保留结果、多个面板同步、键盘焦点和超时后的迟到回调。要在 Thunderbird 中核对实际收件箱数量、文件夹和服务器记录，按 [IMAP 与 POP3 隔离验收](test/protocol/README.md)运行。

发布中断演练 `python3 test/mirror-feed.test.py` 依赖 Linux 的 Bash、Git 钩子和目录结构，在 Windows 上请在 WSL 运行此项。实际同步命令仍可直接使用 PowerShell。

### 复核公网更新源

两站发布完成后，在仓库根目录运行 `python -I -B test/public-updates.py`。脚本通过 HTTPS 直连两站，在临时目录核对更新清单、下载链接、XPI 的版本、ID、权限和更新源。它用 [验收记录](test/windows/addons.json) 中的 `doctor.current` 校验两个渠道的 SHA-256，再比较三个 XPI 的运行文件，检查两站 ZIP 与各自渠道的 XPI 是否逐字节一致。无需令牌，不启动 Thunderbird。若本地版本、CNB 清单或验收记录尚未同步，检查会失败。

2027-01-01 复核通过。[GitHub](https://github.com/borisxxz/thunderbird_account_doctor/releases/tag/v0.0.14) 和 [CNB](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases/tag/v0.0.14) 的更新源均提供 0.0.14。三个 XPI 的运行文件都与发布标签一致。两站分别构建的 CNB 版 XPI 时间戳和整包哈希不同，包内 13 个条目内容逐字节相同。

### 已验证范围与待办

0.0.14 两个渠道的候选包在 Linux 版 Thunderbird 153.9.0 ESR 和 162.0 上均通过了从文件安装、重启和隔离协议验收。四组重启后扩展均保持启用，版本、权限和更新地址正确。模拟全量检测读取名单失败时，原结果、时间和重试按钮均保留。另用两个独立扩展窗口验证，第二个窗口离线检测失败、联机后手动重试成功，原窗口均在下次轮询时同步结果并恢复键盘焦点。正式包的运行文件与候选包一致。

Windows x64 的 Thunderbird 153.9.0 ESR 和 162.0 都通过了两个渠道的 0.0.11 新装、0.0.10 → 0.0.11 原位升级及重启检查。测试使用本地合成账户，确认能跳过本地账户、报告不存在的账户并继续检测。可按[共享验收说明](test/windows/README.md)选择 `target=doctor` 复测。

- **协议验收**使用 Linux 版 Thunderbird 153.9.0 ESR 和 162.0 连接隔离的 Dovecot。两版都通过了连接拒绝、20 秒超时和恢复后单账户复测。IMAP 本地收件箱从 0 封同步到 2 封，新增样本后复测到 3 封。POP3 只登录，未下载或删除邮件。两种账户的历史探测目录和样本均保留。公网服务商、TLS、OAuth 和系统断网仍待验证。
- **双渠道首次定时更新**已在 Linux 和 Windows Server 2022 x64 上通过。Thunderbird 153.9.0 ESR 和 162.0 各用独立的无邮箱配置永久安装 GitHub 或 CNB 的 0.0.10，首次定时检查从对应公网渠道升级至 0.0.11。八组安装包摘要均匹配，重启后仍启用。Linux 上已复核到期前的行为，下一次每日检查仍待验证。详见[实测时间和复测方法](test/scheduled/README.md)。

### 从 GitHub 发布并在本机同步 CNB

1. 准备新版本时，保留 `updates-cnb.json` 中上一次可下载的版本，在 `test/update-channel.test.mjs` 中将 `transition` 设为该版本与待发布版本。在独立配置中验证扩展 ID、权限和两个更新地址。将发布提交快进到 GitHub 的 `main`，只推送指向该提交的新附注标签 `v<版本号>`。
2. GitHub Actions 在草稿中上传 ZIP、两种 XPI 和 `updates.json` 后公开发布。手动运行工作流只做构建和检查。该工作流无需 CNB 凭据，也不会自动推送 CNB。
3. 等 GitHub 发布可见后，在已审核的本机仓库根目录运行下面的命令。将 `vX.Y.Z` 换成刚发布的标签。需要 Python 3、Git 和 Bash。Windows 可在 PowerShell 中运行，脚本从 Git for Windows 的安装目录调用 `bin/bash.exe`，不依赖 WSL。两站 HTTPS 推送沿用本机 Git 认证，无需在命令或仓库中填写令牌。

```bash
python test/sync-cnb.py vX.Y.Z
python test/sync-cnb.py vX.Y.Z --apply
```

第一条命令只核对 GitHub 的附注标签、四个附件的大小与 SHA-256、包内文件与标签内容，以及最新更新源。第二条命令重复核验，在临时仓库中快进 CNB 的 `main` 并补齐这一个标签。等 CNB 构建的 XPI 与 GitHub 托管的 CNB 版内容一致后，才生成清单提交并依次推送 GitHub 和 CNB。最后复核两站分支、标签、更新源与下载包。原工作区保持不变，完成后可正常拉取最新的 `main`。

4. 两站同步后，快进本地 `main`。用两站各自公开的 XPI 核对版本和 SHA-256，再将 `test/windows/addons.json` 中的 `doctor.current` 移到 `doctor.previous`，填入新版本的 `doctor.current`。本地候选包与发布包的 ZIP 时间戳可能不同，不能直接沿用候选包的摘要。运行 `python -I -B test/public-updates.py` 复核。

**清单提交署名**优先沿用 `GIT_AUTHOR_*` 和 `GIT_COMMITTER_*` 环境变量及项目有效的 Git 姓名、邮箱。完全未配置时仅本次使用 `Account Doctor Mirror <account-doctor-mirror@localhost>`，不改项目或全局设置。若只设置了一部分，首次推送前会停止并提示补齐。复用已有提交无需配置署名。

**中断后**，先确认发布附件仍然可用，再重跑同一条带 `--apply` 的命令。若 GitHub 已收到清单提交，工具只接受紧接在标签之后、单亲且仅更新清单的提交，要求重新验证后生成的清单逐字一致、CNB 标签对象相同，且 CNB 的 `main` 停在标签提交或该清单提交。它复用原提交，已同步时不重复推送。若已有其他提交、分支分叉、标签不同或内容不符，停止并核查，保留现有标签。

## 兼容性

Thunderbird 121+。使用了 Experiment API（`api/SyncProbe/`），自用无限制；若上架 ATN 需提交源码审核。

## License

[MIT](./LICENSE)
