# AssosarHybrid（桌面端）

## 本地运行

在 Windows x64 上使用 Node.js 24 或更新版本：

```powershell
npm ci
node node_modules/electron/install.js
npm run desktop:test
npm run desktop:selftest
npm run desktop:start
npm run desktop:pack
```

当前应用名为 **AssosarHybrid**（版本 0.2.0）。内核只保留登录认证、窗口外壳、插件宿主和同步引擎；**作业、课表、成绩、首页、插件市场、设置、日期时间小组件全部是插件**。插件市场支持 Git 仓库、npm registry 和 npm 兼容镜像源；外部插件只允许渲染层 JS，不执行主进程代码。

界面：深灰 + 玫瑰红强调，右侧背景为 `backgroundPIC/Dijiang.png`（可通过 `desktop/theme.json` 更换）。未登录只显示登录区和背景；登录后默认贴边图标侧栏（悬停展开显示完整账号和导航），默认进入「首页」，首页只有背景和右下角日期/时间。顶部保留 AssosarHybrid、返回工作台和窗口控制。

## 当前结构

```text
desktop/
  main.cjs               Electron 宿主：视图、会话、配置、主页与调试 IPC
  shell.html / .css / .js  顶部 Assosar、返回工作台、窗口控制（不含导航）
  home.html / .css / .js   主页：未登录只显示登录 + 背景；登录后悬停展开的图标侧栏、首页时钟、功能内容
  home-preload.cjs       主页 IPC bridge（账号、认证、状态、同步、进度、主题背景、首页小组件、返回登录）
  theme.json             背景接口：background.image 指向图片路径（默认 ../backgroundPIC/Dijiang.png）
  home-widgets.json      首页小组件接口：当前为右下角 clock，插件式配置
  plugin-manager.cjs     插件扫描、manifest 校验、Git/npm/镜像源搜索与安装、启用/卸载
  plugin-sources.json    插件市场源：git / npm / mirror
  plugins/               内置插件：home、assignments、schedule、grades、market、settings（页面）与 clock（小组件）
  credential-vault.cjs   自动登录凭据加密存储（Electron safeStorage / Windows DPAPI）
  debug-service.cjs      调试命令分发（手动命令与 CLI 自检共用）
  debug.html / .css / .js  提示符式调试台
  registry.cjs           环境注册表与资源索引加载、能力判断
  school-api.cjs         按资源索引执行校宝接口、响应分类；宿主登录流程单独入口
  login-probe.cjs        登录测试：人机验证配置、会话检查；直接登录诊断保留在代码/测试中
  auth-watcher.cjs       监听校宝会话，登录成功后触发自动返回
  user-state-store.cjs   用户状态 JSON 存储：按用户隔离、原子写入、模块/索引/接口状态
  school-sync.cjs        全量/增量同步：账号、学期、课表、作业、全部附件详情、成绩、离线索引与进度
  user-state-service.cjs 用户状态同步与本地用户摘要
  github.cjs             GitHub Release 列表、下载、校验、缓存回退
  registry/
    environment.json     环境注册表：能力（capability）与服务（service）
    resources.json       资源索引：接口清单、GitHub 源、存储、自动登录、背景/首页/插件市场；插件宿主已启用
    school-api.json      45 个接口定义：44 个 API 地图已观察接口 + 登录页公开的人机验证配置
  debug-service.test.cjs / school-api.test.cjs / github.test.cjs / login-probe.test.cjs / auth-watcher.test.cjs /
  credential-vault.test.cjs / user-state-store.test.cjs / school-sync.test.cjs / user-state-service.test.cjs / policy.test.cjs
```

`tests/desktop-school.test.mjs` 和旧的工作台 preload 已移除；桌面端不再依赖 `extension/` 作为运行时。

## 主页 UI

- **顶部栏**：深色，只保留 Assosar 名称、非主页时的「‹ 工作台」返回按钮和窗口控制；没有导航。
- **未登录**：
  - 左侧只有登录区：头像、账号、密码、大的「进入」按钮、下一次自动登录开关和协议。
  - 右侧不显示标题、导航、空提示或任何文字，只显示 Dijiang 背景。
  - 导航 DOM 隐藏、内容区隐藏；顶部仍保留品牌与窗口控制。
