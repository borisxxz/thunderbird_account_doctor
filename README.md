# Account Doctor

**[English](./README.en.md)** | 中文

![Thunderbird](https://img.shields.io/badge/Thunderbird-121%2B-%230F8FFF?logo=thunderbird&logoColor=white)
![Version](https://img.shields.io/badge/version-0.0.9-indigo)
![License](https://img.shields.io/badge/license-MIT-green)

> Thunderbird 账户体检插件：一键检测全部或单个邮箱账户的真实服务器同步连通性与延迟。

## 功能

- **一键全量体检**：点击工具栏按钮 → **检测全部账户**，依次对每个邮箱账户执行收件箱同步探测，返回连通状态与耗时（ms）。
- **单账户检测**：点击账户右侧 **检测** 按钮，单独复测指定账户。
- **结果保留**：检测结果保留在后台会话内存中，不会自动重复触发，并显示上次检测时间。
- **双语界面**：自动跟随 Thunderbird 界面语言（中文 / English），适配亮暗主题。

## 工作原理

通过 Experiment API（`api/SyncProbe/`）触发收件箱文件夹同步探测（等同于点击“获取消息”），不创建或写入测试邮件（仅对早期版本遗留的 `.doctor-probe-*` 探测文件夹做兼容清理）。

## 安装与双渠道自动更新

- **国内推荐（CNB 更新源）**：从 [CNB Releases](https://cnb.cool/boris007/thunderbird_account_doctor/-/releases)（或 GitHub Release）下载 `account_doctor-*-cnb.xpi` → Thunderbird `工具 → 附加组件和主题` → 齿轮 → **从文件安装附加组件…**
- **GitHub 更新源**：从 [GitHub Releases](https://github.com/borisxxz/thunderbird_account_doctor/releases) 下载 `account_doctor-*-github.xpi` 同上安装。
- **临时调试**：下载 `.zip`（或本地执行 `npx web-ext build`）→ 齿轮 → **调试附加组件** → **Load Temporary Add-on…**（重启后失效，不参与自动更新）。

## 测试与发布

```bash
# 运行零依赖单元测试
node --test test/*.test.mjs

# 同步修改 manifest.json 与 updates-cnb.json 的版本号 → 提交 →
git tag v0.0.9
git push github main v0.0.9   # GitHub 自动出双渠道 Release、更新 updates-cnb.json 并镜像同步 CNB
git push cnb main v0.0.9      # 未配置 CNB_TOKEN 时直推 CNB 触发构建
```

## 兼容性

Thunderbird 121+。使用了 Experiment API（`api/SyncProbe/`），自用无限制；若上架 ATN 需提交源码审核。

## License

[MIT](./LICENSE)
