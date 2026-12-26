# Account Doctor

**[English](./README.en.md)** | 中文

![Thunderbird](https://img.shields.io/badge/Thunderbird-121%2B-%230F8FFF?logo=thunderbird&logoColor=white)
![Version](https://img.shields.io/badge/version-0.0.9-indigo)
![License](https://img.shields.io/badge/license-MIT-green)

> Thunderbird 账户体检插件：一键检测全部或单个邮箱账户的 IMAP 收件箱同步、POP3 登录和响应耗时。

## 功能

- **一键全量体检**：点击工具栏按钮 → **检测全部账户**，按协议依次检测每个支持的账户，返回连通状态与耗时（ms）。
- **单账户检测**：点击账户右侧 **检测** 按钮，单独复测指定账户。
- **结果保留**：检测结果保留在后台会话内存中，不会自动重复触发，并显示上次检测时间。
- **双语界面**：自动跟随 Thunderbird 界面语言（中文 / English），适配亮暗主题。

## 工作原理

以下说明适用于当前源码。已发布的 0.0.9 不包含这轮改动。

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

发布前选择尚未使用的新版本，同步确认 manifest.json、updates-cnb.json、标签和下载文件名一致。确认两站发布附件可下载后，用独立测试配置核对安装及升级。 测试配置中还应验证离线超时、连续点击和旧名称文件夹保持原样。

## 兼容性

Thunderbird 121+。使用了 Experiment API（`api/SyncProbe/`），自用无限制；若上架 ATN 需提交源码审核。

## License

[MIT](./LICENSE)
