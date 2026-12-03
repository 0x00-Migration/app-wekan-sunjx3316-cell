# WeKan for Dopame

此项目将原版 WeKan v13.37 打包为 Dopame 窗口应用。界面、账号、看板、评论、筛选、附件以及 Meteor DDP 来自上游。WeKan 自带 Bun 和 FerretDB v1.117.0 SQLite 程序由构建机下载并校验 SHA-256，成品包含运行所需的两项原生服务。应用数据写入宿主提供的私有数据目录。

## 构建 Linux x64 安装包

使用 Linux x64、Node.js 22+、Bun 1.4.5、acdev 2.0.7、unzip 和 tar。在仓库根目录运行：

```sh
bun install --frozen-lockfile
node scripts/prepare.mjs
acdev check --platform linux --web-root web
acdev build --web-root web
acdev check .acde
tar -czf wekan-linux-x64.acde.tar.gz .acde
```

从 CI 下载压缩包后，解包并在已安装的 Dopame 宿主打开 `.acde`。压缩包保留 Linux 程序执行位。重新构建需要联网或把两份原版发布文件预先放入 `WEKAN_DOWNLOAD_CACHE`。校验值固定在 [构建脚本](scripts/prepare.mjs)。

```sh
tar -xzf wekan-linux-x64.acde.tar.gz
acdev runtime app "$(pwd)/.acde"
```

## 实现与验证

宿主用 `acde:backend.spawnWorker` 启动包内 Bun。适配层以带长度的二进制帧转发原版 HTTP 请求、文件上传和响应内容。Meteor 使用它自带的 SockJS HTTP 传输以支持多窗口实时更新。Linux 上服务间通过私有 Unix 套接字通信。Windows 开发环境使用临时回环端口。账号、SQLite 数据库、附件保留在同一安装的数据目录。界面在服务准备期间显示状态和重试入口。

已在 Windows x64 运行从官方发布解包的 Bun、WeKan 和 FerretDB，用隔离的数据目录成功访问原版 `/sockjs/info`。正式 Linux 宿主与比赛五项结果，以此仓库的后续具体验证记录为准。

## 上游

- [WeKan v13.37](https://github.com/wekan/wekan/releases/tag/v13.37)，提交 [b4d1da8](https://github.com/wekan/wekan/commit/b4d1da83d60a3aeae280f8a31df1feb59f775387)。原项目和本仓库适配代码使用 [MIT 许可](LICENSE)。上游构建内所含第三方项目保留各自的许可。
- [WeKan 的 FerretDB v1.117.0 SQLite 发布](https://github.com/wekan/FerretDB/releases/tag/v1.117.0)，随包附上 [Apache 2.0 许可](licenses/FerretDB-LICENSE) 和 [NOTICE](licenses/FerretDB-NOTICE)。
- [比赛认领](https://github.com/0x00-Migration/enroll/issues/139) · [迁移指南](https://0x00.community/zh-CN/events/star-hunter/guide/)
