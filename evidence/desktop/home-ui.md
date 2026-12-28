# 主页 UI 验证记录

日期：2026-12-28（第四轮：首页时钟、图标侧栏悬停展开、返回登录页、衔接动画）

## 界面结构

- **未登录**：左侧只显示登录区；右侧没有任何标题、导航或文字，直接显示 `backgroundPIC/Dijiang.png`。顶部只有 Assosar、返回和窗口控制。
- **登录后侧栏**：
  - 默认贴边 64px，只显示图标：顶部账号头像/在线点，下面依次是首页、作业、课表、成绩、设置，底部是返回登录页图标。
  - 鼠标悬停（或键盘 focus-visible）平滑展开到 300px：显示完整姓名、学校全名（可换行，不再截断）、导航文字和「返回登录页」；移开后收回。展开层覆盖内容，不挤压右侧布局。
  - DOM 顺序：登录表 → 账号 → 导航 → 返回登录页。
- **首页**：登录后默认进入。右侧只有 Dijiang 背景 + 右下角日期/时间（时钟每秒更新），没有页面标题、同步按钮或提示文字。
- **返回登录页**：侧栏底部入口；调用宿主清除校宝会话（cookies/storage/cache）后回到未登录界面。用户状态 JSON 和已保存的自动登录凭据保留，方便切换账号。
- **主题**：深灰底 + 玫瑰红 `#e75b7c`；直角、贴边、细边框。登录后功能页内容层为半透明深灰玻璃，背景仍透出；首页/未登录时显示完整背景。
- **背景接口**：`desktop/theme.json` 的 `background.image`（默认 `../backgroundPIC/Dijiang.png`）经 `ui:theme` IPC 下发给 `<img id="appBackground">`；资源索引 `ui.background` 登记了它；`backgroundPIC/**` 已进构建。
- **首页小组件接口**：`desktop/home-widgets.json`（资源索引 `ui.home`）配置 `widgets`；当前内置 `type: "clock"`，支持 `locale`、`showDate`、`showTime`、`enabled`。宿主经 `ui:home-widgets` 下发，主页渲染；新增组件类型只需在 `renderHomeWidgets` 增加分支。
- **动画**：登录区 `fadeIn`，登录后内容 `appIn` 滑入，侧栏宽度有过渡；登录切换/悬停展开是平滑过渡；同步进度条改为自定义宽度条（`transition: width .34s`），不再跳到新百分比；登录按钮仍保留旋转加载动画。

![未登录：左侧登录 + 右侧 Dijiang](evidence/desktop/home-ui-logged-out.png)

![深色顶部栏](evidence/desktop/home-topbar.png)

![首页：图标侧栏 + 右下角日期时间（示例数据）](evidence/desktop/home-ui-home.png)

![作业页：图标侧栏 + 进度条（示例数据）](evidence/desktop/home-ui-sync-progress.png)

> 登录后截图均为合成的示例数据，不是真实校宝数据。

## 已实际验证

- `npm run desktop:test`：**74 项，73 通过，1 跳过（Windows 会话不允许建符号链接），0 失败**（含离线索引/增量/滚动/全量/205 条无上限/插件市场）。
- `--desktop-smoke`：通过；断言顶部仅品牌/返回/窗口控制、5 个导航、登录表单、进度条、背景 `<img>`、初始内容区隐藏、返回登录页按钮、调试台加载。
- 开发版背景实际加载：`naturalWidth = 1457`；`ui:theme` 返回 `../backgroundPIC/Dijiang.png`。
- 未登录 DOM：`loginPane` 可见；`accountRail`、`sideNav`、`logoutButton`、`contentMain` 全部隐藏；右侧无文字；`#homeWidgets` 已渲染时钟文本（示例环境显示 `2026年12月28日星期一 21:31:39`）。
- 登录后（合成数据）：
  - 默认 `currentTab = home`，内容区 `home-view` 背景透明，标题栏隐藏；`accountRail`、`sideNav`、`logoutButton` 可见。
  - 侧栏默认宽度 64px，`.rail-account`、`.nav-label`、`.logout-label` 的 computed display 都是 `none`（仅图标）。
  - 鼠标移入侧栏后，`.rail-account` / `.nav-label` / `.logout-label` 均显示，学校完整名称可在展开态读取；移出后恢复图标态。
  - 首页时钟位于右下方（示例视口下 bottom≈798 / height 816，right≈1255 / width 1282）。
  - 进度条：48% 时宽度 563.3 / 轨道 1173.6；样式来自 `style.width=48%`，computed transition 为 `width 0.34s`（CSP 放行 CSSOM 宽度设置）。
  - 动画：内容 `appIn`、登录区 `fadeIn`、进度条 `transitionProperty=width` 均已生效。
- **返回登录页流程**：在合成登录态点击 `logoutButton` 后，`loginPane` 显示，`contentMain`/`sideNav`/`logoutButton`/`accountRail` 隐藏，标题回到首页，侧栏从 64px 图标态恢复为登录面板。
- 真实数据：2026-12-28 20:23 旧构建同步到 271 条作业、200 个详情、190 个附件（truncated=true），新构建 271 条完整核对仍待重新登录后确认。

## 待验证

- 真实登录后的「首页」默认态、悬停展开、返回登录页（清除真实会话）需要用真实账号走一次。
- 新构建 271 条完整同步仍未重跑；重新登录后应自动全量核对，确认 `processedAssignments=271`、`truncated=false`、无「超过单次处理上限」。
- 0.8.4 图形界面仍未迁移；当前右侧是桌面端自有数据视图。

## 留档

- 未登录布局：`evidence/desktop/home-ui-logged-out.png`
- 顶部栏：`evidence/desktop/home-topbar.png`
- 首页（示例）：`evidence/desktop/home-ui-home.png`
- 作业页/进度（示例）：`evidence/desktop/home-ui-sync-progress.png`
- 主页布局说明：`docs/desktop.md` 的「主页 UI」「背景接口」「首页小组件接口」
- 相关代码：`desktop/home.html` / `home.css` / `home.js`、`desktop/home-widgets.json`、`desktop/theme.json`、`desktop/shell.html` / `shell.css` / `shell.js`、`desktop/main.cjs`
