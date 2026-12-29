# AssosarHybrid 桌面插件作者指南

| 类型 | 包根目录需要什么 | 安装后在哪里用 |
| --- | --- | --- |
| `theme` | `plugin.json`、`theme.json` | 设置 → 外观 → 界面主题，或在插件市场启用；首次安装不自动应用 |
| `page` | `plugin.json`、`entry` 指定的 `.js` | 已登录工作台的侧栏 |
| `widget` | `plugin.json`、`entry` 指定的 `.js` | 已登录工作台的首页；宿主还需配置一个实例，安装不会自动添加 |

只想修改配色、圆角、布局或过渡时，请选 `theme`。以下接口面向 AssosarHybrid 桌面端，不适用于浏览器扩展。

## 通用清单：`plugin.json`

包根目录的清单必须是 UTF-8 严格 JSON、普通文件，不超过 256 KiB。直接扫描的插件目录必须以 `id` 命名：内置目录是 [`desktop/plugins/`](../desktop/plugins/)，外部安装目录是 `<dataRoot>/plugins/<id>/`。开发版 `dataRoot` 默认是源码根下的 `data/`，可用 `ASSOSAR_DATA_ROOT` 覆盖。请为插件选唯一 ID，不要使用内置 ID（包括 `flour-paper`）；**Flour · Paper** 在包含它的版本中直接选择，不要重新安装同名包。

| 字段 | 约束和行为 |
| --- | --- |
| `schema` | 固定为 `assosar.plugin/1` |
| `id` | 必填，匹配 `^[a-z][a-z0-9-]{0,39}$` |
| `kind` | 必填，`theme`、`page` 或 `widget` |
| `name`、`version` | 必填；名称去掉首尾空白后 1–100 字符；版本去掉首尾空白后匹配 `^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$`。发布 npm 包另需符合 npm 的版本规则，建议两者都用相同 SemVer |
| `description` | 可选，市场说明，最多 4000 字符 |
| `entry` | `page`、`widget` 必填；包内 `.js` 相对路径，最多 240 字符。用 `/`，不要写 `./`、`..`、绝对路径或 URL。`theme` 禁止此字段（包括 `null`） |
| `title`、`subtitle` | `page` 必填非空 `title`（侧栏与页面标题，最多 200 字符），`subtitle` 可选（页头副标题，最多 300 字符） |
| `icon`、`order` | 页面可选；图标键最长 100 字符，可用 `home`、`assignments`、`calendar`、`chart`、`store`、`gear`、`puzzle`，未知键回退到 `puzzle`；侧栏按有限数字 `order` 升序排列（默认 `100`，同值按 `id`） |
| `sync`、`bare` | 页面可选布尔值，默认 `false`。`sync: true` 显示宿主同步入口；`bare: true` 隐藏宿主页头（也就不展示该处的同步入口）并使用无页头容器。两者都不是权限开关 |
| `widgetType` | `widget` 必填，匹配 `^[a-z][a-z0-9-]{0,29}$`；选唯一的类型名，与注册名和实例 `type` 一致，勿占用内置 `clock` |

### 信任边界

- **主题只是数据。** 市场安装仅保留两个经校验并重新序列化的 JSON，不加载主题包中的 CSS、JavaScript、HTML、图片、字体或网络资源。壁纸仍是宿主配置的，不由主题包指定。
- **页面和小组件是受信任的工作台脚本。** 有 Electron 沙箱、上下文隔离、CSP，禁用 Node 集成；但插件与工作台共享页面、注册表和 `window.assosarUI`，没有按插件授权或进程隔离。脚本加载并不等于页面挂载；不能假设未打开插件入口或未登录就不会执行脚本。只从可信来源安装，审查代码；不要访问登录表单、真实凭据或与功能无关的个人数据，不要自动同步、联网或绕过宿主限制。停用/卸载能阻止后续加载，不会撤销已执行的脚本副作用；测试后可重启工作台清空渲染上下文。
- 安装器不运行插件的主进程、preload 或 npm 生命周期脚本，也不安装 npm 运行依赖。页面/小组件入口是传统浏览器 `<script>`；使用 IIFE 立即注册，不使用 Node 的 `require`、ES 模块导入或外部 CDN。如需构建，请在发布前把浏览器代码打成单入口。渲染不可信文本用 `textContent` 或 `make()`，不用 `innerHTML`。

## 1. Theme：声明式主题

`theme.json` 同样是包根目录下不超过 256 KiB 的普通 UTF-8 JSON 文件。仅允许根键 `schema`、`tokens`、`layout`；`schema` 必须为 `assosar.theme/1`。两个对象及其中的字段均可省略（宿主使用默认样式），未知键或不符合约束的值会被拒绝。建议同时提供有足够对比度的 `text` / `muted`、面板底色、`accent` / `accentText` 和 `focus`，不要只在深浅主题间改一个颜色。

