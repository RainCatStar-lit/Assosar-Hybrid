# [桌面端] AssosarHybrid

AssosarHybrid 是一个可插件化的校宝学生工作台 Windows 桌面端。当前版本 0.2.0。

仓库名：`Assosar-Hybrid`（GitHub 仓库名不允许方括号，`[桌面端]` 保留在标题与描述中）。

## 功能

- 登录：内嵌官方校宝登录页 + 人机验证；可选保存加密凭据，下次点击「自动登录」使用。
- 首页：Dijiang 背景 + 右下角日期/时间（时钟是插件）。
- 页面插件：作业、课表、成绩、插件市场、设置。
- 同步：账号、学期、课表、成绩、全部作业附件（无 200 条截断）；离线索引 `offline-index.json`；列表关键帧 + 变更项立即重取 + 滚动复核 + 12 小时全量核对；主页进度条。
- 插件市场：可从 Git、npm、npm 兼容镜像安装页面、小组件和主题。页面、小组件执行可信 JavaScript；主题只读取声明式 JSON。
- 外观：默认「经典」深灰玫瑰红，另有 [Flour · Paper](https://github.com/RainCatStar-lit/Assosar-Hybrid-Themes) 暖白主题。可在「设置 → 外观 → 界面主题」或插件市场热切换，不重启、不重载当前页面。壁纸独立于主题包。

## 快速开始

```powershell
npm ci
node node_modules/electron/install.js
npm run desktop:test
npm run desktop:start
npm run desktop:pack
```

打包安装包输出在 `build/desktop/AssosarHybrid-Setup-<version>.exe`。

## 目录

```text
desktop/
  main.cjs                 宿主：窗口、会话、登录、插件 IPC、同步 IPC
  home.js / home.html ...  主页壳：登录、侧栏、插件宿主、同步/弹窗
  theme.json               背景接口（默认 ../backgroundPIC/Dijiang.png）
  home-widgets.json        首页小组件清单（clock）
  plugin-manager.cjs       插件清单校验、Git/npm/镜像源搜索与安装、启用/卸载
  plugin-sources.json      插件市场源
  theme-contract.cjs       主题令牌及布局预设校验
  plugins/                 内置页面、clock 小组件、Flour · Paper 主题
  school-sync.cjs          全量/增量同步与离线索引
  registry/                环境注册表、资源索引、校宝 API 清单
  *.test.cjs               Node 测试
backgroundPIC/Dijiang.png  默认背景图
docs/desktop.md            详细说明
evidence/desktop/          验证记录与截图（示例数据已标注）
```

## 插件格式

插件目录需有 `plugin.json`（schema `assosar.plugin/1`）。页面和小组件需要相对 JS 入口，例如：

```json
{
  "schema": "assosar.plugin/1",
  "id": "my-plugin",
  "name": "示例插件",
  "version": "1.0.0",
  "kind": "page",
  "title": "示例",
  "icon": "puzzle",
  "order": 70,
  "entry": "renderer.js"
}
```

- `kind: "page"`：页面插件，用 `window.AssosarPlugins.registerPage(id, ctx => {...})` 注册；`ctx.container` 是页面容器，`ctx.getSnapshot()` 读取本地状态，`ctx.make/clear` 创建 DOM，`ctx.setContentMessage`、`ctx.runSync` 等为宿主能力。
- `kind: "widget"`：首页小组件插件，用 `window.AssosarPlugins.registerWidget(type, (container, config) => cleanup)` 注册；`desktop/home-widgets.json` 决定启用哪些 type。
- 外部插件由插件市场安装到 `<数据目录>/plugins/<id>/`；内置插件在 `desktop/plugins/`，内置 id 不允许外部覆盖。
- `kind: "theme"`：和 `plugin.json` 同层提供 `theme.json`（`assosar.theme/1`），不能有 `entry`。可设置配色、圆角、间距、侧栏宽度、时钟角落、登录面板位置、内容宽度、磨砂与动效；不能注入代码、CSS、网络资源或改变业务流程。
- 页面/小组件虽没有 Node 权限，仍共享工作台 DOM 和已暴露的接口，只安装信任的来源。详见[插件作者接口与 LLM 模板](docs/plugin-sdk.md)。

## 插件市场源

`desktop/plugin-sources.json`：

- `git`：输入含 `plugin.json` 的 Git 仓库地址（支持 `#ref`）。
- `npm`：npm registry 搜索/安装，包需带 `plugin.json`，建议 keyword `assosar-plugin`。
- `mirror`：npm 兼容镜像源，默认 npmmirror。

搜索/安装/启停/卸载由 `desktop/plugin-manager.cjs` 完成；主进程不 require 插件代码。

## 数据安全

- 用户状态 JSON / 离线索引 / 插件安装在数据目录（默认 `%APPDATA%` 或旧 settings 指定的 `dataDir`）；不提交。
- 自动登录密码使用 Electron `safeStorage` 加密（Windows DPAPI），业务 JSON 不含密码/Cookie。
- 本项目不会绕过校宝人机验证。

## 文档

- [docs/desktop.md](docs/desktop.md)：架构、插件系统、背景/首页小组件接口、同步、调试台、环境注册表。
- [evidence/desktop/](evidence/desktop/)：UI、用户状态 JSON、插件系统验证记录与截图。

## 备注

- 本仓库是桌面端独立仓库；旧的 `Assosar-Sendelta_Extention` 仓库中仍有扩展与历史原型。
- 安装版从旧 `Assosar-Desktop` 升级时会回退读取旧 `desktop-settings.json` 的 `dataDir`/`resourceDir`，保留用户状态和自动登录凭据（新应用首次仍需重新完成一次校宝登录/验证）。
