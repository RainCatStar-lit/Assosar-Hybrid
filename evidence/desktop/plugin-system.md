# 插件系统与插件市场验证记录

日期：2026-12-28 / 应用改名 AssosarHybrid 0.2.0

## 结构

- 内核：登录认证、窗口壳、主题/背景接口、同步引擎、插件宿主、协议弹窗。
- 内置 **页面插件**：`home`、`assignments`、`schedule`、`grades`、`market`、`settings`（`desktop/plugins/<id>/plugin.json` + `renderer.js`）。
- 内置 **小组件插件**：`clock`（首页右下角日期/时间）。
- 渲染层插件注册：`window.AssosarPlugins.registerPage` / `registerWidget`；宿主 `home.js` 只负责 `ctx` 和页面 chrome，页面内容由各插件脚本生成。
- 首页背景：`desktop/theme.json`（`ui.background`）；首页小组件清单：`desktop/home-widgets.json`（`ui.home`）。
- 插件市场：`desktop/plugin-manager.cjs` + `desktop/plugin-sources.json`（资源索引 `plugin.market`）；`plugin.host` capability 已启用，`plugins.dynamic` 状态 `available`。

## 插件包与安装

- 清单 schema `assosar.plugin/1`；`page` 提供 title/icon/order/sync/bare/entry，`widget` 提供 widgetType/entry。
- 内置插件目录：`desktop/plugins/`；外部安装目录：`数据目录/plugins/<id>/`；状态：`数据目录/plugins-state.json`。
- 源：`git`（仓库根 plugin.json，浅克隆、支持 #ref、拒绝穿越/符号链接）、`npm`（registry.npmjs.org）、`mirror`（registry.npmmirror.com，npm 兼容）。npm 包使用纯 JS 解包并校验 integrity/shasum；不执行 npm 脚本。
- 全程只把插件当渲染层静态 JS，主进程不 require/执行插件代码；外部插件不得占用内置 id。

## 已验证

- `node --test desktop/plugin-manager.test.cjs`：**16 项，15 通过，1 跳过**（跳过项仅为当前 Windows 会话不允许创建符号链接，相关路径约束已有词法测试）。
- `npm run desktop:test`：**74 项，73 通过，1 跳过，0 失败**。
- `--desktop-smoke`：通过；等待并确认 6 个页面插件、clock 小组件、6 个导航、登录表单、插件根节点、背景加载。
- 开发版加载：`pages = [home, assignments, schedule, grades, market, settings]`、`widgets = [clock]`；导航 6 项。
- 首页：插件化后首页仍渲染日期/时间；作业/课表/成绩/设置页面由插件渲染，合成数据检查正常。
- 插件市场页面：显示三个源（git / npm / mirror）、搜索和 Git 安装、已安装插件列表（内置标「内置」）。
- **Git 安装集成测试**：用本地 Git 仓库 `build-new/sample-plugin`（`hello-market` 页面插件）：
  - `installPlugin({sourceId:'git', spec:'D:/SSAP/Assosar/build-new/sample-plugin'})` → 成功；
  - `reloadPlugins()` 后导航变为 7 项，`hello-market` 出现在「设置」前；
  - 打开页面显示「示例外部插件已加载」；
  - 停用 → 导航恢复 6 项；卸载 → 导航保持 6 项。
  - 插件入口 URL 来自数据目录（`plugins/hello-market/renderer.js`），已验证外部插件可从数据目录加载。
- 安装版 `AssosarHybrid 0.2.0`：`AssosarHybrid-Setup-0.2.0.exe` 安装成功；启动后 6 个页面插件和 clock 从 `resources/app.asar/desktop/plugins/` 加载；背景 `naturalWidth=1457`；旧 settings 回退使 `dataRoot` 保持 `D:\SSAP\Assosar\data`。
- 新仓库：`RainCatStar-lit/Assosar-Hybrid`（GitHub 会去掉名字里的 `[桌面端]`，所以仓库名是 `Assosar-Hybrid`，描述保留 `[桌面端]`）。

## 待验证

- 真实账号登录后的插件页面 + 271 条完整同步仍待重新登录确认。
- npm / 镜像源的真实公网搜索和安装依赖发布到 registry 的 `assosar-plugin` 包；协议与安装逻辑已由本地假 registry 测试覆盖。
- 外部插件目前只支持渲染层静态 JS（无 main 进程入口）；如需主进程能力，后续通过受控 IPC 能力声明扩展。

## 留档

- 源码：`desktop/plugin-manager.cjs`、`desktop/plugins/**`、`desktop/home.js`、`desktop/home.html`
- 测试：`desktop/plugin-manager.test.cjs`
- 说明：`docs/desktop.md` 的「插件系统与市场（AssosarHybrid）」
- 新仓库：https://github.com/RainCatStar-lit/Assosar-Hybrid