| `tokens` | 值 / 用途 |
| --- | --- |
| `colorScheme` | `light` / `dark`，页面的颜色方案 |
| `background`、`surface`、`surfaceRaised` | `#RRGGBB`，基底、面板、高一层面板 |
| `text`、`muted`、`border` | `#RRGGBB`，正文、辅助文字、边框 |
| `accent`、`accentHover`、`accentText`、`focus`、`danger` | `#RRGGBB`，强调色、强调悬停色、强调底上的文字、焦点、危险提示 |
| `titlebar`、`sidebar`、`overlayTint` | `#RRGGBB`，标题栏、侧栏、壁纸遮罩色调（非 CSS/图片输入） |
| `radiusControl` / `radiusPanel` / `radiusPill` | 数字 `0–24` / `0–36` / `0–999`，单位 px；依次用于宿主控件（输入框、按钮、侧栏项）、面板（卡片、弹层等）、胶囊元素（徽标、分类标签、进度条等） |
| `spacing` | 数字 `4–32`，单位 px |
| `railWidth` / `railExpandedWidth` | 数字 `52–110` / `200–340`，收起 / 展开侧栏宽度，单位 px；宿主仍会限制实际展开宽度 |
| `backgroundOpacity` | 数字 `0–1`，壁纸层不透明度（不是百分数） |
| `motionMs` | 数字 `0–350`，单位 ms，控制导航入场及部分宿主动画/过渡；导航切页入场按侧栏顺序从上方或下方偏移 16 px，`0` 或系统减少动态效果时不播放此入场 |

颜色仅接受六位十六进制；数字均为包含端点的有限 JSON 数字，不带单位、不加引号。

| `layout` | 允许值 |
| --- | --- |
| `clock` | `bottom-right`、`bottom-left`、`top-right`、`top-left`；只控制内置时钟的位置，不移动其他小组件 |
| `contentWidth` | `full`（铺开）、`reading`（常规非 `bare` 页面内容最大宽度 1056 px） |
| `loginPlacement` | `center`、`left`、`right`（宿主预设的登录区域对齐方式，不接管登录） |
| `panelStyle` | `solid`、`frosted`；磨砂强度固定，由宿主样式实现，并尊重减少透明效果偏好 |