- **登录后**：
  - 侧栏默认是贴边图标栏（64px）：顶部账号头像/在线点，下面依次是首页、作业、课表、成绩、设置图标，最底部是返回登录页图标。
  - 鼠标悬停（或键盘 focus-visible）时侧栏平滑展开到 300px：显示完整姓名、学校全名（可换行，不再截断）、导航文字和「返回登录页」；移开鼠标后收回。展开层覆盖在内容上，不挤压右侧布局。
  - 默认先进入「首页」；顶部和内容区不显示功能标题/同步按钮。
- **首页**：右侧只显示 Dijiang 背景，右下角显示日期 + 时间；时钟每秒更新。首页没有内容标题、同步按钮或提示文字。首页小组件由 `desktop/home-widgets.json` 配置（见下）。
- **返回登录页**：侧栏底部入口清除校宝会话（cookies/storage/cache）并回到未登录界面；用户数据文件和已保存的自动登录凭据保留，方便切换账号。
- **右侧功能**：
  - 作业：当前学期、作业数量、附件链接数量、作业卡片与截止时间。
  - 课表：本周日期范围，按天分组的课程/活动。
  - 成绩：当前学期科目、分数/总分、等级、更新时间。
  - 设置：当前账号、数据目录、清理自动登录凭据、打开数据目录、打开调试台、打开校宝原站。
- **动画**：未登录/登录后切换时侧栏宽度过渡、登录区淡入、右侧内容 `appIn` 滑入；首页淡入；同步进度条用宽度过渡（不是跳变）；登录按钮保留旋转加载动画。
- **样式**：经典为默认的深灰底、玫瑰红强调和直角边框；Flour · Paper 可热切换为暖白、磨砂和圆角。主题只改变工作台和应用标题栏的样式及预设布局。
- **同步**：右上角有「同步数据」和「完整核对」；同步时显示阶段/百分比/当前项进度条。登录后若没有用户状态、上次同步未完成或缺少离线索引，会自动同步一次；作业详情全量获取，不再有 200 个上限。详见「增量同步与离线索引」。
- 当前 UI 是桌面端自有数据视图，不是 UI 组的 0.8.4 界面；页面已由插件渲染，后续可以把右侧页面整体换成新的 UI 插件。

### 背景接口（Dijiang）

- 背景图片默认来自仓库的 `backgroundPIC/Dijiang.png`；`build.files` 已加入 `backgroundPIC/**`，安装包会带上。
- [theme.json](desktop/theme.json) 是背景接口：
  ```json
  { "schema": "assosar.ui-theme/1", "background": { "image": "../backgroundPIC/Dijiang.png" } }
  ```
  `image` 是相对 `desktop/home.html` 的图片路径；改这里即可换背景（图片放回 `backgroundPIC/` 或改用相对路径）。
- 资源索引里的 `ui.background` 登记了这个接口（`manifest: "../theme.json"`，`index` 命令可见）。
- 宿主通过 `ui:theme` IPC 读取配置，主页经 `home-preload.cjs` 的 `getTheme()` 设置背景 `<img>`；读取失败时回退到默认 Dijiang。背景切换不需要改主页结构。
- 登录后内容层使用半透明深灰与轻度模糊，背景仍透出；首页/未登录时右侧直接显示完整背景。

### 首页小组件接口（插件式）

- [home-widgets.json](desktop/home-widgets.json) 是首页小组件清单，资源索引 `ui.home`（`manifest: "../home-widgets.json"`）登记了它：
  ```json
  { "schema": "assosar.home-widgets/1", "widgets": [
    { "id": "clock", "type": "clock", "enabled": true, "position": "bottom-right", "locale": "zh-CN", "showDate": true, "showTime": true }
  ] }
  ```
- 当前内置 `type: "clock"`：右下角日期/时间，支持 `locale`、`showDate`、`showTime`、`enabled`；宿主通过 `ui:home-widgets` IPC 下发，主页渲染并每秒更新。
- 新增组件类型由插件调用 `registerWidget` 注册，再在小组件清单中配置；未知类型会被忽略，空清单则首页只显示背景。主题的 `layout.clock` 可调整内置时钟角落。

### 插件系统与市场（AssosarHybrid）

