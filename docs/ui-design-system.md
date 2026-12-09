# UI 设计规范

> 方向来源：Tavo 自带 Arcana 主题（深色沉浸）+ unslop 设计纪律。
> 目标：一个"安静的深夜对话空间"——chrome 退到背景，内容与角色是唯一的主角。

## 方向（Direction）

- **Product**：纯本地运行的 AI 角色对话工具，让人与自建角色持续交谈，并管理多角色、预设与世界书
- **Character**：克制、沉浸、夜读感（restrained, after-dark, literary）
- **World**：深夜书桌上的一束暖光——深色墨面、纸张质感、文字发光
- **Signature**：角色消息气泡左侧 2px 细竖线色条（当前说话角色标识色）；正文三色区分叙述、台词与心理

## 色彩规范（Neutral Ramp + 语义色）

| 用途 | 值 | 说明 |
|---|---|---|
| 页面背景 `--bg` | `#0e1014` | 暖炭黑基底 |
| 表面 `--surface` / `--surface-glass` | `#161920` / `rgba(22,25,32,.8)` | 卡片、侧栏与毛玻璃面板 |
| 表面 elevated `--surface-raised` | `#1e222b` | 弹层、抽屉、用户胶囊 |
| 悬停 `--surface-hover` | `#262b36` | 交互反馈 |
| 边框 `--border` / `--border-strong` | `rgba(255,255,255,.08)` / `.14` | 发丝线边框 |
| 主文字 `--text-primary` | `#e4e6eb` | 正文、标题 |
| 次文字 `--text-secondary` | `#a6adb9` | 副文本、按钮文字 |
| 弱文字 `--text-muted` | `#8a919e` | meta、时间、帮助文案 |
| 强调色 `--accent` / `--accent-text` | `#e0b872` / `#e8b86d` | 暖琥珀，主按钮与选中态 |
| 语义-错误 `--error` | `#d98a7a` | 收敛暖红 |
| 语义-成功 `--success` | `#7fb08a` | 收敛灰绿 |
| 正文-台词 `.rp-quote` | `var(--rp-quote)` (`#e8b86d`) | `「台词」` 暖琥珀 |
| 正文-心理 `.rp-inner` | `var(--rp-inner)` (`#7da6d8`) | `（心理）` 冷雾蓝 |
| 正文-动作/场景 `.rp-action` | `var(--rp-action)` (`#8fb39b`) | 角色叙述与 `*动作*` 灰鼠尾草绿 |

**禁止**：紫蓝渐变、发光阴影、渐变文字、高饱和彩色背景大色块、emoji 当图标。

## 间距与字体

- **4px 网格**：页面边缘 16px（手机）/ 24px（桌面）；卡片内边距 16px–20px。
- **字体栈**：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`。
- **字号**：桌面正文 `15px`（行高 `1.78`）、移动端对话正文 `16px`、标题 `17px / 500`、页面主标题 `22px / 500`、meta `12px`。移动端输入控件统一 `16px`，防止 iOS Safari 聚焦自动放大。
- **数字**：统计与时间戳启用 `font-variant-numeric: tabular-nums`。

## 图标、圆角与层级

- 统一使用 `js/icons.js` 内联 SVG 线性图标（`18px` / 描边 `1.5px`），禁止 emoji 当图标；未配图头像使用「首字 + 角色标识色」。
- 圆角：按钮 `8px`、输入区 `12px`、卡片 `14px`、弹层 `18px`。
- 焦点环：全局 `:focus-visible` 为 `2px solid var(--accent)`；输入框本身免除内圈焦点环，由 `.composer:focus-within` 统一呈现。
- 浮层层级：`#confirm-modal` 置顶（`z-index: 130`），Context 预览 `#prompt-preview`（`140`），轻提示 `#toast`（`200`）。

## 聊天背景与动效

- **聊天背景（`.chat-bg`）**：使用角色头像 `cover` + `blur(1.5px)` + 双层暗色线性/径向遮罩，保证「隐约可见轮廓但不抢正文」。
- **动效**：入场 `150ms` 淡入上移 `4px`（局部替换节点加 `.no-anim` 避免二次闪烁）；抽屉/遮罩 `200ms`；按钮按压 `scale(0.98/.96)`；统一 `--ease: cubic-bezier(.2,.8,.2,1)`；支持 `prefers-reduced-motion: reduce`。

## 布局与响应式

- **手机（`<720px` / `<768px`）**：单栏 + 底部 5 项 `tabbar`（`56px + env(safe-area-inset-bottom)`）；应用高度唯一由 `--app-height`（`visualViewport.height`）驱动；键盘弹起（`body.kb-open`）自动隐藏底部 `tabbar`；`<768px` 非告警类弹层改为底部抽屉（`85dvh` + 顶部指示条）；触控图标/手柄/开关通过扩展点击热区达到 `44×44px` 并启用 `touch-action: manipulation`。
- **桌面（`≥720px`）**：固定 `264px` 左侧栏 + 右侧主工作区；消息区最大 `760px`、设置表单 `640px`、角色/世界页 `1120px`、规则工作台 `1240px`（`<1080px` 自动降为双 Tab）。
