# 技术架构与目录说明

## 目录结构

```
tavo-web/
├── index.html                  单页入口（5 个视图容器 + 全局弹层）
├── manifest.json               PWA 清单（添加到主屏幕）
├── icon-180.png                iOS 主屏图标
├── icon-192.png                PWA 标准图标
├── icon-512.png                PWA 高清图标
├── package.json                开发依赖（Playwright）与冒烟/断言脚本入口
├── DEPLOY.md                   GitHub Pages 静态部署与备份迁移指南
├── README.md                   使用说明、功能细则与 iOS 部署指南
├── .github/workflows/deploy.yml GitHub Actions 自动发布 Pages 工作流
├── css/
│   ├── reset.css               样式归一化与全局 `:focus-visible`
│   ├── variables.css           设计 token（色板 / 字号 / 间距 / 圆角 / 动效）
│   ├── layout.css              五页布局、侧栏、聊天背景遮罩与底栏
│   ├── components.css          气泡、输入区、卡片、开关、编排器、预览面板与弹层
│   └── responsive.css          响应式断点、Rulebook 双栏转 Tab、iOS 安全区与键盘态
├── js/
│   ├── app.js                  启动入口、路由视图切换（inert/aria-hidden）、全局事件委托
│   ├── router.js               hash 路由（chat / characters / world / rules / settings）
│   ├── state.js                全局状态、订阅分发、作用域解析、归档/Reroll/用量统计
│   ├── idb.js                  IndexedDB 冷存储层（conversations / sessions / avatars 增量异步写入）
│   ├── storage.js              localStorage 热配置读写自愈、冷数据剥离、内置预设/规则包、配置导入导出
│   ├── api.js                  OpenAI 兼容请求（流式/非流式）、消息组装、预算裁剪、清洗与剧情归档
│   ├── avatar.js               本地图片居中裁剪与 WebP 压缩（≤25KB）及 HEIC 解码能力检测
│   ├── preset-io.js            SillyTavern 预设 JSON 解析与序列化
│   ├── icons.js                内联 SVG 线性图标集
│   └── components/
│       ├── chat.js             聊天页渲染、RAF 流式更新、快捷插入、RP 高亮、Reroll/重试、会话记录
│       ├── characters.js       角色列表与角色卡编辑弹层（含头像上传与色板）
│       ├── world.js            世界书条目、主角档案（头像+外貌标签）、长期记忆
│       ├── rules.js            左预设编排器 + 右规则片段库（拖拽/排序/导入导出）
│       ├── scope.js            规则书/世界书顶部「设定范围」切换条
│       ├── preview.js          最终 Context Dry Run 预览弹窗
│       └── settings.js         API 配置、连通性测试、用量档位、Token 统计与全量备份
├── docs/                       逆向分析、架构模型、交互与测试文档
├── smoke.mjs                   规则书页 UI 冒烟脚本（30 项）
├── assert-injection.mjs        规则注入位置与作用域请求体断言（8 项）
└── e2e-*.mjs                   各模块 Playwright 端到端测试（本地忽略，不入库）
```

## 核心技术决策

1. **零构建原生 ES Modules**：`index.html` 直接加载 `./js/app.js`，所有路径均为相对路径，兼容任意静态托管与 GitHub Pages 子路径部署。
2. **Hash 路由 + 无障碍隔离**：使用 `#/<page>` 避免静态服务器 rewrite 配置；非激活页面通过 `aria-hidden="true"` 与 `inert` 移出焦点与读屏树。
3. **同源 Context 组装**：`preview.js` 与 `api.js` 共用 `state.buildPresetPlanFor()` 和 `assembleMessages()`/`composePlanParts()`，确保预览结果与真实上送请求完全一致。
4. **流式性能策略**：SSE 解析采用 `fetch + ReadableStream`；高频增量分片经 `requestAnimationFrame` 合并渲染并节流持久化（1500ms 一次），消息区使用增量 DOM 追加/单节点替换。
5. **纯本地多媒体与数据安全**：头像与角色图通过 `<canvas>` 裁剪为 240×240 WebP（≤25KB）以 dataURL 存入 `localStorage`，不进入任何 API 请求；损坏状态自动留存最多 3 份原始备份并自愈。
6. **移动端视口适配**：以 `window.visualViewport.height` 唯一驱动 `--app-height`，配合 `viewport-fit=cover` 与 `env(safe-area-inset-*)`，避免 iOS 上对 `100dvh` 二次扣减导致输入区塌陷。
