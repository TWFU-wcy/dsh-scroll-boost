# dsh-scroll-boost Agent 协作与发布规范

## 「完成升级动作」标准收尾流程

当用户确认测试无误并要求**「完成升级动作」**（或提出发布/上线收尾）时，按以下顺序完整执行全部动作，不可遗漏：

1. **升级正式版本号**
   - 将 `package.json` 的 `version` 与 `lib/client.js` 的 `VERSION` 常量同步更新为正式版本号 `X.Y.Z`（移除 `-test` 等预发布后缀）。
2. **同步文档与 Release 说明**
   - 根据本次代码与行为变更更新 `README.md`。
   - 新建 `.release/vX.Y.Z.md`，按项目既有格式简洁记录核心改动与验证结果。
3. **全量测试验证**
   - 运行 `npm test`，确认 6 项测试套件（`meta`、`regression`、`smoke`、`exclude`、`panel`、`compat-plugins`）全部通过且 `meta` 输出目标版本号 `dsh-scroll-boost@X.Y.Z`。
4. **Git 提交、打标签并推送**
   - 确认工作区中没有任何 `*.tgz` 被暂存（`*.tgz` 已在 `.gitignore` 中，禁止提交）。
   - 提交变更：`git commit -m "chore: release X.Y.Z"`。
   - 打轻量标签：`git tag vX.Y.Z`。
   - 推送分支与标签到远端：`git push origin main vX.Y.Z`。
5. **打包双份安装包**
   - 运行 `npm pack` 生成含版本号的包：`dsh-scroll-boost-X.Y.Z.tgz`。
   - 复制一份不含版本号的固定文件名包：`dsh-scroll-boost.tgz`（供插件市场固定下载链接使用）。
6. **发布 GitHub Release**
   - 使用 `gh release create vX.Y.Z` 基于 `.release/vX.Y.Z.md` 创建正式 Release，并**同时上传两个裸文件名包**（**禁止**在文件名后附加 `#label` 显示标签，否则 GitHub 页面会用标签文字替代真实 `.tgz` 文件名显示）：
     - `dsh-scroll-boost-X.Y.Z.tgz`
     - `dsh-scroll-boost.tgz`
   - 用 `gh release view vX.Y.Z --json url,assets` 核对 Release 页面与两个附件的名称、大小与 `label: ""` 均已就绪。
7. **发布到 npm**
   - 执行 `npm publish --access public --registry https://registry.npmjs.org`。
   - 用 `npm view dsh-scroll-boost version --registry https://registry.npmjs.org` 确认已生效为 `X.Y.Z`。
8. **本机 DSH 切回正式版并清理临时产物**
   - 运行 `dsh plugin --profile desktop add dsh-scroll-boost@X.Y.Z`，将本机桌面配置从本地测试包（`file:...tgz`）切回 npm 正式版。
   - 核实切换成功后，删除工作区内的临时 `*.tgz` 文件（含 `-test.tgz`、`X.Y.Z.tgz` 与 `dsh-scroll-boost.tgz`），并检查 `git status --short` 确认工作树干净。

## 仓库约束

- 严禁在任何测试未通过时提交、打标签或发布 npm / Release。
- `package.json` 的 `files` 字段保持最小化（`lib`、`cordis.patch.yml`、`locale`、`icon.svg`、`README.md`、`LICENSE`），不要把 `AGENTS.md`、`.release/` 或 `test/` 打进 npm 包。
- `*.tgz` 为临时构建产物，切勿在 `dsh plugin add` 切回 npm 正式版前提前删除测试包，以免破坏桌面配置里的 `file:` 依赖引用。