- 插件包：目录 + `plugin.json`（schema `assosar.plugin/1`）。`kind: "page"` 提供页面（`title`、`icon`、`order`、`sync`、`bare`、`entry`）；`kind: "widget"` 提供首页小组件（`widgetType`、`entry`）。入口是相对插件目录的 `.js`，由主进程校验路径并返回 `file://` 地址；主进程从不 `require`/执行插件代码。
- `kind: "theme"` 使用固定的 `theme.json`（`assosar.theme/1`），没有 JS 入口。同一数据根只激活一套，卸载活动主题回退到经典。配置契约、三个可运行模板和 LLM 生成提示词见[插件 SDK](plugin-sdk.md)。
- 内置插件在 `desktop/plugins/<id>/`，页面 id：`home`、`assignments`、`schedule`、`grades`、`market`、`settings`；小组件 id：`clock`；主题 id：`flour-paper`。外部插件安装到 `数据目录/plugins/<id>/`，启用状态存 `plugins-state.json`。
- 主页宿主（`home.js`）只管登录、侧栏、主题、插件清单/脚本加载、页面 chrome、同步引擎和协议弹窗；页面渲染委托给插件。插件通过 `window.AssosarPlugins.registerPage/registerWidget` 注册，宿主提供 `ctx`（`container`、`make/clear`、`getSnapshot`、`setContentMessage`、`runSync`、`getSavedInfo`、`forgetSavedCredentials`、`reloadPlugins` 等）。
- 插件市场页面 `market`：列出启用源、npm/镜像搜索、Git URL 直接安装、已安装插件的启用/停用/卸载。资源索引 `plugin.market` 指向 `plugin-sources.json`；`plugins.dynamic` 状态 `available`；`plugin.host` capability 已启用。
- 源适配（`plugin-manager.cjs`）：
  - **git**：`plugin.json` 位于仓库根；浅克隆，支持 `#ref`（分支/标签/提交），排除 `.git`，拒绝路径穿越/符号链接。
  - **npm / 镜像源**：npm 兼容 registry；`/-/v1/search` 搜索，packument 解析远程 tarball，纯 JS 解包并校验 integrity/shasum；支持 `@scope/name@version`。
  - 安装先落在 `plugins/.tmp-*`，校验通过后替换到 `plugins/<id>`，失败不留半成品；外部插件不能占用内置 id。
- 后台预留 `ui.host` 仍未启用；插件市场不加载 `extension/workspace.html`。

### 自动登录凭据

- 登录成功且开关/协议都勾选时，宿主使用 Electron `safeStorage`（Windows 上为 DPAPI）加密保存账号密码，文件位于数据目录的 `secrets/auto-login.json`；文件内只有密文，不保存明文。
- 下次打开应用时会预填账号，大按钮变为「自动登录」；**仍需用户点击一次**才使用已保存凭据，与之前对齐的“每次打开点击自动授权”一致，不是打开即静默登录。
- 若人机验证触发，仍会进入内嵌官方登录页，由用户完成验证。
- 关闭开关、取消协议或点「清除已保存凭据」会删除加密文件；业务 JSON 中永远不含密码或 Cookie。
- 密码/凭据不会从主页传回渲染层明文；UI 只拿到账号名和“是否已保存”的状态。

## 调试台命令

从主页「设置」→「打开调试台」进入；顶部「‹ 工作台」或 Assosar 名称可随时返回主页。

| 命令 | 作用 |
|---|---|
| `help` | 列出全部命令 |
| `status` | 应用、资源目录、注册表状态与 GitHub 源 |
| `env` | 查看环境注册表（capabilities / services），确认哪些能力已开启、哪些预留 |
| `index` | 查看资源索引（API 注册表、GitHub 源、存储、背景/首页、自动登录、插件市场资源） |
| `api list [过滤词]` | 列出全部已登记 API 操作；可按 `school.read`、`school.write` 等过滤 |
| `api show <操作ID>` | 查看单个接口的方法、路径、能力、query/body 字段 |
| `api call <操作ID> [key=value ...]` | 按注册表调用接口，受 capability 限制；POST 接口可用 `?key=value` 传 query，其余传 JSON body |
| `state sync [full]` | 同步账号/学期/课表/全部作业附件/成绩；`full` 强制重核所有作业详情 |
| `state show` / `state list` | 查看本地用户状态索引摘要（不打印个人数据） |
| `state open` | 打开用户状态数据目录 |
| `selftest [all\|local\|github\|school]` | 自动运行连通性自检 |
| `github list` / `github download all\|<文件名...>` | 列出/下载并校验 GitHub Release 资源 |
| `school status` / `semesters` / `assignments` | 通过注册表操作检查会话、学期、当前学期作业第 1 页 |
| `login` | 切到「校宝原站登录」视图 |
| `resources` / `open` | 查看/打开本地资源目录 |
| `clear` | 清空输出（仅界面） |

