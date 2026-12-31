# 双渠道定时更新验收

验证已发布的账户体检插件能否在 Thunderbird 的首次定时检查中从 0.0.10 升级到 0.0.11。每次只装一个渠道的旧版 XPI。新版由 Thunderbird 从该渠道的公网更新源下载，测试目录不提供新版文件。整个过程不创建邮件账户。

## 验收记录

使用英文版 Thunderbird 153.9.0 ESR（构建号 `20261207181813`）和 162.0（`20261203224436`）。各表使用北京时间，脚本原始输出为 UTC。

### Linux

2027-01-01 在 WSL 2 的 Ubuntu 22.04 x86-64 中复测。以下四组使用与 Windows 相同的定时检查和安装核验代码。

| 客户端 | 渠道 | 定时器触发 | 清单请求 | XPI 请求 | 安装完成 | 重启确认 |
| --- | --- | --- | --- | --- | --- | --- |
| 153.9.0 ESR | GitHub | 00:57:47.277 | 00:57:47.299 | 00:57:49.310 | 00:57:50.688 | 00:57:53.705 |
| 153.9.0 ESR | CNB | 00:58:29.297 | 00:58:29.330 | 00:58:29.687 | 00:58:30.095 | 00:58:32.785 |
| 162.0 | GitHub | 00:59:09.186 | 00:59:09.206 | 00:59:10.755 | 00:59:11.940 | 00:59:14.713 |
| 162.0 | CNB | 00:59:50.757 | 00:59:50.778 | 00:59:51.010 | 00:59:51.437 | 00:59:53.981 |

<details>
<summary>2026-12-31 的 Linux 验收记录</summary>

当日两版在两个渠道各完成两轮。下表取增加最终 HTTP 响应校验后的第二轮。

| 客户端 | 渠道 | 定时器触发 | 清单请求 | XPI 请求 | 安装完成 | 重启确认 |
| --- | --- | --- | --- | --- | --- | --- |
| 153.9.0 ESR | GitHub | 22:46:36.562 | 22:46:36.805 | 22:46:39.208 | 22:46:43.110 | 22:46:47.278 |
| 153.9.0 ESR | CNB | 22:47:26.503 | 22:47:26.530 | 22:47:26.878 | 22:47:27.531 | 22:47:34.879 |
| 162.0 | GitHub | 22:48:20.815 | 22:48:20.869 | 22:48:23.758 | 22:48:26.232 | 22:48:31.622 |
| 162.0 | CNB | 22:49:48.773 | 22:49:48.895 | 22:49:49.153 | 22:49:50.246 | 22:49:55.340 |

</details>

### Windows

