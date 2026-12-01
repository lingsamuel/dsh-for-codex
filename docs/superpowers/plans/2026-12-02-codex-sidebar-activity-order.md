# DSH 侧栏活动排序实现计划

**目标**　在「最近更新」下保持仅被打开的会话位置，并按实际发生的消息与等待请求更新位置。

**数据流**　目录为已知线程保留已确认的活动时间。Host 经现有目录订阅转发原生历史索引里追加的对话消息和原生等待状态变化。DSH 使用同一排序时间渲染工作区和会话行。

## 1. 目录投影

- [x] 在 `test/native-chat-live-session.test.mjs` 通过现有的 SSE 夹具打开排序靠后的会话，传入较新的摘要及并发审批通知。断言投影的 `updatedAt` 保留已有时间并可被活动推进。运行定向用例确认现有代码发生跳位。
- [x] 在 `src/client/catalog.js` 处理活动和元数据合并，在 `src/client/native-dsh/catalog.js` 将已确认的活动时间投影为 DSH 的 `updatedAt`。对已有会话保留首次目录时间，接收更新的活动时间，重复和较旧时间沿用已知值。

## 2. 后台消息与请求

- [x] 在 `test/history.test.mjs` 用原生 SQLite 历史结构和现有 watch 路由测试后台对话增量。夹具包含历史投影推进、非消息记录、无会话绑定的消息及重连期间的新消息。
- [x] 在 `src/host/catalog-activity.mjs` 复用 `watchNativeFiles` 观察历史投影。在同一个只读事务中核对游标，并按推进区间读取消息时间。通过 `src/host/live-watch.mjs` 的目录流发布，原生等待状态变更走同一流。已打开对话也可以通过历史增量推进排序。

## 3. 交付验证

- [x] 同步 `docs/architecture.md` 和 `manual/guide.md`。执行 `npm test`、`npm run build` 和 `git diff --check`。根据验收用例检查排序、初始快照、后台更新与重连。
- [x] 将设计、实现、说明和测试作为同一变更提交。保留本地其他任务的文件。