同一个数据目录一次只应用一个主题，不需重启；选「经典（默认）」清除主题覆盖，卸载活动主题也会退回经典。更新已有且处于启用状态的外部主题可保留其选择；首次安装则需手动启用。可参考随应用提供的 [Flour · Paper](../desktop/plugins/flour-paper/)；对应的 [Git 分发仓库](https://github.com/RainCatStar-lit/Assosar-Hybrid-Themes) 使用相同的 `flour-paper` 包 ID，改写发布时请更换 ID、名称和版本。

### 完整模板：`linen-blue/`

`linen-blue/plugin.json`

```json
{
  "schema": "assosar.plugin/1",
  "id": "linen-blue",
  "kind": "theme",
  "name": "亚麻蓝",
  "version": "1.0.0",
  "description": "浅色、蓝色焦点、阅读宽度。"
}
```

`linen-blue/theme.json`

```json
{
  "schema": "assosar.theme/1",
  "tokens": {
    "colorScheme": "light",
    "background": "#ecf1f6",
    "surface": "#fbfdff",
    "surfaceRaised": "#f2f6fb",
    "text": "#1b2b3b",
    "muted": "#4a5d70",
    "border": "#b8c7d6",
    "accent": "#174f90",
    "accentHover": "#123d70",
    "accentText": "#ffffff",
    "titlebar": "#e1e9f2",
    "sidebar": "#e1e9f2",
    "focus": "#0c5baa",
    "danger": "#a01735",
    "overlayTint": "#263e58",
    "radiusControl": 8,
    "radiusPanel": 16,
    "radiusPill": 20,
    "spacing": 20,
    "railWidth": 64,
    "railExpandedWidth": 280,
    "backgroundOpacity": 0.8,
    "motionMs": 180
  },
  "layout": {
    "clock": "bottom-left",
    "contentWidth": "reading",
    "loginPlacement": "center",
    "panelStyle": "solid"
  }
}
```

## 2. Page：工作台页面

用 `window.AssosarPlugins.registerPage(id, render)` 注册，`id` 与清单一致。`render(ctx)` 进入页面或刷新时调用，工作区在 `ctx.container`；宿主会清空旧的子元素，不会调用页面返回的清理函数。可返回 Promise，宿主捕获失败，但不负责取消异步任务；先同步挂载本次渲染专用的子节点，异步完成后仅在该子节点仍挂载（`isConnected`）时更新它。不要检查共享的 `ctx.container` 来判断是否已经切页。不要给 `window`/`document` 注册持久监听，也不要开启无释放机制的定时器。入口可能在刷新插件列表时再次执行。

| 当前 `ctx` | 用途 |
| --- | --- |
| `container`、`make(tag, className?, text?)`、`clear(element)` | 页面挂载点、创建带可选类名/文本的元素、移除子元素 |
| `asText`、`firstText`、`displayDateTime`、`timeOnly`、`dateOnly`、`formatDateHeading`、`formatTime`、`personName`、`peopleText` | 宿主字符串、时间和姓名显示辅助函数 |
| `getSnapshot()`、`getSavedInfo()`、`getPlugins()`、`getSources()` | 当前工作台快照、已保存登录信息的状态摘要、插件描述列表和源列表；只读使用，可为空。学业模块在 `snapshot.state?.modules`，取值要容忍未同步或没有对应数据 |
| `setContentMessage(text, kind?)`、`rerender()` | 工作区提示（`info`、`ok`、`warn`、`error`）及主动重绘 |
| `isSyncing()`、`runSync({ auto, full }?)` | 查询、触发宿主同步；`auto`、`full` 默认为 `false`。作者测试不要调用真实同步 |
| `openData()`、`openDebug()`、`openSchool()`、`forgetSavedCredentials()` | 宿主动作；只有用户明确要求时才调用。最后一项会清除已保存的自动登录凭据 |
| `renderHomeWidgets(container)`、`reloadPlugins()` | 内置首页/市场所用：挂载首页小组件（会清理前一组），重新加载插件并重绘 |
| `getActiveTheme()`、`setActiveTheme(id)`、`refreshActiveTheme()` | 查询/选择/刷新当前主题；`setActiveTheme(null)` 恢复经典主题 |

### 完整模板：`sample-notes/`

`sample-notes/plugin.json`

```json
{
  "schema": "assosar.plugin/1",
  "id": "sample-notes",
  "kind": "page",
  "name": "示例便笺",
  "version": "1.0.0",
  "title": "示例便笺",
  "subtitle": "只用示例数据，不读账号或学业信息",
  "entry": "renderer.js",
  "icon": "puzzle",
  "order": 50,
  "sync": false
}
```

`sample-notes/renderer.js`

```js
'use strict';
(() => {
  window.AssosarPlugins.registerPage('sample-notes', ({ container, make }) => {
    const note = make('section', '', '');
    const status = make('p', '', '示例数据：尚未标记。');
    status.setAttribute('role', 'status');
    const mark = make('button', 'ghost-button', '标记为已读');
    mark.type = 'button';
    mark.addEventListener('click', () => {
      status.textContent = '示例数据：已标记为已读。';
      mark.disabled = true;
    });
    note.append(status, mark);
    container.append(note);
  });
})();
```

## 3. Widget：首页小组件

用 `window.AssosarPlugins.registerWidget(widgetType, render)` 注册。`render(container, config, { make, clear })` 会收到一个 `div.home-widget.home-widget-<type>` 及这个实例的原始配置。若开启计时器或绑定外部监听，同步返回 `() => { … }` 清理函数；宿主会在页面重绘/离开或再次挂载小组件时调用它。默认首页的小组件区是右下角的只读展示区，不适合作交互按钮。

**必须配置实例：** 源码版从宿主的 [首页小组件配置](../desktop/home-widgets.json) 读取 `widgets`（最多 24 个有效条目）；保留已有条目，把下面的实例对象加进数组后重新加载工作台。此文件不是插件包里的文件；市场安装不修改它。`type` 是匹配规则，`enabled: false` 隐藏实例；`id` 可用作作者自定的实例标识，`label` 等自定义选项由脚本解释。不要用 `position` 给一般小组件定位；渲染器不解释此字段，内置时钟由主题的 `layout.clock` 决定。

### 完整模板：`sample-elapsed/`

`sample-elapsed/plugin.json`

```json
{
  "schema": "assosar.plugin/1",
  "id": "sample-elapsed",
  "kind": "widget",
  "name": "首页停留计时",
  "version": "1.0.0",
  "entry": "renderer.js",
  "widgetType": "sample-elapsed"
}
```

`sample-elapsed/renderer.js`

```js
'use strict';
(() => {
  window.AssosarPlugins.registerWidget('sample-elapsed', (container, config, { make }) => {
    const label = typeof config.label === 'string' ? config.label : '首页停留';
    const node = make('div', 'home-clock-date');
    const start = Date.now();
    const update = () => {
      node.textContent = `${label}：${Math.max(0, Math.floor((Date.now() - start) / 1000))} 秒`;
    };
    container.append(node);
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  });
})();
```

追加到宿主 `widgets` 数组的配置：

```json
{
  "id": "elapsed-on-home",
  "type": "sample-elapsed",
  "enabled": true,
  "label": "本次首页停留"
}
```

## 本地验证与分发

1. **静态验证。** 在 AssosarHybrid 源码根目录用 Node.js 24+ 运行 `npm run desktop:validate-theme -- <主题包目录>` 检查主题的两个 JSON。例如 `npm run desktop:validate-theme -- ./desktop/plugins/flour-paper`。对于页面和小组件，在对应目录运行 `node --check renderer.js`；它只检查语法，不能代替注册和挂载测试。
2. **Git 安装。** 一个仓库的根目录放一个插件（`plugin.json` 直接在根目录；不是 GitHub `/tree/…` 链接）。本机需装 Git。把测试插件提交到本地仓库，再在插件市场的「安装 Git 插件」输入其绝对路径或 `file://…` URL；安装读取提交内容，不读未提交改动。远程发布用 HTTPS 克隆地址，可加 `#分支`、`#标签` 或 `#提交SHA` 固定引用；测试改动不要用实际账号或生产数据。
3. **npm 包。** 在插件目录另建 `package.json`，给包取唯一名称，在 `keywords` 中加入 `assosar-plugin`，用 `files` 列出 `plugin.json` 与 `theme.json` 或浏览器入口。`npm pack --dry-run --ignore-scripts` 在发布前本地列出将被打入包的根目录文件；`npm pack --ignore-scripts` 可生成 `.tgz` 供检查。市场安装读 npm registry（或配置的 npm 兼容镜像）里的包，不读取本地 `.tgz`；发布后在相应源搜索并安装。安装器接受 `包名`、`包名@精确版本` 或 `包名@标签`，不支持版本范围（市场界面默认通过搜索结果安装）。
4. **宿主回归。** 在源码根目录运行 `npm run desktop:test`（仅关注插件和主题可运行 `node --test desktop/theme-contract.test.cjs desktop/plugin-manager.test.cjs`）。装好 Electron 开发依赖和 Git 后，运行 `npm run desktop:theme-smoke`，用临时数据目录、临时 Git 主题和模拟登录态验证热切换、还原、市场启停和重启后的主题选择，不需要真实账号。该命令不接收作者的插件目录。作者仍需在模拟环境检查自己的页面是否出现在侧栏、切页或重绘不重复挂载，小组件是否按配置出现、离开首页停止计时，以及主题的键盘焦点、窄窗口和减少动态效果表现。不要用真实账号登录或触发真实同步来验证插件。

例如，给 `linen-blue` 加以下 `package.json`（对外发布前换成你拥有的包名；页面/小组件把 `theme.json` 换为入口文件）：

```json
{
  "name": "assosar-plugin-linen-blue-example",
  "version": "1.0.0",
  "keywords": ["assosar-plugin"],
  "files": ["plugin.json", "theme.json"]
}
```

发布时附上自己的 `README.md` 与许可证，说明适用版本、安装方式、是否运行代码及需要什么配置。宿主 [LICENSE](../LICENSE) 和内置 [Flour · Paper 的许可证](../desktop/plugins/flour-paper/LICENSE) 均为 MIT，版权声明为 `Copyright (c) 2025 RaincatSky (RoseDelta / Assosar 项目)`；分发它们的副本或实质部分时保留原版权与许可全文。第三方图片、字体等素材的许可独立，不要把源码许可视为素材许可。

## 可直接交给 LLM 的提示词

```text
请基于这份 AssosarHybrid 桌面插件指南，创建一个 [theme / page / widget]：
名称：[名称]；功能或视觉目标：[目标]；包 ID：[唯一小写 ID]。
先说明类型与文件树，然后逐文件输出完整、可复制的内容。清单为严格 JSON，
schema=assosar.plugin/1；不用内置 ID，也不假定存在未文档化的接口。
仅主题：根目录提供 theme.json（assosar.theme/1），只用指南列出的令牌、
单位与布局枚举；不要提供 entry、CSS、URL、素材或可执行代码；检查文字和焦点对比度。
仅页面：提供非空 title 和单个传统脚本 renderer.js，用与 id 一致的 registerPage。
仅小组件：widgetType、registerWidget 的类型名与宿主实例 type 一致；另列出必须
追加到宿主 widgets 数组的实例配置。定时器或外部监听必须同步返回清理函数。
页面和小组件只用浏览器 DOM 和示例数据；不读登录表单、不调用真实同步、
不联网、不访问 Node/IPC 或暴露的凭据管理入口，不把动态文本作为 HTML 注入。
最后给出静态验证和模拟环境验收步骤；未实际执行的测试明确写成待验证，不声称已通过。
```

实现参考：[清单及安装器](../desktop/plugin-manager.cjs)、[主题契约](../desktop/theme-contract.cjs)、[宿主主题映射](../desktop/theme-host.css)、[渲染注册与上下文](../desktop/home.js)、[内置时钟](../desktop/plugins/clock/renderer.js)。
