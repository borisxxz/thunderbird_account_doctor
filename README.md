# Account Doctor

**[English](./README.en.md)** | 中文

![Thunderbird](https://img.shields.io/badge/Thunderbird-121%2B-%230F8FFF?logo=thunderbird&logoColor=white)
![Version](https://img.shields.io/badge/version-0.0.11-indigo)
![License](https://img.shields.io/badge/license-MIT-green)

> Thunderbird 账户体检插件：一键检测全部或单个邮箱账户的 IMAP 收件箱同步、POP3 登录和响应耗时。

## 功能

- **一键全量体检**：点击工具栏按钮 → **检测全部账户**，按协议依次检测每个支持的账户，返回连通状态与耗时（ms）。
- **单账户检测**：点击账户右侧 **检测** 按钮，单独复测指定账户。
- **结果保留**：检测结果保留在后台会话内存中，不会自动重复触发，并显示上次检测时间。
- **双语界面**：自动跟随 Thunderbird 界面语言（中文 / English），适配亮暗主题。

## 工作原理

0.0.11 修复了探测失败时错误详情丢失的问题。原生接口返回失败状态码或触发超时后，插件现在能显示具体原因。

- IMAP 仍使用 Thunderbird 原生收件箱同步，可能按账户设置更新本地缓存。POP3 仅验证登录，认证后结束，不调用收信操作。登录成功不代表已验证下载邮件。其他协议和本地账户显示跳过。
- 插件不会发送测试邮件，不扫描或删除历史探测文件夹，即使文件夹名称以 .doctor-probe- 开头。仅声明 accountsRead 权限。实验接口仍有访问 Thunderbird 内部功能的能力。
- 获取账户列表最多等 10 秒，原生探测最多等 20 秒，后台另设 25 秒响应上限。超时后忽略迟到结果，继续检测下一个账户。超时表示已停止等待，不能保证底层网络连接已断开。
- 读取列表失败后，可单独重试一个账户。重新读到该账户时会清除旧的列表错误，保留其他账户的检测结果。
- 重复点击只保留正在运行的任务。列表加载失败后可重试。判断依据见 [Mozilla IMAP 文件夹接口](https://searchfox.org/comm-central/source/mailnews/imap/public/nsIMsgImapMailFolder.idl) 和 [POP3 认证流程](https://searchfox.org/comm-central/source/mailnews/local/src/Pop3Client.sys.mjs)。

## 安装与双渠道自动更新

- **国内推荐（CNB 更新源）**：从 [CNB Releases](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases)（或 GitHub Release）下载 `account_doctor-*-cnb.xpi` → Thunderbird `工具 → 附加组件和主题` → 齿轮 → **从文件安装附加组件…**
- **GitHub 更新源**：从 [GitHub Releases](https://github.com/borisxxz/thunderbird_account_doctor/releases) 下载 `account_doctor-*-github.xpi` 同上安装。
- **临时调试**：下载 `.zip`（或本地执行 `npx web-ext build`）→ 齿轮 → **调试附加组件** → **Load Temporary Add-on…**（重启后失效，不参与自动更新）。

## 测试与发布

```bash
node --test test/*.test.mjs
python test/package-check.py
```

第一条命令运行离线模拟测试和升级清单检查。第二条命令使用 Python 3 和 npx 在临时目录按渠道分别打包，首次运行需下载 web-ext 8。脚本检查 ZIP 名称、XPI 内容、CRC、更新地址、插件 ID 和版本，退出后删除临时包。不会安装插件或操作真实邮箱。

测试独立配置中的离线超时、重复点击和历史同名前缀文件夹保护。

1. 为新版本选用未使用的标签。测试期间让 `updates-cnb.json` 继续指向上一次可下载的安装包。将新版本提交快进到主分支，核对安装包 ID、版本、权限、双渠道地址和实际启用情况后，只推送与当前 GitHub 主分支提交对应的单个 `v<版本号>` 标签。
2. GitHub 先检查两个渠道的 XPI 内容，在草稿中完成四个附件的上传后才公开发布。手动运行工作流只做构建和检查。已有的发布和标签不会被替换。
3. 只有官方仓库的标签推送会触发 `sync-cnb`。若缺少 `CNB_TOKEN`，GitHub 发布仍然有效，镜像任务会报错。可恢复凭据后只重跑失败的任务，或按下一步手动补齐。正常同步时，工作流只快进 CNB 主分支并补充本次标签。确认 CNB 的 XPI 可以下载、内容与构建结果一致后，再提交两站的更新清单。任一远端出现分叉时，应先复核差异，禁止强推。
4. 未配置自动同步或附件仍在生成时，先确认两站都指向已核验的发布提交，只向缺少该标签的远端补推此标签。将 GitHub 发布资产中的 `*-cnb.xpi` 下载至临时目录，执行 `python test/release-check.py promote <下载路径>`，核对唯一更改为 `updates-cnb.json` 后将这一提交普通快进到两站。若两站下载内容不同，先排查构建差异。最后从两份更新清单分别下载 XPI，在独立配置中验证。

## 兼容性

Thunderbird 121+。使用了 Experiment API（`api/SyncProbe/`），自用无限制；若上架 ATN 需提交源码审核。

## License

[MIT](./LICENSE)
