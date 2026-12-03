# WeKan for Dopame

在本机注册账号、建立看板、拖动卡片，并在第二个窗口实时看到变化。此包嵌入原版 WeKan v13.37 的 Meteor 前后端与 Bun 运行时，使用上游推荐的 FerretDB v1.117.0 SQLite 存储。界面保留 WeKan 自带的中文、英文及其他语言。

设备缺少汉字字形时，界面会从已安装的运行包读取备用字体。汉字标题和卡片内容可离线显示。

![正式 Linux 安装包在 Dopame 内显示原版登录页](docs/evidence/linux-host-login.png)

## 安装与使用

1. 在 [构建记录](https://github.com/0x00-Migration/app-wekan-sunjx3316-cell/actions/workflows/check.yml) 打开目标提交，下载以 `package-` 开头的构件。先解开 GitHub 附加的一层 ZIP，再在预留至少 2 GB 空闲空间的 Linux x64 电脑上解开里面的 `wekan-linux-x64.acde.tar.gz`。
2. 使用 Dopame 或 acdev 1.2.3 打开新构建的 `.acde` 目录。acdev 1.2.3 的宿主需要 Bun 1.4+ 或 Node.js 22.3+。历史 2.0.7 构件沿用同版宿主。首次打开时，包内 Bun 校验并解开 WeKan，后续使用本机缓存。
3. 点 **注册**，填写用户名、邮箱字段和密码。此次测试使用虚构的 `example.invalid` 地址完成本地注册和密码登录。运行时无需 SMTP、MongoDB 安装、容器或互联网。

```sh
tar -xzf wekan-linux-x64.acde.tar.gz
"$HOME/.acdev/current/libexec/acdev" app "$(pwd)/.acde"
```

重新打开同一应用即可继续使用原看板。启动失败时，点恢复页面上的 **重试** 即可重启本机服务。

## 按赛题清单复测

1. 用虚构邮箱注册本机账号，退出后用同一用户名和密码登录。
2. 点 **添加看板**，新建两列和一张卡片。把卡片拖到另一列，关闭应用的所有窗口，再次打开后确认卡片仍在目标列。
3. 打开同一看板的第二个窗口。在第一窗新建一张卡片，再将它跨列移动。第二窗应自动出现新卡和移动后的结果。
4. 点卡片标题，依次设置标签和到期日、添加检查清单和评论，再上传一张 PNG 图片。确认卡片能显示图片。
5. 在看板顶部打开 **筛选**，勾选第 4 步的标签，检查无该标签的卡片是否隐藏。同一标签依次切换为包含、排除和清除。清除后确认两类卡片都显示。

也可以从顶部打开侧栏，进入 **看板设置** 并更改看板颜色。关闭应用的所有窗口，再次打开并登录后，同一个看板应仍使用修改后的颜色。

需要备份时，先退出 WeKan 的所有窗口，等本机服务关闭，再把应用私有数据目录里的 `sqlite/`、`state/` 和 `attachments/` 一起复制到备份位置。SQLite 保存账号和看板记录，`state/` 保存 FerretDB 的运行状态，`attachments/` 是 WeKan 的文件存储目录。恢复到新数据目录时，将这三个目录放回同一层级再启动。程序缓存会在启动时重建，Linux 使用 `runtime-cache/`，Windows 使用 `r/`。

## 验收依据

| 环境 | 已验证的行为 |
| --- | --- |
| Linux x64、acdev 2.0.7、正式安装包 | CI 解开成品存档，真正启动 Dopame 原生宿主，并对截图识别出原版登录表单。 |
| 同一 Linux 成品的后端和原生服务、Chromium 双窗口 | 从原版界面注册，建板、建列、建卡，第二窗借助 SockJS 在无刷新的情况下显示新卡与跨列拖动。刷新后保留位置。创建标签、选到期日、填写检查清单和评论、上传图片，标签筛选能隐藏对照卡。63,154 字节的 PNG 在页面解码成功，下载与输入的 SHA-256 完全一致。 |
| Windows x64、acdev 2.0.7 | 官方 Windows 宿主用独立测试包操作原版注册表单、新建中文看板；关闭宿主、使用同一份数据启动后，原版看板列表显示已创建的看板。 |
| Windows x64、Dopame 双窗口 | 用独立测试包在桌面打开两个原生窄窗口。两窗打开同一块看板，第一窗创建列表，第二窗自动收到。两窗分别展开列表后，第一窗新建的中文卡片实时出现在第二窗，两边均加载了列表标题所需的离线汉字字体。[截图](docs/evidence/windows-native-pair.png) · [带窗口编号的宿主日志](docs/evidence/windows-native-pair.txt) |

[两轮绿色构建及验收](https://github.com/0x00-Migration/app-wekan-sunjx3316-cell/actions/runs/47039524776) · [第一轮数据](docs/evidence/round-1796274325810r1.json) · [第二轮数据](docs/evidence/round-1796274441126r2.json) · [Linux 浏览器看板](docs/evidence/linux-browser-board.png) · [Windows 原生注册](docs/evidence/windows-native-registration.png) · [Windows 原生重开](docs/evidence/windows-native-reopened-board.png)

两轮各从新数据目录开始。两个窗口刚刚同时发表评论后，测试关闭服务、立即复开，以原账号密码重登，读回卡片位置、评论、日期、清单及图片原字节。第二轮另外中止本轮专用的 FerretDB 进程，同时点两次恢复后，仍能从同一份数据读回全部内容。

新增的冷备回归已在 Linux 正式安装包上跑通。第二轮只把三个数据目录复制到空临时目录。WeKan 重新解包后，用原账号密码登录，读回看板与图片，并再次核对附件的 SHA-256。[冷备回归](https://github.com/0x00-Migration/app-wekan-sunjx3316-cell/actions/runs/47062580198)

## 键盘与总管操作

添加看板、建列、添加卡片和附件等控件支持键盘聚焦，按 Enter 或空格执行操作。在较窄的窗口中，用 Tab 聚焦列表，按 Enter 或空格展开，再 Tab 到卡片并按 Enter 打开。在卡片详情里展开 **将卡片移到其他列表**，选择目标列即可跨列移动。图片下载链接包含文件名，有多个附件时可以分别定位。

当前看板提供四项窗口动作。它们操作登录用户可见的原版控件。列表、卡片和标签采用完整名称，名称存在歧义时返回错误。

| 动作 | 参数 | 可复测结果 |
| --- | --- | --- |
| `create_card` | `list`, `title` | 新卡显示在指定列表，第二窗同步出现。 |
| `move_card` | `from_list`, `to_list`, `title` | 原列移除该卡，目标列出现该卡。 |
| `filter_by_label` | `label`, `enabled` | 启用后仅显示匹配卡片，清除后恢复对照卡。 |
| `set_card_label` | `list`, `title`, `label`, `enabled` | 通过卡片详情添加或移除现有标签，第二窗同步显示结果。重复设置同一状态时保留该状态。 |

先前的 Linux 正式安装包已在 Dopame 原生窗口注册建卡、移卡和筛选动作，并用键盘建板、关窗后重新打开。当前浏览器回归增加了卡片标签的添加、移除与重复调用，并在第二个窗口核对每次结果。[正式构建与验收日志](https://github.com/0x00-Migration/app-wekan-sunjx3316-cell/actions/runs/47042857633) · [动作验收脚本](scripts/board-tools.mjs) · [原生表单测试](scripts/verify-native-forms.mjs)

acdev 1.2.3 和 2.0.7 的原生启动器均报告 `action` 不受支持。1.2.3 的开发 CLI 要求由具备系统总管的桌面会话审批外部动作。完整调用链仍待在该会话中验收。

## 从源码构建

准备 Linux x64、Node.js 22.15 或更高版本、Python 3、Bun 1.4.5、acdev 1.2.3 和 tar。CI 从官方渠道下载固定版本 1.2.3，并在解包前核对该版本发布的 SHA-256。构建时另按固定 SHA-256 校验两个上游发布文件。可用 `WEKAN_DOWNLOAD_CACHE` 指定已有下载的目录，离线重建运行包。Python 只在构建机上用于重新封装已校验 ZIP。

```sh
bun install --frozen-lockfile
node scripts/prepare.mjs
acdev check --platform linux
acdev build
acdev check .acde
tar -czf wekan-linux-x64.acde.tar.gz .acde
```

原版 Meteor 带有大量 npm 依赖。构建脚本把整个已核验的发布树封装成 tar，保留第三方许可与原始模块。启动使用包内 Bun 的 `--no-install`。acdev 1.2.3 的应用后端用受宿主管理的子进程启动 WeKan，用 2.0.7 构建和运行时可通过 `acde:backend.spawnWorker` 启动。两套宿主使用相同的请求帧传输 HTTP 和二进制数据。Linux 原生服务间使用仅本用户可访问的 Unix 套接字。实时协作使用上游自带的 SockJS HTTP 传输。

有 Chrome 的机器可以对已构建的包运行如下回归。脚本通过本机回环连接安装包，在两份全新的数据目录中测试双窗、跨列、键盘操作及重启后看板颜色，并在第二轮验证冷备恢复。报告写入 `test-results/`。

```sh
CHROME_BIN=/usr/bin/google-chrome node scripts/rounds.mjs .acde
```

在已有图形会话的电脑上，下面的命令会在临时目录复制安装包，用测试账号完成注册、重开看板和原生双窗建卡，随后把截图与日志写到指定目录。请将 `ACDE_BINARY` 指向本机的原生启动器，Windows 上为 `acdev.exe`。

```sh
ACDE_BINARY="$HOME/.acdev/current/libexec/acdev" node scripts/verify-native-forms.mjs .acde test-results/native --pair
```

## 来源与许可

- [WeKan v13.37](https://github.com/wekan/wekan/releases/tag/v13.37) · [原版提交 b4d1da8](https://github.com/wekan/wekan/commit/b4d1da83d60a3aeae280f8a31df1feb59f775387) · [MIT 许可](LICENSE)。上游作者为 Lauri Ojansivu 及 WeKan 贡献者。此仓库的适配代码采用 MIT 许可。
- [FerretDB v1.117.0，WeKan SQLite 构建](https://github.com/wekan/FerretDB/releases/tag/v1.117.0) · [Apache 2.0 许可](licenses/FerretDB-LICENSE) · [NOTICE](licenses/FerretDB-NOTICE)。
- [Bun v1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) · [Bun、JavaScriptCore 及关联组件的原版许可说明](licenses/Bun-LICENSE.md)。各 npm 依赖保留其发布文件中的独立许可。
- 汉字备用字体使用 WeKan 运行包自带的 [GNU Unifont 17.0.05](https://unifoundry.com/unifont/)。原字体和同目录的 `LICENSE.txt` 随包保留。
- 可用 `git submodule update --init --depth 1` 检出与包对应的两套上游源码。Dopame 开发类型声明附带[独立许可](.acde-sdk/LICENSE)。
- [正式认领 #139](https://github.com/0x00-Migration/enroll/issues/139) · [赛事迁移指南](https://0x00.community/zh-CN/events/star-hunter/guide/)