2027-01-01 在 WSL 2 的 Ubuntu 22.04 中使用 QEMU 6.2 和 KVM。来宾为 [Windows Server 2022](https://www.microsoft.com/en-us/evalcenter/download-windows-server-2022) Standard Evaluation x64（桌面体验，系统版本 `10.0.20348.587`）。两个渠道从同一份已关机的基础盘分别启动，使用各自的临时写入层。光盘只提供旧版 XPI。下表记录完整通过的四组验收。

| 客户端 | 渠道 | 定时器触发 | 清单请求 | XPI 请求 | 安装完成 | 重启确认 |
| --- | --- | --- | --- | --- | --- | --- |
| 153.9.0 ESR | GitHub | 01:00:36.305 | 01:00:36.378 | 01:00:40.157 | 01:00:41.404 | 01:00:50.118 |
| 153.9.0 ESR | CNB | 00:55:07.626 | 00:55:07.723 | 00:55:08.641 | 00:55:09.243 | 00:55:21.167 |
| 162.0 | GitHub | 01:01:36.470 | 01:01:36.567 | 01:01:38.560 | 01:01:40.587 | 01:01:49.625 |
| 162.0 | CNB | 00:56:13.053 | 00:56:13.159 | 00:56:13.475 | 00:56:14.038 | 00:56:23.929 |

CNB 的 ESR 组在冷启动时有一份空配置提前触发了定时器。脚本正常退出客户端并清除该配置，表中只计入用全新配置从头完成的记录。两次虚拟机关机后，基础盘与光盘的 SHA-256 均未变化。

### 两个平台的结果

八组的清单和 XPI 均最终返回 HTTP 200。安装和重启后均为 0.0.11，扩展处于启用状态，更新源与所装渠道一致。GitHub 包的 SHA-256 为 `375fdc51dd6d7f784029458beb82ec1b91d4aeef48593b5402e9e3ff9c917d42`，CNB 包为 `5e91c9d4c40c6d9699615137716a085f059f186897b3e5c8bcf88332a7087779`。

### 来源与验收依据

| 渠道 | 客户端请求的更新清单 | 清单指定的安装包 |
| --- | --- | --- |
| GitHub | [updates.json](https://github.com/borisxxz/thunderbird_account_doctor/releases/latest/download/updates.json) | [account_doctor-0.0.11-github.xpi](https://github.com/borisxxz/thunderbird_account_doctor/releases/download/v0.0.11/account_doctor-0.0.11-github.xpi) |
| CNB | [updates-cnb.json](https://cnb.cool/boris007/thunderbird_account_doctor/-/git/raw/main/updates-cnb.json) | [account_doctor-0.0.11-cnb.xpi](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases/download/v0.0.11/account_doctor-0.0.11-cnb.xpi) |

1. 以 [addons.json](../windows/addons.json) 的 `doctor.previous` 校验旧版 SHA-256。首次启动后永久安装，核对 ID、启用状态、更新源和磁盘文件。退出客户端，再对照安装文件。
2. 第二次启动确认旧版仍启用，配置中没有上次扩展检查时间。保留客户端默认的自动更新开关、86400 秒检查周期、30000 毫秒首次定时器间隔和系统时钟。只监听 `app.update.lastUpdateTime.addon-background-update-timer`、后台检查通知、清单及 XPI 的 HTTPS 请求和安装完成事件。
3. 按原始 URL 关联重定向，分别核对清单和 XPI 最终返回 HTTP 200。后台检查结束时 XPI 可能仍在下载，因此同时要求观察到目标版本的安装完成事件。可对照 Mozilla 的 [AddonManager 实现](https://searchfox.org/firefox-main/source/toolkit/mozapps/extensions/AddonManager.sys.mjs)。
4. 第三次启动再次检查版本、更新源、扩展运行状态、启用标志和上次检查时间。核对安装文件与 `doctor.current` 中该渠道的 SHA-256 一致。三次启动均须正常退出。

本项只验证新配置的首次定时更新。未修改上次检查时间、缩短检查周期、手动调用检查接口或回放清单。Windows 的结果限于上述服务器版本，尚未在 Windows 10 或 11 上复测。后续按天轮询和未发布开发版的升级路径均未覆盖。[Windows 文件安装和升级](../windows/README.md)另行记录。

## 复测

先在仓库根目录执行 `python -I -B test/public-updates.py`，确认两站当前清单、包和本地验收记录匹配。若已发布新版本，应先复核新旧版本及摘要。运行 `python -I -B test/scheduled/test_scheduled.py` 可离线检查事件顺序、下载结果、渠道限制和拒绝错误安装包等条件。

联机复测使用 Linux 上的系统 Python 3.10、Bubblewrap 0.6.1 和独立网络命名空间。分别下载 [GitHub 旧版](https://github.com/borisxxz/thunderbird_account_doctor/releases/download/v0.0.10/account_doctor-0.0.10-github.xpi) 和 [CNB 旧版](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases/download/v0.0.10/account_doctor-0.0.10-cnb.xpi)，用 `doctor.previous` 校验后再使用。看到各版本对应的 `PASS` 且进程退出码为 0 才算通过。若更新源变化、响应不完整、定时事件缺失、安装或重启校验失败，应保留失败记录，用全新配置复测。

### Linux 客户端

按 [Linux 客户端准备说明](../protocol/README.md)核对 Mozilla 归档摘要并解压 Thunderbird。这里只需客户端运行库，无需 Dovecot。若使用解压的库目录，可在命令末尾加 `--deps /path/to/unpacked-packages`。逐个版本执行以下命令。

```bash
/usr/bin/python3 -I -B test/scheduled/run.py /path/to/thunderbird github /path/to/account_doctor-0.0.10-github.xpi
/usr/bin/python3 -I -B test/scheduled/run.py /path/to/thunderbird cnb /path/to/account_doctor-0.0.10-cnb.xpi
```

### Windows 客户端

准备仅供本次验收的 Windows x64 虚拟机。使用已获授权的系统介质、全新本地用户和空白的独立 qcow2 磁盘。安装系统后正常关机。基础镜像须能以 BIOS 和 IDE 磁盘启动，系统时区设为 UTC。不接入个人磁盘、共享文件夹、邮箱或登录凭据。不要在宿主系统运行来宾命令或 `test/windows/run.ps1`。

令 `QA` 指向仓库外仅自己可读写的临时目录，将关机后的基础盘放在 `$QA/system.qcow2`。使用 WSL 2 时，建议把基础盘和光盘放在 Linux 文件系统。跨盘读取大量小文件可能拖慢启动。若复制镜像，先核对副本的 SHA-256。

1. 从 [Mozilla 归档](https://archive.mozilla.org/pub/thunderbird/releases/) 取两个版本的 win64 英文安装包。按 [Windows 安装基准](../windows/README.md)核对官方 SHA512SUMS、安装包与客户端的 Authenticode 签名以及 [clients.json](../windows/clients.json) 的两份摘要和构建号。将两份 `core` 的内容分别解压到 `$QA/153.9.0esr/` 和 `$QA/162.0/`，不运行安装器。
2. 核验 [Python 3.14.11 Windows x64 嵌入包](https://www.python.org/downloads/release/python-31411/) 的 SHA-256 为 `52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964`，解压到 `$QA/py/`。将两份旧包分别放到 `$QA/github.xpi`、`$QA/cnb.xpi`。光盘只收录下列内容，避免把本地工作目录或新版 XPI 带入来宾。

从仓库根目录制作用于复测的只读光盘。

```bash
genisoimage -quiet -V DOCTORQA -iso-level 3 -J -joliet-long -R -o "$QA/suite.iso" -graft-points \
  "py/=$QA/py/" "clients/153.9.0esr/=$QA/153.9.0esr/" "clients/162.0/=$QA/162.0/" \
  "previous/github.xpi=$QA/github.xpi" "previous/cnb.xpi=$QA/cnb.xpi" \
  test/windows/addons.json=test/windows/addons.json \
  test/windows/clients.json=test/windows/clients.json \
  test/windows/acceptance.py=test/windows/acceptance.py \
  test/scheduled/driver.py=test/scheduled/driver.py \
  test/scheduled/client.js=test/scheduled/client.js \
  test/scheduled/windows_guest.py=test/scheduled/windows_guest.py
```

在已能使用 KVM 的 Linux 主机上，逐条启动虚拟机。需要 QEMU x86-64 和 SeaBIOS，若使用解压的 Ubuntu 软件包，可加 `--deps /path/to/unpacked-packages`。每条命令都从同一份已关机的基础镜像创建临时写入层，只放行所选渠道。不要同时操作这个镜像。

```bash
/usr/bin/python3 -I -B test/scheduled/windows_vm.py "$QA/system.qcow2" "$QA/suite.iso" github
/usr/bin/python3 -I -B test/scheduled/windows_vm.py "$QA/system.qcow2" "$QA/suite.iso" cnb
```

使用支持 Unix 套接字的 VNC 客户端连接启动器给出的临时目录下的 `console`。**只在虚拟机内的 cmd.exe** 执行下列命令。光盘盘符如有不同，请替换 `D:`。

```bat
mode COM1: BAUD=115200 PARITY=N DATA=8 STOP=1
D:\py\python.exe -I -B -u D:\test\scheduled\windows_guest.py >COM1 2>&1
echo %ERRORLEVEL%
```

来宾从虚拟机型号读取渠道，先验证光盘、网络过滤和客户端。它将每个版本的验收记录输出至临时目录中的 `guest.log`。从光盘冷启动较慢时，首次定时检查可能在旧版安装核验结束前发生。若此时已写入检查时间，脚本会记录原因，丢弃这份配置并用全新配置重试一次。重试仍错过首次检查、正式观察或重启核验失败都会报错。

检查来宾命令退出码并正常关机。启动器要求一次完整运行中两个版本按顺序各通过一次，日志中没有验收错误。它会将记录输出到终端并清除临时写入层和日志。单次运行限时 20 分钟。两个渠道完成后清理自备的临时系统镜像、测试光盘和安装材料。

## 隔离范围

- Linux 版 Thunderbird 或整个 Windows 虚拟机在 Bubblewrap 的临时网络命名空间内运行。Windows 来宾通过 `10.0.2.2:38443` 连接该命名空间的回环代理，控制台仅使用私有 Unix 套接字。宿主不挂入个人配置、桌面会话或系统账户库。
- 客户端以无界面模式启动。Marionette 只在隔离环境中使用。关闭它默认应用的测试偏好，避免它禁用扩展自动更新。扩展签名设置保持默认。
- 宿主侧只允许所选渠道的 HTTPS CONNECT 请求到 443 端口。GitHub 允许 `github.com` 和 `release-assets.githubusercontent.com`，CNB 允许 `cnb.cool` 和 `asset.cnb.cool`。若环境中已设置 `https_proxy` 或 `HTTPS_PROXY`，只接受无需认证的 `http://127.0.0.1:端口`。TLS 由客户端与站点建立，脚本不解密流量，也不记录签名下载地址。
- Linux 测试配置存放在临时文件系统中，Windows 测试配置只写入虚拟机临时层，每组独立清理。脚本不接受个人配置路径、密码或令牌，不改系统代理、证书或更新源，不执行发布。
