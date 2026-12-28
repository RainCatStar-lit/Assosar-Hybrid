# 调试台与注册表验证记录

日期：2026-12-25

## 这一版改了什么

- 去掉旧工作台插件：桌面端不再创建/加载 `extension/workspace.html`，不再打包 `extension/**`，顶部只剩「校宝原站登录」和「调试台」；旧 `tests/desktop-school.test.mjs` 与 `desktop/workspace-preload.cjs` 已移除。
- 新增环境注册表和资源索引，宿主启动时读取：
  - `desktop/registry/environment.json`：capabilities 与 services（会话、GitHub、存储、预留的凭据/自动登录、UI 宿主、插件宿主）。
  - `desktop/registry/resources.json`：API 注册表、GitHub 源、本地存储、预留的自动登录/UI/插件资源。
  - `desktop/registry/school-api.json`：45 个接口定义（44 个 API 地图已观察接口 + `GetLoginCaptchaConfig`），含 method/path/baseUrl/capability/queryParams/bodyFields。登录测试工具见 `evidence/desktop/login-probe.md`。
- 调试台改为 `env`（环境注册表）、`index`（资源索引）、`api list` / `api show` / `api call` 查看和调用已登记接口；`school` 和 `selftest` 也改为通过注册表操作执行。
- 写接口、教师端/跨域接口、未知接口和登录流程接口都**保留在清单中**，只是 capability 默认关闭；开启只需改环境注册表，不再修改接口分支。
- 预留 `credential.store` / `session.auto` 及 `credential.vault` / `session.autoLogin` 服务、`auth.auto-login` 资源，为“用户同意后保存凭据并自动登录”留出接口；**当前不保存密码，也不自动登录**。
- 资源索引驱动 GitHub 源（owner/repo），不再在宿主里另写一份。
- GitHub Release 列表增加本地缓存回退：匿名 API 受限（403/429）或网络不可达时使用缓存并给出 WARN；下载仍按摘要校验。缓存位置 `resources/github/<owner>/<repo>/cache/release.json`。

## 注册表接入点（可检查这些）

| 检查项 | 文件 / 命令 | 当前结果 |
|---|---|---|
| 能力开关 | `desktop/registry/environment.json` / `env` | 4/12 开启：`resource.read`、`resource.download`、`school.read`、`session.guided` |
| 接口清单 | `desktop/registry/school-api.json` / `api list` | 45 个操作（含 4 个登录流程） |
| 资源发现 | `desktop/registry/resources.json` / `index` | 6 个资源 |
| 能力门禁 | `api list school.write`、`api call school.LearningTask.Save ...` | 3 个写接口均为 OFF；调用被拒，未发出请求 |
| 通用执行 | `desktop/school-api.cjs`；调试台 `api call` | `GET` 走 query，`POST` 只读接口支持 JSON body；统一按 session 发送 |
| 会话 | `desktop/main.cjs` 的 `school.session` | 独立 `persist:assosar-school` profile，使用官方登录页 |
| GitHub 源 | `resources.json` 的 `github.assets.source` | `RainCatStar-lit/Assosar-Sendelta_Extention` |
| UI 资源位 | `resources.json` 的 `ui.workbench` | `deferred`，`requires: ui.host`；当前不加载旧工作台 |
| 插件资源位 | `resources.json` 的 `plugins.dynamic` | `reserved`，`requires: plugin.host` |

接口能力分布：`school.read=28`、`school.read.staff=5`、`school.write=3`、`school.unknown=5`、`session.login.flow=3`。API 地图的来源分类为 35 读 / 4 写 / 5 未知；其中 `Login` 被归入登录流程，`GetCode` 和 `GetStudentCaptchaForLogin` 也归入登录流程；教师端 5 个只读接口单独列为 `school.read.staff`。

## 实际验证结果

- `npm run desktop:test`：**27 项全部通过**（新增 registry / school-api 测试，覆盖能力门禁、GET query、POST body、登录/Auth 分类、GitHub 缓存回退）。
- `electron . --desktop-smoke`：通过。断言项包括 `window.assosarDebug`、调试输入框、环境注册表 `school.write` 存在、资源索引 `plugins.dynamic` 存在、顶部没有 `workspace` 按钮。
- 命令行 `--debug-selftest`：退出码 0，报告写入 `resources/selftest-report.txt`。
- 开发版和安装版（重新构建并静默安装）调试台均验证：
  - `env` 输出 12 项 capability（4 项 ON）与 6 个 service；
  - `index` 输出 6 个资源和 45 个 API 操作；
  - `api show school.assignments.list` 解析到 `school.LearningTask.GetList`；
  - `api call school.account.get` 返回未登录 WARN；
  - `api call school.LearningTask.Save learningTaskId=1` 返回能力未授权 FAIL，且未发出请求；
  - `selftest`：通过 3、警告 2、失败 0。
- 安装版窗口目标只有 `debug.html` 和 `shell.html`，已无 `extension/workspace.html`。
- 当前自检的两个 WARN：
  1. GitHub Release 列表因匿名 API 请求受限，使用本地缓存（下载校验仍 PASS）；缓存由之前一次真实 GitHub API 响应种子化，后续成功请求会刷新。
  2. 尚未在安装版完成真实校宝账号登录；这是下一步人工验证项。

## 安装与产物

- 安装包：`build-new/desktop/Assosar-Desktop-Setup-0.1.0.exe`（未签名原型包）
- 产物校验：`node scripts/verify-desktop-artifacts.mjs build-new/desktop` 通过
- 安装位置：`C:\Users\zhaoj\AppData\Local\Programs\assosar-desktop\Assosar Desktop.exe`
- 资源目录：`D:\SSAP\Assosar\resources`（安装版通过 `%APPDATA%\assosar-desktop\desktop-settings.json` 指向）

## 留档

- 环境注册表输出：`evidence/desktop/registry-environment.png`
- 资源索引与写接口门禁：`evidence/desktop/registry-resource-index.png`
- 安装版 `status` + `selftest`：`evidence/desktop/debug-console-installed.png`
- 命令行自检报告：`evidence/desktop/selftest-report.txt`
