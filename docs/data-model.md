# 数据模型

> 存储：冷热分离——轻量配置与角色元数据存 `localStorage`（主命名空间 `tavo-web:v1`，异常自愈留存最多 3 份 `tavo-web:v1:backup-*`）；`conversations`、`sessions` 与 Base64 头像存 `IndexedDB`（`tavo-web-db`），启动时由 `state.hydrate()` 自动水合并兼容老数据迁移。读写由 `js/storage.js`、`js/idb.js` 与 `js/state.js` 协同管理。

## 1. 顶层结构

```js
{
  version: 1,
  activeCharacterId: "chr_xxx" | null,
  settings: Settings,
  rules: [ Rule ],               // 通用设定：规则片段模板
  presets: [ Preset ],           // 对话预设列表（含 4 套内置 + 用户自建/导入）
  activePresetId: "preset_default" | null,
  worldBooks: [ WorldEntry ],    // 通用设定：世界书条目模板
  protagonist: Protagonist,      // 通用设定：主角档案模板
  appearanceTags: [ string ],    // 跨角色共用的自定义外貌标签（上限 40 条）
  memory: { enabled, content },  // 通用设定：长期记忆模板
  usage: UsageStats,             // API 真实返回的 token 用量统计
  meta: { edits, exportedAt },   // 规则/预设改动计数（>=3 时提醒导出配置）
  characters: [ Character ],
  conversations: { [characterId]: [ Message ] }
}
```

## 2. Settings（设置项）

| 字段 | 默认值 | 范围 / 说明 |
|---|---|---|
| `baseURL` | `"https://api.deepseek.com"` | OpenAI 兼容根地址 |
| `apiKey` | `""` | 仅存本机浏览器，备份默认脱敏 |
| `model` | `"deepseek-chat"` | 请求模型名 |
| `temperature` | `1.05` | `0–5` |
| `topP` | `1` | `0–1` |
| `maxTokens` | `0` | `0–32000`（0 = 不限制） |
| `historyTurns` | `30` | `0–200` 轮（1 轮 = 用户+助手；0 时回落 `contextLimit`） |
| `contextLimit` | `20` | `1–500` 条（仅 `historyTurns === 0` 时生效） |
| `historyCharLimit` | `0` | `0–200000` 字符（0 = 不限制，至少保留最近 1 条） |
| `worldEntryLimit` | `3` | `0–50` 条（0 = 不限制，常驻优先） |
| `promptCharLimit` | `0` | `0–100000` 字符（0 = 不限制，仅裁剪可预算块） |
| `usagePreset` | `"balanced"` | `'economy' \| 'balanced' \| 'full' \| 'custom'` |
| `autoSummary` | `true` | 超出历史窗口时静默压缩最旧若干轮入长期记忆 |
| `summaryTurns` | `10` | 每次归档轮数（代码中钳位 `2–30`） |
| `cacheFirst` | `false` | 缓存优先分层：将长期记忆与触发世界书移至历史之后 |
| `stream` | `true` | 是否开启 SSE 流式输出 |
| `includeUsage` | `true` | 流式是否携带 `stream_options.include_usage` |
| `chatBackground` | `true` | 是否将角色上传图片作为聊天背景 |
| `systemPrefix` / `systemSuffix` | `""` | 全局前后缀 |

## 3. Character 与 CharacterScope

```js
// Character
{
  id: "chr_xxx",
  name: "岚",
  description: "夜班图书管理员",
  systemPrompt: "你是岚……",
  greeting: "这么晚了，还在找书吗？",
  alternateGreetings: [ "……" ],     // 可选：V2/V3 备用开场白，生成首条消息时挂入 variants
  color: "#E0B872",
  avatar: "data:image/webp;base64,...", // 本地压缩 ≤25KB，不入 API
  sessions: [                          // 对话记录归档，最多 10 段（最新在前）
    { id, title, createdAt, messages: [ Message ] }
  ],
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  scoped: CharacterScope | undefined
}

// CharacterScope（存在即独立，不存在则读取顶层通用设定）
{
  rules: [ Rule ],
  worldBooks: [ WorldEntry ],
  protagonist: Protagonist,
  memory: { enabled, content },
  forkedAt: 1700000000000
}
```

- `addCharacter()` 会立即从通用设定深拷贝一份 `scoped`；老数据无 `scoped` 时自动回落到顶层通用设定，零迁移成本。
- 页面展示与编辑由 `viewScope()` / `editingScope()` 决定；发送请求与估算只认 `scopeOf(activeCharacterId)`。

## 4. Rule、Preset、WorldEntry、Protagonist

- **Rule**：`{ id, name, content, position, depth, scope, boundCharacterIds, builtin, rev, enabled }`
  - `position`：`'after_char_desc' | 'before_main_prompt' | 'chat_history_bottom'`；`depth`：`0–20`（表单滑块 `0–6`）。
  - `scope`：`'global' | 'character'`；选中 `'character'` 但未勾选角色时自动回落为 `'global'`。
- **Preset**：`{ id, name, description, mainPrompt, blocks, postHistory, builtin, isDefault }`
  - `blocks` 默认含 15 项（13 个内容/标记块 + `rulesDefault` / `rulesDepth` 两个规则注入槽），支持导入 SillyTavern 时追加自定义块。
- **WorldEntry**：`{ id, name, content, keys, constant, builtin, enabled }`
- **Protagonist**：`{ enabled, name, title, gender, personality, background, relationship, notes, avatar, appearance }`

## 5. Message 与 UsageStats

```js
// Message
{
  id: "msg_xxx",
  role: "user" | "assistant",
  content: "……",              // 始终等于当前选中版本（保留 {{char}}/{{user}} 原文，渲染与上送时同步展开）
  status: "done" | "streaming" | "stopped" | "error",
  isGreeting?: boolean,       // 首条开场白标记（隐藏 Reroll；用户开聊后锁定多开场白切换）
  createdAt: 1700000000000,
  variants?: [ string ],      // Reroll 多版本或 alternateGreetings 列表
  variantIndex?: number       // 当前选中版本索引
}

// UsageStats（API 真实返回的 usage）
{
  requests: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  cacheHitTokens: 0,
  cacheMissTokens: 0,
  days: { "YYYY-MM-DD": { requests, promptTokens, completionTokens, totalTokens, cacheHitTokens, cacheMissTokens } },
  recent: [ /* 最近 20 条请求明细 */ ],
  updatedAt: 0
}
```

- `role: "system"` 不持久化到会话消息数组中，每次请求由 `api.js` 按当前预设块与规则动态拼装。
- 流式过程中 `patchMessage(..., { persist: false })` 仅更新内存，生成结束/中止/出错时按 `characterId` 异步增量写入 IndexedDB，不触碰 `localStorage` 整库序列化。
