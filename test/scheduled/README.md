# 双渠道定时更新验收

验证已发布的账户体检插件能否在 Thunderbird 的首次定时检查中从 0.0.10 升级到 0.0.11。每次只装一个渠道的旧版 XPI。新版由 Thunderbird 从该渠道的公网更新源下载，测试目录不提供新版文件。整个过程不创建邮件账户。

## 验收记录

2026-12-31 在 WSL 2 的 Ubuntu 22.04 x86-64 中使用 Linux 英文版 Thunderbird。153.9.0 ESR 构建号为 `20261207181813`，162.0 为 `20261203224436`。两版在两个渠道各完成两轮。下表取增加最终 HTTP 响应校验后的第二轮，时间为北京时间，脚本原始输出为 UTC。

| 客户端 | 渠道 | 定时器触发 | 清单请求 | XPI 请求 | 安装完成 | 重启确认 |
| --- | --- | --- | --- | --- | --- | --- |
| 153.9.0 ESR | GitHub | 22:46:36.562 | 22:46:36.805 | 22:46:39.208 | 22:46:43.110 | 22:46:47.278 |
| 153.9.0 ESR | CNB | 22:47:26.503 | 22:47:26.530 | 22:47:26.878 | 22:47:27.531 | 22:47:34.879 |
| 162.0 | GitHub | 22:48:20.815 | 22:48:20.869 | 22:48:23.758 | 22:48:26.232 | 22:48:31.622 |
| 162.0 | CNB | 22:49:48.773 | 22:49:48.895 | 22:49:49.153 | 22:49:50.246 | 22:49:55.340 |

四组的清单和 XPI 均最终返回 HTTP 200。安装和重启后均为 0.0.11，扩展处于启用状态，更新源与所装渠道一致。GitHub 包的 SHA-256 为 `375fdc51dd6d7f784029458beb82ec1b91d4aeef48593b5402e9e3ff9c917d42`，CNB 包为 `5e91c9d4c40c6d9699615137716a085f059f186897b3e5c8bcf88332a7087779`。

### 来源与验收依据

| 渠道 | 客户端请求的更新清单 | 清单指定的安装包 |
| --- | --- | --- |
| GitHub | [updates.json](https://github.com/borisxxz/thunderbird_account_doctor/releases/latest/download/updates.json) | [account_doctor-0.0.11-github.xpi](https://github.com/borisxxz/thunderbird_account_doctor/releases/download/v0.0.11/account_doctor-0.0.11-github.xpi) |
| CNB | [updates-cnb.json](https://cnb.cool/boris007/thunderbird_account_doctor/-/git/raw/main/updates-cnb.json) | [account_doctor-0.0.11-cnb.xpi](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases/download/v0.0.11/account_doctor-0.0.11-cnb.xpi) |

1. 以 [addons.json](../windows/addons.json) 的 `doctor.previous` 校验旧版 SHA-256。首次启动后永久安装，核对 ID、启用状态、更新源和磁盘文件。退出客户端，再对照安装文件。
2. 第二次启动确认旧版仍启用，配置中没有上次扩展检查时间。保留客户端默认的自动更新开关、86400 秒检查周期、30000 毫秒首次定时器间隔和系统时钟。只监听 `app.update.lastUpdateTime.addon-background-update-timer`、后台检查通知、清单及 XPI 的 HTTPS 请求和安装完成事件。
3. 按原始 URL 关联重定向，分别核对清单和 XPI 最终返回 HTTP 200。后台检查结束时 XPI 可能仍在下载，因此同时要求观察到目标版本的安装完成事件。可对照 Mozilla 的 [AddonManager 实现](https://searchfox.org/firefox-main/source/toolkit/mozapps/extensions/AddonManager.sys.mjs)。
4. 第三次启动再次检查版本、更新源、扩展运行状态、启用标志和上次检查时间。核对安装文件与 `doctor.current` 中该渠道的 SHA-256 一致。三次启动均须正常退出。

本项只验证新配置的首次定时更新。未修改上次检查时间、缩短检查周期、手动调用检查接口或回放清单。后续按天轮询、Windows 客户端定时检查和未发布开发版的升级路径均未覆盖。[Windows 文件安装和升级](../windows/README.md)另行记录。

## 复测

先在仓库根目录执行 `python -I -B test/public-updates.py`，确认两站当前清单、包和本地验收记录匹配。若已发布新版本，应先复核新旧版本及摘要。运行 `python -I -B test/scheduled/test_scheduled.py` 可离线检查事件顺序、下载结果、渠道限制和拒绝错误安装包等条件。

实际联机验收使用系统 Python 3.10、Bubblewrap 0.6.1 和支持非特权用户命名空间的 Linux。按 [Linux 客户端准备说明](../protocol/README.md)核对 Mozilla 归档摘要并解压 Thunderbird。这里只需客户端运行库，无需 Dovecot。若使用解压的库目录，可在命令末尾加 `--deps /path/to/unpacked-packages`。

分别下载 [GitHub 旧版](https://github.com/borisxxz/thunderbird_account_doctor/releases/download/v0.0.10/account_doctor-0.0.10-github.xpi) 和 [CNB 旧版](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases/download/v0.0.10/account_doctor-0.0.10-cnb.xpi)。将示例路径换为解压目录和旧版文件，逐个客户端执行。

```bash
/usr/bin/python3 -I -B test/scheduled/run.py /path/to/thunderbird github /path/to/account_doctor-0.0.10-github.xpi
/usr/bin/python3 -I -B test/scheduled/run.py /path/to/thunderbird cnb /path/to/account_doctor-0.0.10-cnb.xpi
```

看到 `PASS` 且退出码为 0 才算通过。若更新源变化、响应不完整、定时事件缺失、安装或重启校验失败，保留失败结论并在独立配置中重测。手动点击检查的结果不能计入本项。

## 隔离范围

- 脚本只在 Bubblewrap 临时网络命名空间内启动无界面的 Thunderbird。主机不挂入个人配置、桌面会话或系统账户库。Marionette 只在隔离环境中使用。关闭它默认应用的测试偏好，避免它禁用扩展自动更新。扩展签名设置保持默认。
- 宿主侧只允许所选渠道的 HTTPS CONNECT 请求到 443 端口。GitHub 允许 `github.com` 和 `release-assets.githubusercontent.com`，CNB 允许 `cnb.cool` 和 `asset.cnb.cool`。若环境中已设置 `https_proxy` 或 `HTTPS_PROXY`，只接受无需认证的 `http://127.0.0.1:端口`。TLS 由客户端与站点建立，脚本不解密流量，也不记录签名下载地址。
- 测试配置和安装目录存放在隔离环境的临时文件系统中，退出时清除。脚本不接受个人配置路径、密码或令牌，不改系统代理、证书或更新源，不执行发布。