### 登录测试面板（调试台）

主页左侧是正常登录入口；调试台仍保留「登录测试」面板，用于单独观察人机验证和测试认证。加载调试台时会自动调用 `GetLoginCaptchaConfig` 显示当前配置。2026-12-27 的实际探测结果：

```text
人机验证配置：开启（阿里云验证码）
验证区域：cn；场景：jlrtxu9b
```

面板按钮：

- **检测人机验证**：只读取 `GetLoginCaptchaConfig`，不涉及账号密码。
- **前往认证**：要求先填写账号和密码。点击后切换到内嵌 Chromium 的校宝官方登录页，宿主尝试把账号密码填入官方表单（不提交），并每 2 秒通过 `school.account.get` 监听会话；用户在官方页完成人机验证并登录成功后，自动切回调试台并输出 `[PASS]`。监听最多 5 分钟；手动点击顶部 Assosar 名称/「‹ 工作台」返回主页会停止监听。调试台测试面板不保存凭据；主页登录的凭据加密保存见上一节。
- **检查当前会话**：通过 `school.account.get` 检查当前 `persist:assosar-school` 会话是否已登录。

**为什么不提供“尝试直接登录”按钮**：用户用真实账号直接调用 `MemberShip/Login`（不带人机验证 token）返回了 `Myth.ErrorsException`，说明这条无浏览器直接登录路径不可用，因此 UI 不再暴露它。`login-probe.cjs` 中仍保留直接登录诊断代码和测试，供以后查证；产品登录只走内嵌官方页面。官方页面的预填不是提交，用户仍需点击登录并完成阿里云人机验证。

命令行只提供检测配置的入口：`npm run desktop:login-probe`（即 `electron . --login-probe-config`），不提交凭据。主页登录已实现“显式开关 + 协议勾选 + 系统安全存储加密 + 下次点击自动登录”；调试台测试面板不参与凭据保存。

### 调试台文本选择与复制

- 去掉了“点击任意位置聚焦命令行”的逻辑，拖动选择输出文本后不会被命令行抢焦点而取消。
- 输出有新内容时，如果用户已有选区，不自动滚动；选区可以保持。
- 调试台注册了原生右键菜单：剪切、复制、粘贴、全选；命令输入框和输出文本都可用。

### 环境注册表与环境能力

[environment.json](desktop/registry/environment.json) 定义当前宿主可授权的 capabilities 和可用的 services；`env` 命令会打印它。

- 当前开启：`resource.read`、`resource.download`、`school.read`、`session.guided`、`credential.store`（需要用户同意）、`session.auto`（需要凭据）。
- `school.write`、`school.unknown`、`school.read.staff`、`session.login.flow` **已经在接口清单中登记**，但默认未授权；后续按模块评审后，在 environment.json 中打开对应 capability 即可，不需要重写接口层。
- 预留但未启用：`ui.host`、`plugin.host`。自动登录已实现：`credential.vault` 服务（Electron safeStorage）、`session.autoLogin` 服务和资源索引中的 `auth.auto-login`（状态 `available`）；用户必须显式同意协议，且下次打开仍需点击“自动登录”。
- 服务 `school.session` 声明官方登录页、独立持久化 profile、允许的校宝 origin；`github.release`、`resource.store` 等也在 services 中登记。

### 资源索引与接口清单

[resources.json](desktop/registry/resources.json) 是宿主发现资源的入口，`index` 命令会打印它：

- `school.api` → [school-api.json](desktop/registry/school-api.json)：45 个操作，包含 28 个学生端只读、5 个教师端/跨域只读、3 个写入、5 个未知、4 个登录流程接口（`Login`、`GetCode`、`GetStudentCaptchaForLogin`、`GetLoginCaptchaConfig`）；全部带 `method`、`path`、`baseUrl`、`capability`、`queryParams`、`bodyFields`，并给常用接口加了别名（如 `school.account.get`、`school.assignments.list`）。`session.login.flow` 只能通过宿主的登录流程入口调用，通用 `api call` 仍然拒绝。
- `github.assets` → 当前 GitHub 仓库和 Release 选择器；宿主从资源索引读取 owner/repo，不再在代码里另写一份。
- `local.resources` → 本地资源存储。
- `auth.auto-login` → 已实现（`available`），需要 `credential.store` 与 `session.auto`；`ui.background`（`available`，manifest 指向 `desktop/theme.json`）和 `ui.home`（`available`，manifest 指向 `desktop/home-widgets.json`）已接入；`ui.workbench`（`deferred`）和 `plugins.dynamic`（`reserved`）仍需对应的 capability。

