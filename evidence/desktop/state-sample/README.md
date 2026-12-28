# 用户状态 JSON 示例（示例数据）

本目录由 `build-new/make-state-sample.cjs` 用**合成数据**生成，仅用于查看 `user-state` JSON 格式，不是真实校宝数据。

- `users/u-f2477a91841727088736d4d2/state.json`：用户状态索引（模块带 hash）
- `users/u-f2477a91841727088736d4d2/account.json`、`grades.json`、`offline-index.json` 等：按模块分文件
- `offline-index.json`：作业级离线信息索引表（列表哈希、详情/附件哈希、核对时间、状态）
- `api-state.json`：各接口最后尝试/成功时间、状态、参数摘要和错误
- 账号标识已哈希成 `u-` 目录名；示例登录名、学校、作业、成绩都是假数据，附件 URL 使用 `example.invalid` 域名或站内示例路径
