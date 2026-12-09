// macros.js — 零依赖的 {{char}} / {{user}} 宏替换与轻量世界书关键词递归匹配

/**
 * 统一替换文本中的 {{char}} 与 {{user}} 宏（单次正则，兼容大小写与空白）。
 * 不修改原始文本对象，保证世界书改名后所见即所发。
 * @param {string} text
 * @param {{ char?: string, user?: string }} ctx
 * @returns {string}
 */
export function applyMacros(text, ctx = {}) {
  if (typeof text !== 'string') return text == null ? '' : String(text);
  if (!text.includes('{{')) return text;

  const charName = String(ctx.char || '').trim() || '角色';
  const userName = String(ctx.user || '').trim() || '你';

  return text.replace(/\{\{\s*(char|user)\s*\}\}/gi, (_, key) => (
    key.toLowerCase() === 'char' ? charName : userName
  ));
}

/**
 * 解析单条世界书的触发关键词（支持宏替换 + 防未设主角时「你」误触发）。
 * @param {string} rawKeys
 * @param {{ char?: string, user?: string, hasCustomUser?: boolean }} ctx
 * @returns {string[]}
 */
export function resolveTriggerKeys(rawKeys, ctx = {}) {
  if (!rawKeys) return [];
  return String(rawKeys)
    .split(/[,，|、\n]+/)
    .map(k => k.trim())
    .filter(Boolean)
    .map((k) => {
      if (/\{\{\s*user\s*\}\}/i.test(k) && !ctx.hasCustomUser) return '';
      return applyMacros(k, ctx).trim().toLowerCase();
    })
    .filter(Boolean);
}

/**
 * 筛选本次需要注入的世界书条目：常驻优先 + 按层迭代轻量递归扫描（默认 maxDepth = 2）。
 * @param {Array} worldBooks
 * @param {Array} recentMessages
 * @param {{ char?: string, user?: string, hasCustomUser?: boolean }} ctx
 * @param {number} limit
 * @param {number} maxDepth
 * @returns {{ selected: Array, depthById: Map<string, number> }}
 */
export function selectWorldEntriesWithContext(worldBooks = [], recentMessages = [], ctx = {}, limit = 0, maxDepth = 2) {
  const maxEntries = Math.max(0, Number(limit) || 0);
  const enabled = (Array.isArray(worldBooks) ? worldBooks : []).filter(e => e && e.enabled && e.content?.trim());

  const selected = [];
  const visitedIds = new Set();
  const depthById = new Map();

  const pushEntry = (entry, depth) => {
    const key = entry.id || `${entry.name}::${entry.content}`;
    if (visitedIds.has(key)) return false;
    visitedIds.add(key);
    selected.push(entry);
    depthById.set(entry.id, depth);
    return maxEntries > 0 && selected.length >= maxEntries;
  };

  // 1. 常驻条目优先入队
  for (const entry of enabled) {
    if (entry.constant && pushEntry(entry, -1)) {
      return { selected, depthById };
    }
  }

  const candidates = enabled
    .filter(e => !e.constant)
    .map(entry => ({ entry, keys: resolveTriggerKeys(entry.keys, ctx) }))
    .filter(item => item.keys.length > 0);

  if (!candidates.length) return { selected, depthById };

  // 2. 第 0 层扫描文本：仅来自最近历史 + 本次输入
  let frontierText = (Array.isArray(recentMessages) ? recentMessages : [])
    .map(m => applyMacros(typeof m === 'string' ? m : (m?.content || ''), ctx))
    .join('\n')
    .toLowerCase();

  // 3. 广度优先按层迭代，杜绝环形依赖死循环
  for (let depth = 0; depth <= maxDepth; depth++) {
    if (!frontierText) break;
    const newlyTriggered = [];

    for (const { entry, keys } of candidates) {
      const uid = entry.id || `${entry.name}::${entry.content}`;
      if (visitedIds.has(uid)) continue;
      if (keys.some(k => frontierText.includes(k))) {
        newlyTriggered.push(entry);
        if (pushEntry(entry, depth)) return { selected, depthById };
      }
    }

    if (!newlyTriggered.length) break;
    frontierText = newlyTriggered
      .map(e => applyMacros(e.content || '', ctx))
      .join('\n')
      .toLowerCase();
  }

  return { selected, depthById };
}