新增一个接口：在 [school-api.json](desktop/registry/school-api.json) 增加 operation（或重新从 API 地图生成），并确保它引用的 capability 已在 [environment.json](desktop/registry/environment.json) 定义。新增一个不同来源的资源：在 [resources.json](desktop/registry/resources.json) 增加资源条目。宿主不需要为每个接口写 `if` 分支。

### 资源目录

- 开发运行（`electron .`）默认使用项目下的 `resources/`，即 `D:\SSAP\Assosar\resources`。
- 安装版优先读取当前 `%APPDATA%\AssosarHybrid\desktop-settings.json` 的 `resourceDir`；找不到时会回退读取旧 `Assosar-Desktop` / `assosar-desktop` 的 settings。本机旧 settings 已指向 `D:\SSAP\Assosar\resources`，因此升级到 AssosarHybrid 后数据/资源目录保持不变。
- 环境变量 `ASSOSAR_RESOURCE_ROOT` 可覆盖上述值（调试用）。
- 当前桌面端只向这里写入 GitHub Release 资产、自检报告和 GitHub Release 列表缓存；下载后的 zip 仍不自动解压或加载。

### 用户状态 JSON

本地用户状态与资源目录、环境注册表、资源索引是分开的：它不是配置，而是**某个用户当前已同步的校宝业务数据与接口状态**。

- 当前目录：`D:\SSAP\Assosar\data`。开发运行默认 `data/`；安装版优先读取当前 `%APPDATA%\AssosarHybrid\desktop-settings.json` 的 `dataDir`，找不到时会回退旧 `Assosar-Desktop` / `assosar-desktop` settings；再未配置退回用户数据目录的 `data/`。环境变量 `ASSOSAR_DATA_ROOT` 可覆盖。
- 每用户一个目录，目录名是账号标识的哈希（`u-` + 24 位十六进制，不直接出现学号/账号名）：
  - `state.json`：索引，含 `schema=assosar.user-state/1`、`userKey`、`identity`（ID 字段）、`activeSemester`、各模块文件与状态、`lastSync`。
  - `account.json`：账号接口返回的数据。
  - `semesters.json`：学期列表和当前学期 ID。
  - `schedule.json`：本周（周一至周日，中国标准时间）的课表与日期范围。
  - `assignments.json`：当前学期全部作业（按分页读全）和学期信息。
  - `attachments.json`：从作业详情提取的任务附件/学生附件/教师评语附件链接；不再有 200 个作业详情上限，`truncated` 固定为 false，`processedAssignments` 是当前已核对的作业数。
  - `grades.json`：当前学期成绩接口的科目、分数/总分、等级和更新时间。
  - `offline-index.json`：离线信息索引表（见下）。
  - `api-state.json`：每个已调用接口的最后尝试时间、最后成功时间、状态、参数摘要和错误。
- 每个模块文件统一是 `{ schema: "assosar.user-state.module/1", module, data, meta: { updatedAt, source, status, ... } }`；所有写入采用临时文件 + rename 的原子替换。
- 不存密码、Cookie、Token；后续的凭据由独立的系统安全存储加密保存。业务 JSON 默认明文、按用户目录隔离，已被 `.gitignore` 忽略，不能提交。
- `state sync` 需要当前会话已登录；未登录会返回 WARN 并停止。命令行入口：`npm run desktop:state-sync`（`electron . --state-sync`），成功后退出码 0。
- 当前 `state sync` 会真实调用账号、学期、成绩、作业列表、作业详情和课表接口；作业详情用于提取附件链接，首次或完整核对会读取当前学期**全部**作业详情（不再截断 200）。
- 登录后若尚无用户状态、上次同步未完成或缺少 `offline-index`（例如旧构建留下的截断数据），主页会自动调用同一同步服务一次；之后可在作业页右上角点「同步数据」或「完整核对」。用户状态 JSON 仍是明文业务数据，密码/自动登录凭据由 `credential-vault.cjs` 单独加密保存。

