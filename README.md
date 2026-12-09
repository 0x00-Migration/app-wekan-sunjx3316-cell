# WeKan for Dopame

在本机注册账号、建立看板、拖动卡片，并在第二个窗口实时看到变化。此包嵌入原版 WeKan v13.37 的 Meteor 前后端与 Bun 运行时，使用上游推荐的 FerretDB v1.117.0 SQLite 存储。界面保留 WeKan 自带的中文、英文及其他语言。

设备缺少汉字字形时，界面会从已安装的运行包读取备用字体。汉字标题和卡片内容可离线显示。

![历史 Linux 成品预检在 Dopame 原生窗口显示原版登录页](docs/evidence/linux-host-login.png)

## 安装与使用（Q8）

准备一台有至少 2 GB 空余磁盘的 Linux x64 Dopame OS 设备。赛事安装流程可直接使用已构建的 `.acde` 完整目录。手动安装时可用文件管理器完成以下步骤。

1. 在 [GitHub 构建记录](https://github.com/0x00-Migration/app-wekan-sunjx3316-cell/actions/workflows/check.yml) 打开待测提交对应的构建，下载 `package-<提交 SHA>` 构件。用图形归档工具解开外层 ZIP，再解开 `wekan-linux-x64.acde.tar.gz`，保留归档内的文件权限。
2. 在文件管理器中显示隐藏文件。打开家目录里的 `.local/share/acde/packages/`，把刚解出的完整 `.acde` 文件夹复制到这里并命名为 `wekan`。确认 `packages/wekan/package.json` 直接位于该文件夹内。进入下一次 Dopame 桌面会话，从应用列表启动 **WeKan**。[Dopame 安装文档](https://docs.dopame.ai/zh/guide/install/)
3. Linux 包直接从安装目录加载随包提供的 WeKan 和数据库。登录页出现后，点 **注册**，填写用户名、密码和虚构邮箱（例如 `tester@example.invalid`），即可开始使用。账号注册和核心操作可以离线完成。

在后端数据目录位于内存文件系统的 Linux 1.2.3 会话中，WeKan 使用 Dopame 的应用私有文件保存用户数据。从看板的 **新窗口** 按钮打开的窗口通过应用私有文件与主窗口通信，读写同一套看板服务。可以单独关闭看板窗口。退出主窗口时，WeKan 会先关闭附属看板窗口，随后将账号、看板和附件写入检查点。保存失败时可以再次关闭窗口以重试。强制结束进程后可从上一次完成的保存恢复。

应用清单设置 `heapMb: 1024`。12 月 5 日镜像的应用沙箱实测上限为 4 GiB，按上面的安装步骤即可使用。数据文件和附件路径由本机应用管理。

## 按同一份数据复测（Q10）

第一轮用新数据完成以下步骤。

1. 用虚构邮箱注册本机账号，退出登录，再用原用户名和密码登录。
2. 点 **添加看板**，新建一个可辨认的看板、两列和一张对照卡。点击看板工具栏中的 **新窗口** 按钮，打开同一看板的第二个窗口。在第一窗新建一张测试卡，再将它拖到另一列。第二窗应自动显示新卡及移动后的结果。
3. 点测试卡标题，设置标签和到期日，添加检查清单和评论，再上传一张 PNG 图片。确认卡片能显示图片。如果附件使用紧凑样式，点文件名左边的预览图标查看图片。
4. 在看板顶部打开 **筛选**，把该标签依次切换为包含、排除和清除。确认对照卡和测试卡依次按规则显示，清除后均可见。
5. 打开侧栏的 **看板设置**，更改看板颜色。退出 WeKan 的所有窗口，再从 Dopame 打开，使用同一账号进入原看板，确认列、卡片、移动结果、卡片详情、图片和看板颜色仍在。

第二轮保留第一轮的数据。复测注册时，可用一个未使用过的用户名注册，随后退出并登录原账号。进入第一轮看板确认原数据，再用第二块看板重复建板、建列、双窗建卡和跨列拖动、卡片详情、图片和筛选。再次退出所有窗口并打开，核对两块看板的数据和颜色。需要核对整机重启时，重启后再打开 WeKan，检查相同的两块看板及登录状态。在每一步记录卡死、崩溃、白屏或错误。[12 月 5 日镜像同一虚拟机复测](https://github.com/0x00-Migration/app-glance-sunjx3316-cell/actions/runs/48299037188) · [12 月 9 日镜像复测](https://github.com/0x00-Migration/app-glance-sunjx3316-cell/actions/runs/48298614528)

需要备份时，先正常关闭 WeKan 的所有窗口。在使用内存后端的 1.2.3 会话中，复制 WeKan 应用私有文件根中的 `wekan-checkpoint-v1.bin`，恢复时在关窗状态下将完整文件放回原处。使用持久后端目录的宿主可一起复制 `sqlite/`、`state/` 和 `attachments/`。如果数据来自旧版私有备份，首次启动会把它导入空目录下的 `checkpoint-data/`，此时请备份该目录内的这三项。SQLite 保存账号和看板记录，`state/` 保存 FerretDB 的运行状态，`attachments/` 保存附件。恢复时，将三项放回原位置再启动。

如果两个独立后端分别修改了同一份备份，第一个成功保存的版本保留在 `wekan-checkpoint-v1.bin`。另一个窗口会显示其独立副本 `wekan-conflict-….bin` 的实际文件名。记下文件名并关闭窗口。要查看该副本，先在所有窗口关闭时备份现有主文件，再将独立副本复制为 `wekan-checkpoint-v1.bin`，重新打开并登录。两份文件各自包含一套完整的数据库与附件。

## 开发预检（Q7）

赛事 FAQ Q15 统一使用 acdev 1.2.3 稳定版。当前 CI 在 GitHub Ubuntu 24.04 上使用校验过的官方 1.2.3 CLI 和原生运行时，覆盖成品原生启动、原生双窗和浏览器两轮预检。`acdev check` 和 `acdev build` 也在同一版工具上执行。[赛事规则与 FAQ](https://0x00.community/zh-CN/events/star-hunter/)

| 历史预检环境 | 已验证的行为 |
| --- | --- |
| Linux x64、acdev 2.0.7、正式安装包 | CI 解开成品存档，真正启动 Dopame 原生宿主，并对截图识别出原版登录表单。 |
| 同一 Linux 成品的后端和原生服务、Chromium 双窗口 | 从原版界面注册，建板、建列、建卡，第二窗借助 SockJS 在无刷新的情况下显示新卡与跨列拖动。刷新后保留位置。创建标签、选到期日、填写检查清单和评论、上传图片，标签筛选能隐藏对照卡。63,154 字节的 PNG 在页面解码成功，下载与输入的 SHA-256 完全一致。 |
| Windows x64、acdev 2.0.7 | 官方 Windows 宿主用独立测试包操作原版注册表单、新建中文看板；关闭宿主、使用同一份数据启动后，原版看板列表显示已创建的看板。 |
| Windows x64、Dopame 双窗口 | 用独立测试包在桌面打开两个原生窄窗口。两窗打开同一块看板，第一窗创建列表，第二窗自动收到。两窗分别展开列表后，第一窗新建的中文卡片实时出现在第二窗，两边均加载了列表标题所需的离线汉字字体。[截图](docs/evidence/windows-native-pair.png) · [带窗口编号的宿主日志](docs/evidence/windows-native-pair.txt) |

[历史两轮预检](https://github.com/0x00-Migration/app-wekan-sunjx3316-cell/actions/runs/47039524776) · [第一轮数据](docs/evidence/round-1796274325810r1.json) · [第二轮数据](docs/evidence/round-1796274441126r2.json) · [Linux 浏览器看板](docs/evidence/linux-browser-board.png) · [Windows 原生注册](docs/evidence/windows-native-registration.png) · [Windows 原生重开](docs/evidence/windows-native-reopened-board.png)

历史报告的两轮各用独立的新数据目录。另有一次 Linux 成品冷备回归把三个用户数据目录复制到空目录，重启后读取原看板，并核对附件 SHA-256。[历史冷备回归](https://github.com/0x00-Migration/app-wekan-sunjx3316-cell/actions/runs/47062580198)

当前脚本在第二轮用独立浏览器会话复测注册，随后使用第一轮的账号及看板继续。CI 的 `verification-<提交 SHA>` 构件保存两轮 JSON、截图、浏览器预检日志和原生宿主日志。浏览器步骤失败时记录具体阶段，并在页面仍可用时保存窗口截图和文字。冷备与主动中止测试专用数据库后的恢复检查另行运行。

## 正式验收失败处理（Q9）

正式验收由评委在干净的 Dopame OS 上进行。提交 `7e79bb64` 的安装包已在 12 月 5 日镜像的两台独立干净虚拟机上验证启动、核心功能、关后重开和整机重启。两次重启后均读回原账号会话、看板颜色、卡片位置、卡片详情和图片。[第一台虚拟机](https://github.com/0x00-Migration/app-glance-sunjx3316-cell/actions/runs/48260311225/job/148152226026) · [第二台虚拟机](https://github.com/0x00-Migration/app-glance-sunjx3316-cell/actions/runs/48258407829/job/148145781057)

12 月 5 日镜像的一次额外复测在第二窗打开后出现过附件进度停住，系统日志同时记录 SockJS 连接断开。遇到这个情况，先关掉卡片详情并重新打开，核对附件列表。确认没有同名文件后再重试上传。[该次复测日志](https://github.com/0x00-Migration/app-glance-sunjx3316-cell/actions/runs/48260311225/job/148152226362)

## 键盘与总管操作

添加看板、建列、添加卡片和附件等控件支持键盘聚焦，按 Enter 或空格执行操作。在较窄的窗口中，用 Tab 聚焦列表，按 Enter 或空格展开，再 Tab 到卡片并按 Enter 打开。在卡片详情里展开 **将卡片移到其他列表**，选择目标列即可跨列移动。图片下载链接包含文件名，有多个附件时可以分别定位。

当前看板提供四项窗口动作。它们操作登录用户可见的原版控件。列表、卡片和标签采用完整名称，名称存在歧义时返回错误。

先用普通账号登录并打开测试看板，建 `待办` 和 `进行中` 两列、新建名为 `验收` 的标签，并在 `待办` 中创建一张未打标签的 `对照卡`。按表格顺序执行，第二个窗口打开同一看板。

| 动作 | 对应核心任务 | 测试参数 | 预期结果 |
| --- | --- | --- | --- |
| `create_card` | 建卡、双窗同步 | `{"list":"待办","title":"验收卡"}` | `待办` 出现 `验收卡`，第二窗自动同步。 |
| `move_card` | 跨列移卡、双窗同步 | `{"from_list":"待办","to_list":"进行中","title":"验收卡"}` | `待办` 移除该卡，两个窗口的 `进行中` 都出现该卡。 |
| `set_card_label` | 编辑卡片标签 | `{"list":"进行中","title":"验收卡","label":"验收","enabled":true}` | `验收卡` 出现标签，第二窗同步。完成筛选测试后，传 `false` 可移除标签。 |
| `filter_by_label` | 按标签筛选 | `{"label":"验收","enabled":true}` | 只显示 `验收卡`；传 `false` 后恢复显示 `对照卡`。 |

先前的 Linux 正式安装包已在 Dopame 原生窗口注册建卡、移卡和筛选动作，并用键盘建板、关窗后重新打开。当前浏览器回归增加了卡片标签的添加、移除与重复调用，并在第二个窗口核对每次结果。[正式构建与验收日志](https://github.com/0x00-Migration/app-wekan-sunjx3316-cell/actions/runs/47042857633) · [动作验收脚本](scripts/board-tools.mjs) · [原生表单测试](scripts/verify-native-forms.mjs)

在评测镜像的活动桌面会话中执行 `acdev action wekan create_card '{"list":"待办","title":"验收卡"}'`，其余动作使用表中的名称和参数。12 月 5 日镜像已记录四个动作的成功回执，另外用语义树找到并点选了名为 **新窗口** 的真实控件，确认 Dopame 打开了第二个看板窗口。[动作与语义树记录](https://github.com/0x00-Migration/app-glance-sunjx3316-cell/actions/runs/48260311225/job/148152226026)

## 从源码构建

准备 Linux x64、Node.js 22.15 或更高版本、Python 3、Bun 1.4.5、acdev 1.2.3 和 tar。使用独立的旧版 acdev 宿主时，宿主需要 Bun 1.4+ 或 Node.js 22.3+。CI 从官方渠道下载固定版本 1.2.3，并在解包前核对该版本发布的 SHA-256。构建时另按固定 SHA-256 校验两个上游发布文件。可用 `WEKAN_DOWNLOAD_CACHE` 指定已有下载的目录，离线重建运行包。Python 只在构建机上用于重新封装已校验 ZIP。

```sh
bun install --frozen-lockfile
node scripts/prepare.mjs
acdev check --platform linux
acdev build
acdev check .acde
tar -czf wekan-linux-x64.acde.tar.gz .acde
```

Linux 构建时解开已核验的上游 ZIP，使用 acdev 1.2.3 的 `backend.files` 将整个 Meteor 目录、嵌套的 `node_modules` 和第三方许可放入 `.acde/backend/workers/release/meteor/bundle/`。CI 将成品与准备好的发布目录逐文件比较。原版 WeKan 从这个目录直接运行，使用包内 Bun 的 `--no-install`。Windows 继续使用较短的缓存路径加载原生模块。acdev 1.2.3 的应用后端用受宿主管理的子进程启动 WeKan，用 2.0.7 构建和运行时可通过 `acde:backend.spawnWorker` 启动。两套宿主使用相同的请求帧传输 HTTP 和二进制数据。Linux 原生服务间使用仅本用户可访问的 Unix 套接字。实时协作使用上游自带的 SockJS HTTP 传输。

有 Chrome 的机器可以对已构建的包运行如下回归。脚本从一个空数据目录开始，经本机回环连接运行两轮浏览器预检。两轮在同一块看板上建列、双窗建卡、跨列拖动并检查卡片详情。每轮完整关闭并重启预览服务后，读取原账号、卡片和看板颜色。两轮通过后再验证冷备恢复、离线字体和键盘操作。报告写入 `test-results/`。

```sh
CHROME_BIN=/usr/bin/google-chrome node scripts/rounds.mjs .acde
```

在已有图形会话的电脑上，下面的命令会在临时目录复制安装包，用测试账号完成注册、重开看板和原生双窗建卡，随后把截图与日志写到指定目录。请将 `ACDE_BINARY` 指向本机的原生启动器，Windows 上为 `acdev.exe`。

```sh
ACDE_BINARY="$HOME/.acdev/current/libexec/acdev" node scripts/verify-native-forms.mjs .acde test-results/native --pair
```

## AI 工具

本项目迁移使用 OpenAI Codex，协助编写 Dopame OS 适配和自动化回归测试。

## 来源与许可

- [WeKan v13.37](https://github.com/wekan/wekan/releases/tag/v13.37) · [原版提交 b4d1da8](https://github.com/wekan/wekan/commit/b4d1da83d60a3aeae280f8a31df1feb59f775387) · [MIT 许可](LICENSE)。上游作者为 Lauri Ojansivu 及 WeKan 贡献者。此仓库的适配代码采用 MIT 许可。
- [FerretDB v1.117.0，WeKan SQLite 构建](https://github.com/wekan/FerretDB/releases/tag/v1.117.0) · [Apache 2.0 许可](licenses/FerretDB-LICENSE) · [NOTICE](licenses/FerretDB-NOTICE)。
- [Bun v1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) · [Bun、JavaScriptCore 及关联组件的原版许可说明](licenses/Bun-LICENSE.md)。各 npm 依赖保留其发布文件中的独立许可。
- 汉字备用字体使用 WeKan 运行包自带的 [GNU Unifont 17.0.05](https://unifoundry.com/unifont/)。原字体和同目录的 `LICENSE.txt` 随包保留。
- 可用 `git submodule update --init --depth 1` 检出与包对应的两套上游源码。Dopame 开发类型声明附带[独立许可](.acde-sdk/LICENSE)。
- [正式认领 #139](https://github.com/0x00-Migration/enroll/issues/139) · [赛事迁移指南](https://0x00.community/zh-CN/events/star-hunter/guide/)
