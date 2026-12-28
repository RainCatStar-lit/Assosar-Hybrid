# 用户状态 JSON 验证记录

日期：2026-12-28

## 这一版做了什么

- `desktop/user-state-store.cjs`：按用户隔离的 JSON 存储。
  - `state.json` 索引，schema `assosar.user-state/1`，模块带内容 `hash`，用于「无变化不重写」。
  - 模块文件（`account.json`、`semesters.json`、`schedule.json`、`assignments.json`、`attachments.json`、`grades.json`、`offline-index.json`）、`api-state.json`。
  - 用户目录名 = `u-` + 账号 ID 字段的 SHA-256 前 24 位十六进制；原子写入（临时文件 + rename）。
- `desktop/school-sync.cjs`：通过注册表 API 同步
  - 账号 `school.account.get`
  - 学期 `school.semesters.list`
  - 本周课表 `school.Schedule.ListScheduleByParent`（中国标准时间周一至周日）
  - 当前学期全部作业（`school.assignments.list`，每页 500，按 `totalCount` 分页读完）
  - 每个作业的附件链接（`school.assignments.detail`，任务/学生/教师评语附件）；**去掉 200 个上限**，首次/完整核对会获取全部作业详情
  - 当前学期成绩（`school.DynamicScore.GetStuSemesterDynamicScore`）
  - 每个接口的最后尝试/成功时间、状态、参数摘要和错误写入 `api-state.json`
- 新增**离线信息索引表** `offline-index.json`（模块名 `offline-index`）：
  - 每作业 `listHash`（列表关键帧）、`detailHash`、`attachmentsHash`、`attachmentCount`、`verifiedAt`、`lastAttemptAt`、`status`、`lastError`。
  - 记录 `lastFullVerifyAt`、列表指纹和本次 `stats`。
- 增量/完整性策略：
  - 每次读取作业列表；新作业、列表行变化、上次失败或本地附件缺失的作业立即重取详情。
  - 未变化作业尽量跳过；每轮滚动复核最多 24 个超过 30 分钟未核对的作业，捕获「列表没变但附件变了」。
  - 每 12 小时或手动「完整核对」/`state sync full` 强制全量核对；作业详情失败时保留旧附件、标记 error，下一轮优先重试。
  - 模块内容哈希相同则跳过写盘；`attachments.json` 只随实际内容/已核对数量变化，不因「本轮选择统计」变化而重写。
  - 主页显示同步阶段、当前/总数和百分比；登录后若没有状态、上次同步未完成或缺少离线索引，会自动触发一次同步。
- 数据目录：`D:\SSAP\Assosar\data`；安装版通过 `%APPDATA%\Assosar-Desktop\desktop-settings.json` 的 `dataDir` 指定；`ASSOSAR_DATA_ROOT` 可覆盖。`data/` 已被 `.gitignore` 忽略。
- **不保存密码、Cookie、Token 到业务 JSON**；自动登录凭据由 `credential-vault.cjs` 单独用系统安全存储加密。

## 已实际验证

- `npm run desktop:test`：**74 项，73 通过，1 跳过，0 失败**（含插件市场与同步）。与同步相关的新增覆盖：
  - 无 200 上限：205 条作业全部发出详情请求，附件 205 个，进度事件到 `205/205`。
  - 增量：列表不变且未到滚动/全量条件时不发详情请求、不重写附件文件；只改一条作业列表字段时只重取该条详情。
  - 滚动复核：列表不变、老师补充附件时，45 分钟后复核能取到新附件。
  - 12 小时后自动触发完整核对（全部详情重新请求）。
  - 用户键哈希、原子写入、未登录不建文件、模块失败保留成功模块等原有测试。
- `electron . --desktop-smoke`：通过（左侧导航 4 项、登录表单、进度条、调试台）。
- 合成数据同步：`build-new/make-state-sample.cjs` 生成 `evidence/desktop/state-sample/`，包含 `state.json`、account、semesters、schedule、assignments、grades、attachments、**offline-index**、api-state；README 标注为示例数据。
- 主页在登录后没有用户状态、上次同步未完成或缺少离线索引时自动触发同步；作业页右上角有「同步数据」「完整核对」。

## 真实数据（登录后已观察到）

2026-12-28 20:23 安装版一次真实同步（旧构建，仍有 200 上限）：

- 当前学期 `2026-2027学年 第1学期`；作业列表 **271 条**、17 个科目，全部在 1 页返回。
- 旧构建处理了前 200 个作业详情，得到 **190 个附件**（任务附件 96、学生附件 94）；`attachments.truncated=true`，`state.json.lastSync.ok=false`，警告为「作业数 271 超过单次处理上限，仅处理前 200 个」。
- 271 条作业的 `syncTime` 只有 147 条有真实值，因此不能单靠 `syncTime` 判断详情是否变化，需要离线索引哈希 + 滚动/全量复核。

**新构建的 271 条完整同步还没有在真实账号上重跑**：验证后会话已失效；`ui:sync` 的完整链路用单元测试（205 条无上限、增量、滚动、12h 全量）和安装版 UI 加载验证。需要重新登录后再点「同步数据」，确认 `attachments.truncated=false`、`processedAssignments=271`、`offline-index.details` 有 271 条。

## 文件结构

```text
D:\SSAP\Assosar\data\
  users\
    u-<24位哈希>\
      state.json            # 索引：schema、userKey、identity、activeSemester、modules（带 hash）、lastSync
      account.json
      semesters.json
      schedule.json
      assignments.json
      grades.json
      attachments.json
      offline-index.json    # 作业级离线信息索引表
      api-state.json
```

模块统一结构：

```json
{
  "schema": "assosar.user-state.module/1",
  "module": "schedule",
  "data": { "range": { "startDate": "2026-12-28", "endDate": "2027-01-03" }, "items": [] },
  "meta": { "updatedAt": "2026-12-28T02:00:00.000Z", "source": "school.Schedule.ListScheduleByParent", "status": "ok", "count": 0 }
}
```

## 真实数据下一步

1. 打开应用，点「自动登录」或输入账号密码完成人机验证。
2. 进入作业页点「同步数据」；首次/遗留数据会完整核对全部 271 个详情，观察进度条到完成。
3. 运行 `state show`，确认 `assignments` 与 `offline-index` 都为 271、附件没有 200 上限警告。
4. 再点一次「同步数据」应快速完成并提示本地已是最新（或只滚动核对少数旧项）；「完整核对」可强制重核全部。

## 留档

- 格式示例（合成数据）：`evidence/desktop/state-sample/`
- 旧构建真实同步界面（271 条、截断警告）：用户截图记录
- 相关代码：`desktop/user-state-store.cjs`、`desktop/school-sync.cjs`、`desktop/user-state-service.cjs`、`desktop/home.js`
- 新构建完整 271 条真实同步：待重新登录后验证