#### 增量同步与离线索引（不漏更新）

`offline-index.json` 是作业级离线索引表，`details[作业ID]` 记录：

- `listHash`：作业列表行（关键帧）的规范化哈希；
- `detailHash` / `attachmentsHash` / `attachmentCount`：作业详情与附件的哈希和数量；
- `verifiedAt` / `lastAttemptAt` / `status` / `lastError`：最近核对时间、尝试时间和错误。

同步流程：

1. 每次都读取账号、学期、成绩、课表和**作业列表**；作业列表是变更关键帧。列表行、成绩、课表等内容写入前先与 `state.json` 中各模块的 `hash` 比较，无变化则不重写对应 JSON（日志显示「无变化」）。
2. 列表中的新作业、列表字段变化、上次详情失败或本地附件索引缺失的作业，**立即**重取详情；被移除的作业从索引和附件中删除；学期切换时按全量处理。
3. 列表未变化的作业尽量跳过详情；为捕获「列表没变但老师补了附件」的情况，每轮按 `verifiedAt` 从旧到新滚动复核最多 24 个超过 30 分钟未核对的作业。
4. 每 12 小时（或点「完整核对」/调试台 `state sync full`）强制全量复核所有作业详情，确保滚动遗漏的更新最终被发现。
5. 详情请求失败时保留该作业的旧附件，索引标记 `error` 并在下一轮优先重试；同步结果标记部分完成，但不会再因为「超过 200 个」截断。
6. 主页进度条显示当前阶段、已核对/总数和百分比；`state.json` 的 `lastSync.details` 和 `summary.details` 记录本次 `selected/skipped/succeeded/failed/fullVerify`，方便核对是否漏项。

### 自动自检与 GitHub 缓存

- 应用内输入 `selftest`；开发版命令行运行 `npm run desktop:selftest`（即 `electron . --debug-selftest`），可用 `--debug-selftest=local|github|school` 只测一类。
- 结果用 `[PASS]` / `[WARN]` / `[FAIL]` 标注。**“网络可达但未登录校宝”算 WARN，不算失败**；GitHub 或校宝首页不可连通、资源目录不可写等算 FAIL。无 FAIL 时命令行退出码为 0，报告写入 `resources/selftest-report.txt`。
- GitHub Release 列表会缓存到 `resources/github/<owner>/<repo>/cache/release.json`。GitHub API 匿名请求受限（403/429）或暂时不可达时，列表回退到本地缓存并以 WARN 提示；资源下载仍按摘要校验。缓存并不替代下载校验。
- `selftest` 和 `school` 命令的校宝探测只使用只读接口：账号、学期、作业列表；不调用上传、保存、提醒等写接口。登录认证由内嵌官方页面完成，通用的 `api call` 不能调用登录流程。

## 排错：Electron 立刻退出 `0x80000003`

如果 `electron --version` 或应用窗口在几秒内退出（退出码 `-2147483645` / `0x80000003`），检查工作目录和 `node_modules\electron\dist\electron.exe` 是否带有 `Mandatory Label\Low Mandatory Level`。低完整性目录中启动的 Electron 会继承 Low IL，Chromium 沙箱无法初始化而直接中止；此时页面可能根本没机会执行。用 `icacls` 确认，重新解压/安装到普通 Medium 完整性目录，或由管理员提升目录和可执行文件的完整性标签后再运行（不要用长期 `--no-sandbox` 绕过）。

## GitHub 更新

Windows CI 在普通分支构建预览产物，不发布。正式版需配置 `DESKTOP_CSC_LINK` 和 `DESKTOP_CSC_KEY_PASSWORD`、为 `desktop-release` 环境设置发布保护，并由仓库维护者创建与版本匹配的 `desktop-vX.Y.Z` 标签。发布前验证安装器签名以及更新文件。生产版在启动后检查最新正式 Release，自动下载、让用户选择重启安装。不要把扩展或 Beta Release 标记为该仓库的 Latest；如需独立并行渠道，应先移动到独立更新仓库或独立订阅地址。

正式验收两步：① 在目标电脑用真实账号完成人工验证，确认重启后仍能读取真实作业并访问草稿。② 安装旧签名版，在测试发布环境升级到同一发布者签名的新版本，确认无需手工下载安装器且会话、草稿仍在。签名身份、生产发布授权与升级链路不属于本地预览验收。
