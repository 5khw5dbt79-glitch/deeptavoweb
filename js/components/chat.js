// chat.js — 聊天页
import { ICONS } from '../icons.js';
import * as state from '../state.js';
import { streamChat, summarizeHistory, historyLimit, APIError } from '../api.js';
import { applyMacros } from '../macros.js';
import { isUsableAvatar } from '../avatar.js';
import { navigate } from '../router.js';
import { initWriting, syncWritingControls, hideSuggestionTray, toggleWriting, fetchAndShowSuggestions } from './writing.js';
export { hideSuggestionTray };

let abortController = null;
let confirmFn = null;
const PAGE_SIZE = 50;
const PAGE_STEP = 40;
let visibleLimit = PAGE_SIZE;
let editingMessageId = null;
let lastCharScopeId = null;
let lastMacroKey = '';

// 切换角色时保留各自尚未发出的草稿，仅存在本次页面内。
const drafts = new Map();

export function resetVisibleLimit(charId = state.getState().activeCharacterId) {
  if (charId === lastCharScopeId) return;
  const input = $('#composer-input');
  if (lastCharScopeId && input.value) drafts.set(lastCharScopeId, input.value);
  const ids = new Set(state.getState().characters.map(c => c.id));
  for (const id of drafts.keys()) if (!ids.has(id)) drafts.delete(id);
  input.value = drafts.get(charId) || '';
  drafts.delete(charId);
  autoGrow();
  lastCharScopeId = charId;
  visibleLimit = PAGE_SIZE;
  editingMessageId = null;
  hideSuggestionTray();
}

const $ = (sel) => document.querySelector(sel);

function escapeHTML(str = '') {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * 角色扮演排版高亮：
 * - 「台词」暖琥珀
 * - （心理）冷蓝
 * - 其余叙述（动作 / 环境 / 场景）统一灰绿，*星号*包裹的动作也归到这一类
 * 先按三类切分再逐段转义，避免 HTML 标签被二次处理。
 */
const RP_TOKEN = /“[^”\n]*”|「[^」\n]*」|（[^）\n]*）|\*[^*\n]*[\u4e00-\u9fff][^*\n]*\*/g;

/**
 * @param {string} text
 * @param {boolean} narrator 角色回复：未加括号的叙述即动作/环境，统一着绿；
 *                           玩家输入：普通文字保持默认色，只有 *星号* 标记的动作着绿
 */
function formatRich(text = '', narrator = true) {
  const raw = String(text || '');
  if (!raw) return '';
  const out = [];
  let last = 0;
  const pushPlain = (slice) => {
    if (!slice) return;
    out.push(narrator ? `<span class="rp-action">${escapeHTML(slice)}</span>` : escapeHTML(slice));
  };
  for (const m of raw.matchAll(RP_TOKEN)) {
    pushPlain(raw.slice(last, m.index));
    const seg = m[0];
    if (seg.startsWith('「') || seg.startsWith('“')) out.push(`<span class="rp-quote">${escapeHTML(seg)}</span>`);
    else if (seg.startsWith('（')) out.push(`<span class="rp-inner">${escapeHTML(seg)}</span>`);
    else out.push(`<span class="rp-action">${escapeHTML(seg.slice(1, -1))}</span>`);
    last = m.index + seg.length;
  }
  pushPlain(raw.slice(last));
  return out.join('');
}

function fmtDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} `
    + `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('is-error', !!isError);
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; el.classList.remove('is-error'); }, isError ? 3400 : 2600);
}

export function setStatus(kind, text) {
  const el = $('#connection-status');
  el.dataset.state = kind;
  el.title = text;
  el.querySelector('.status-text').textContent = text;
}

/** 主角头像（本地 dataURL），没有就用「你」字 */
function userAvatarHTML(char) {
  const p = state.scopeOf(char?.id || state.activeCharacterId).protagonist || {};
  if (isUsableAvatar(p.avatar)) {
    return `<div class="message-avatar user has-image"><img src="${p.avatar}" alt=""></div>`;
  }
  return '<div class="message-avatar user">你</div>';
}

// 所有消息共用一个操作面板，避免长对话重复渲染整套按钮。
export function openMessageActions(trigger, id) {
  const panel = $('#message-actions');
  for (const button of panel.querySelectorAll('[data-action]')) button.dataset.id = id;
  const rect = trigger.getBoundingClientRect();
  panel.showModal();
  const width = document.documentElement.clientWidth;
  const height = document.documentElement.clientHeight;
  const left = Math.max(8, Math.min(rect.left, width - panel.offsetWidth - 8));
  const top = rect.bottom + panel.offsetHeight + 12 <= height
    ? rect.bottom + 4 : Math.max(8, rect.top - panel.offsetHeight - 4);
  panel.style.left = left + 'px';
  panel.style.top = top + 'px';
  panel.style.transformOrigin = `${rect.left + rect.width / 2 - left}px ${top < rect.top ? 'bottom' : 'top'}`;
}

function variantTools(msg, index = 0, totalMessages = 1) {
  if (msg.status === 'streaming') return '';
  if (msg.status === 'error') {
    return `
      <div class="message-tools">
        <button class="icon-btn xs" data-action="delete-msg" data-id="${msg.id}" title="删除这条消息" aria-label="删除这条消息"><span class="icon">${ICONS.trash}</span></button>
      </div>`;
  }
  const isAssistant = msg.role === 'assistant';
  const isFirstGreeting = Boolean(msg.isGreeting || (index === 0 && isAssistant));
  const total = msg.variants?.length || 0;
  const idx = (msg.variantIndex ?? 0) + 1;
  // 开场白不提供 ⟳ 重生成；用户开始对话后锁定开场白切换，防止上下文割裂
  const showReroll = isAssistant && !isFirstGreeting;
  const canContinue = showReroll && msg.content?.trim();
  const showVariantNav = isAssistant && total > 1 && (!isFirstGreeting || totalMessages <= 1);
  if (!showVariantNav && !showReroll) return '';
  return `
    <div class="message-tools">
      ${canContinue ? `<button class="continue-btn" data-action="continue-msg" data-id="${msg.id}" title="续写并保留原版"><span class="icon">${ICONS.feather}</span>续写</button>` : ''}
      ${showReroll ? `<button class="icon-btn xs" data-action="reroll" data-id="${msg.id}" title="重新生成这条回复" aria-label="重新生成这条回复"><span class="icon">${ICONS.refresh}</span></button>` : ''}
      ${showVariantNav ? `<span class="variant-nav">
        <button class="icon-btn xs" data-action="variant-prev" data-id="${msg.id}" aria-label="上一个版本" ${idx === 1 ? 'disabled' : ''}><span class="icon">${ICONS.left}</span></button>
        <span class="variant-label">${idx} / ${total}</span>
        <button class="icon-btn xs" data-action="variant-next" data-id="${msg.id}" aria-label="下一个版本" ${idx === total ? 'disabled' : ''}><span class="icon">${ICONS.right}</span></button>
      </span>` : ''}
    </div>`;
}

function renderMessage(msg, char, index = 0, totalMessages = 1, macroCtx = null) {
  const isUser = msg.role === 'user';
  const ctx = macroCtx || state.getMacroContext(char?.id, char);
  const author = isUser ? ctx.user : (char?.name || '角色');
  const color = isUser ? '#3a3a40' : (char?.color || '#E0B872');
  let cls = `message ${msg.role}`;
  if (msg.status === 'error') cls += ' error';
  const isEditing = editingMessageId === msg.id;
  const statusLine = msg.status === 'stopped' ? '<div class="message-status">已停止</div>'
    : msg.status === 'error' ? `<div class="message-status"><button class="link-btn" data-action="retry" data-id="${msg.id}">重试</button></div>` : '';
  const textCls = msg.status === 'streaming' ? 'message-text streaming' : 'message-text';
  const charHasImage = !isUser && isUsableAvatar(char?.avatar);
  const avatar = isUser
    ? userAvatarHTML(char)
    : `<div class="message-avatar ${charHasImage ? 'has-image' : ''}" style="background:${color}">${charHasImage
      ? `<img src="${char.avatar}" alt="">`
      : escapeHTML(author.slice(0, 1))}</div>`;
  const more = isEditing || ['error', 'streaming'].includes(msg.status) ? '' :
    `<button type="button" class="icon-btn msg-more" data-action="more-msg" data-id="${msg.id}" aria-label="更多消息操作" aria-haspopup="dialog" aria-controls="message-actions" title="更多消息操作"><span class="icon">${ICONS.more}</span></button>`;
  const displayContent = applyMacros(msg.content || '', ctx);
  const bodyContent = isEditing
    ? `<div class="msg-editor">
        <textarea class="form-textarea msg-edit-input" rows="4" data-edit-id="${msg.id}" aria-label="编辑消息内容">${escapeHTML(msg.content || '')}</textarea>
        <div class="msg-edit-actions">
          <button type="button" class="secondary-btn sm-btn" data-action="cancel-edit-msg" data-id="${msg.id}">取消</button>
          <button type="button" class="primary-btn sm-btn" data-action="save-edit-msg" data-id="${msg.id}">保存</button>
        </div>
      </div>`
    : `<div class="${textCls}">${formatRich(displayContent, !isUser)}</div>${statusLine}${variantTools(msg, index, totalMessages)}`;
  return `
    <div class="${cls}" data-msg-id="${msg.id}" style="--msg-color:${color}">
      ${avatar}
      <div class="message-body">
        <div class="message-meta"><span class="message-author">${escapeHTML(author)}</span><span class="message-time">${fmtTime(msg.createdAt)}</span>${more}</div>
        ${bodyContent}
      </div>
    </div>`;
}

function scrollToBottom(force = false, instant = false) {
  const box = $('#messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  if (force || nearBottom) {
    if (instant) box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
    else box.scrollTop = box.scrollHeight;
  }
  updateScrollBtn();
}

function updateScrollBtn() {
  const box = $('#messages');
  const show = box.scrollHeight - box.scrollTop - box.clientHeight > 160;
  $('#scroll-bottom-btn').classList.toggle('show', show);
}

/** 聊天背景：当前角色上传的图片 + 暗色遮罩；没图或关掉开关就清空 */
function applyChatBackground(char) {
  const bg = $('#chat-bg');
  if (!bg) return;
  const enabled = state.getState().settings.chatBackground !== false;
  const url = enabled && isUsableAvatar(char?.avatar) ? char.avatar : '';
  if (url) {
    bg.style.backgroundImage = `url("${url}")`;
    bg.classList.add('is-on');
  } else {
    bg.classList.remove('is-on');
    bg.style.backgroundImage = '';
  }
}

/** 设置页改了「聊天背景」开关后，聊天页即时生效（不重排消息） */
export function refreshChatBackground() {
  applyChatBackground(state.activeCharacter());
}

export function renderChat() {
  const s = state.getState();
  const char = state.activeCharacter();
  const msgs = state.activeMessages();

  resetVisibleLimit(char?.id || null);
  hideSuggestionTray();
  applyChatBackground(char);
  const connection = $('#connection-status').dataset.state;
  if (!abortController && !s.settings.apiKey.trim()) setStatus('idle', '未配置');
  else if (!abortController && connection === 'idle') setStatus('ready', '已配置');

  const portrait = $('#chat-character-avatar');
  portrait.hidden = !isUsableAvatar(char?.avatar);
  if (portrait.hidden) portrait.removeAttribute('src');
  else if (portrait.getAttribute('src') !== char.avatar) portrait.src = char.avatar;
  $('#chat-character-name').textContent = char ? char.name : '未选择角色';
  $('#chat-character-desc').textContent = char ? state.expandMacros(char.description, char).trim().split('\n')[0] : '';
  $('#chat-model-name').textContent = char ? (s.settings.model || 'deepseek-chat') : '未配置模型';

  const box = $('#messages');
  if (!char) {
    lastMacroKey = '';
    box.innerHTML = `
      <div class="empty-state">
        <div class="empty-mark"><span class="icon">${ICONS.moon}</span></div>
        <div class="empty-title">还没有角色</div>
        <div class="empty-desc">为角色写下性格和开场白，或导入已有的角色卡。</div>
        <div class="chat-start">
          <button class="primary-btn" data-action="goto-characters"><span class="icon">${ICONS.users}</span>前往角色页</button>
          <button class="secondary-btn" data-action="import-character"><span class="icon">${ICONS.upload}</span>导入角色卡</button>
        </div>
      </div>`;
  } else if (msgs.length === 0) {
    const macroCtx = state.getMacroContext(char.id, char);
    lastMacroKey = `${char.id}|${macroCtx.char}|${macroCtx.user}`;
    box.innerHTML = `
      <div class="empty-state">
        <div class="empty-mark" style="color:${char.color}"><span class="icon">${ICONS.chat}</span></div>
        <div class="empty-title">与 ${escapeHTML(char.name)} 的对话</div>
        <div class="empty-desc">${escapeHTML(applyMacros(char.description || char.systemPrompt, macroCtx))}</div>
        <div class="empty-desc">写下第一句话，或用「帮写」构思开场。</div>
      </div>`;
  } else {
    const macroCtx = state.getMacroContext(char.id, char);
    lastMacroKey = `${char.id}|${macroCtx.char}|${macroCtx.user}`;
    const hiddenCount = Math.max(0, msgs.length - visibleLimit);
    const shown = hiddenCount > 0 ? msgs.slice(-visibleLimit) : msgs;
    const moreBtn = hiddenCount > 0
      ? `<div class="load-more-wrap"><button type="button" class="secondary-btn sm-btn" data-action="load-more-messages">加载更早消息（还有 ${hiddenCount} 条）</button></div>`
      : '';
    box.innerHTML = `<div class="messages-inner">${moreBtn}${shown.map((m, i) => renderMessage(m, char, hiddenCount + i, msgs.length, macroCtx)).join('')}</div>`;
  }
  $('#composer-input').disabled = !char;
  $('#send-btn').disabled = !char;
  $('.composer-wrap').hidden = !char;
  syncWritingControls(!!abortController);
  autoGrow();
  requestAnimationFrame(() => scrollToBottom(true, true));
}

/** 切回对话页或更改主角名后，按需原地刷新包含 {{char}}/{{user}} 的已渲染气泡 */
export function syncChatMacrosIfNeeded() {
  const char = state.activeCharacter();
  if (!char) return;
  const ctx = state.getMacroContext(char.id, char);
  const currentKey = `${char.id}|${ctx.char}|${ctx.user}`;
  if (currentKey === lastMacroKey) return;
  lastMacroKey = currentKey;

  const container = $('#messages');
  if (!container) return;
  for (const msg of state.activeMessages()) {
    if (!msg.content || !msg.content.includes('{{')) continue;
    const textEl = container.querySelector(`.message[data-msg-id="${msg.id}"] .message-text`);
    if (!textEl) continue;
    textEl.innerHTML = formatRich(applyMacros(msg.content, ctx), msg.role !== 'user');
  }
}

function autoGrow() {
  const ta = $('#composer-input');
  ta.style.height = 'auto';
  // scrollHeight 在个别浏览器里会返回 0（尤其是刚清空时），兜一个最小行高，
  // 否则 textarea 会被压成 0px，看起来像「输入框消失」
  const rawH = ta.scrollHeight || 0;
  const next = Math.max(24, Math.min(rawH, 120));
  ta.style.height = `${next}px`;
  ta.style.overflowY = rawH > 120 ? 'auto' : 'hidden';
}

/** 局部更新一条消息的正文（流式 / 切换版本都走这里，不整页重渲染） */
function paintMessageText(id, text, streaming = false, isUser = false) {
  const el = document.querySelector(`.message[data-msg-id="${id}"] .message-text`);
  if (!el) return;
  const char = state.activeCharacter();
  const resolved = applyMacros(text, state.getMacroContext(char?.id, char));
  el.innerHTML = formatRich(resolved, !isUser);
  el.classList.toggle('streaming', !!streaming);
}

/** 局部替换单条消息 DOM（生成结束 / 失败 / 中止 / 重试开始时复用已有列表，避免整页重绘） */
function refreshMessageNode(messageId, char) {
  const msgs = state.activeMessages();
  const idx = msgs.findIndex(m => m.id === messageId);
  const msg = idx >= 0 ? msgs[idx] : null;
  const el = document.querySelector(`.message[data-msg-id="${messageId}"]`);
  if (char.id !== state.activeCharacter()?.id) return;
  if (!msg || !el) {
    renderChat();
    return;
  }
  el.outerHTML = renderMessage(msg, char, idx, msgs.length);
}

/** 增量追加消息节点；若当前处于空态则走 renderChat 切换到消息列表 */
function appendMessageNodes(list, char) {
  const inner = $('#messages .messages-inner');
  const msgs = state.activeMessages();
  const baseIdx = Math.max(0, msgs.length - list.length);
  if (inner) {
    inner.insertAdjacentHTML('beforeend', list.map((m, i) => renderMessage(m, char, baseIdx + i, msgs.length)).join(''));
  } else {
    renderChat();
  }
  // 仅新发的这一轮入场。载入旧消息、流式更新和切换角色都不会逐条重播。
  for (const message of list) {
    const node = document.querySelector(`.message[data-msg-id="${message.id}"]`);
    node?.classList.add('is-new');
  }
  // 用户刚发送第一轮后锁定多开场白切换，防止中途切换撕裂上下文
  if (baseIdx === 1 && msgs[0]?.variants?.length > 1 && (msgs[0].isGreeting || msgs[0].role === 'assistant')) {
    refreshMessageNode(msgs[0].id, char);
  }
  scrollToBottom(true, true);
}

/**
 * 早期剧情归档：历史超过窗口时，把最旧的若干轮压成长期记忆快照并剔除原文。
 * 失败不阻塞本次发送：宁可多带一点历史，也不能让对话发不出去。
 */
async function archiveIfNeeded(char, settings) {
  if (settings.autoSummary === false) return null;
  const msgs = state.activeMessages();
  const limit = historyLimit(settings);
  const turns = Math.max(2, Math.min(30, Number(settings.summaryTurns) || 10));
  const batchSize = turns * 2;
  // 超出窗口才归档：一次只归档最旧的一批，剩余历史仍在窗口内
  if (msgs.length <= limit) return null;

  let start = 0;
  while (start < msgs.length && msgs[start].role !== 'user') start += 1;
  const batch = msgs.slice(start, start + batchSize);
  if (batch.length < 4) return null;

  const scope = state.scopeOf(char.id);
  setStatus('busy', '归档早期剧情');
  try {
    const result = await summarizeHistory({
      settings,
      memory: scope.memory?.content || '',
      messages: batch,
    });
    if (state.getState().conversations[char.id] !== msgs) return null;
    state.setScopeMemory(char.id, result.text);
    state.dropMessages(char.id, start + batch.length);
    toast(`已把最早 ${batch.length} 条对话归档进长期记忆`);
    return { archived: batch.length, usage: result.usage };
  } catch (err) {
    console.warn('[chat] 归档失败，继续使用完整历史', err);
    if (err instanceof APIError && err.kind === 'no_key') return null;
    toast('早期剧情归档失败，本次仍携带完整历史');
    return null;
  } finally {
    setStatus('ready', '已连接');
  }
}

const STREAM_SAVE_INTERVAL_MS = 1500;

/** 共用的流式请求执行器（发送 / 重试 / 重新生成共用同一套流程与中止管理） */
async function runChatCompletion({ char, messageId, history, userInput, continueFrom = '', busyLabel, onAbort, onError }) {
  const s = state.getState();
  const msgBox = $('#messages');
  msgBox?.classList.add('is-streaming');
  setStatus('busy', busyLabel);
  abortController = new AbortController();
  updateSendButton();

  // 接口每次回调的是累计正文，续写时只拼一次原版。
  const combine = (text) => continueFrom ? continueFrom + '\n\n' + text.trimStart() : text;
  let rafId = 0;
  let pendingText = null;
  let lastSavedAt = Date.now();
  const cancelPendingPaint = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    pendingText = null;
  };

  try {
    const full = await streamChat({
      settings: s.settings,
      character: char,
      rulesText: state.activeRuleBuckets(char.id),
      worldText: state.activeWorldText(history, userInput, s.settings.worldEntryLimit, char.id).text,
      presetText: state.activePresetText(char),
      plan: state.buildPresetPlan(char, history, userInput, s.settings),
      history,
      userInput,
      userName: state.scopeOf(char.id).protagonist?.name?.trim() || '',
      continueFrom,
      signal: abortController.signal,
      onUsage: (usage) => state.recordUsage(usage, {
        characterId: char.id,
        characterName: char.name,
        model: s.settings.model,
      }),
      onDelta: (generated) => {
        const fullText = combine(generated);
        const now = Date.now();
        const shouldSave = now - lastSavedAt >= STREAM_SAVE_INTERVAL_MS;
        if (shouldSave) lastSavedAt = now;
        // 流式期间内存即时更新、按间隔节流写 localStorage，UI 合并到下一帧渲染
        state.patchMessage(char.id, messageId, { content: fullText }, { persist: shouldSave });
        pendingText = fullText;
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            if (pendingText === null) return;
            paintMessageText(messageId, pendingText, true);
            scrollToBottom(false, true);
          });
        }
      },
    });
    cancelPendingPaint();
    state.addMessageVariant(char.id, messageId, combine(full));
    setStatus('ready', '已连接');
    refreshMessageNode(messageId, char);
    scrollToBottom(false, true);
  } catch (err) {
    cancelPendingPaint();
    if (err.name === 'AbortError') {
      const partial = state.getState().conversations[char.id]?.find(m => m.id === messageId)?.content || '';
      onAbort?.(partial);
    } else {
      onError?.(err);
    }
    refreshMessageNode(messageId, char);
    scrollToBottom(false, true);
  } finally {
    cancelPendingPaint();
    msgBox?.classList.remove('is-streaming');
    abortController = null;
    updateSendButton();
  }
}

export async function sendMessage() {
  if (abortController) return; // 生成中，按钮为停止
  const input = $('#composer-input');
  const text = input.value.trim();
  if (!text) return;
  const s = state.getState();
  const char = state.activeCharacter();
  if (!char) return;

  if (!s.settings.apiKey.trim()) {
    toast('请先配置 API Key');
    navigate('settings');
    return;
  }

  input.value = '';
  autoGrow();
  hideSuggestionTray();

  // 先归档（可能调用一次低温摘要请求），再取历史快照
  await archiveIfNeeded(char, s.settings);

  // 必须是快照：appendMessage 会修改 conversations 里的同一个数组，
  // 若直接传引用，本次输入会被重复塞进 history（等于同一句话发两次）
  const history = [...(s.conversations[char.id] || [])];
  const userMsg = state.appendMessage(char.id, { role: 'user', content: text });
  const placeholder = state.appendMessage(char.id, { role: 'assistant', content: '', status: 'streaming' });
  if (char.id === state.activeCharacter()?.id) appendMessageNodes([userMsg, placeholder], char);

  await runChatCompletion({
    char,
    messageId: placeholder.id,
    history,
    userInput: text,
    busyLabel: '生成中',
    onAbort: (partial) => {
      if (partial.trim()) state.addMessageVariant(char.id, placeholder.id, partial);
      else state.patchMessage(char.id, placeholder.id, { status: 'stopped' });
      paintMessageText(placeholder.id, partial, false);
      toast('已停止生成');
      setStatus('ready', '已连接');
    },
    onError: (err) => {
      const msg = err instanceof APIError ? err.message : '发送失败';
      state.patchMessage(char.id, placeholder.id, { content: msg, status: 'error' });
      paintMessageText(placeholder.id, msg, false);
      const el = document.querySelector(`.message[data-msg-id="${placeholder.id}"] .message-text`);
      if (el) el.classList.remove('streaming');
      setStatus('error', '请求失败');
    },
  });
}

// ---- 对话记录：新对话（归档当前）/ 恢复 / 删除 ----
function renderSessionList() {
  const host = $('#session-list');
  if (!host) return;
  const list = state.archivedSessions();
  if (!list.length) {
    host.innerHTML = '<p class="form-help session-empty">还没有归档对话。点上面的「开始新对话」，当前这段会自动存到这里。</p>';
    return;
  }
  host.innerHTML = list.map(s => `
    <article class="session-row">
      <div class="session-info">
        <div class="session-title">${escapeHTML(s.title)}</div>
        <div class="session-meta">${fmtDate(s.createdAt)} · ${s.count} 条消息</div>
      </div>
      <div class="session-actions">
        <button class="secondary-btn sm-btn" data-action="restore-session" data-id="${s.id}">恢复</button>
        <button class="icon-btn xs" data-action="delete-session" data-id="${s.id}" aria-label="删除这段对话" title="删除"><span class="icon">${ICONS.trash}</span></button>
      </div>
    </article>`).join('');
}

export function openSessions() {
  if (!state.activeCharacter()) {
    toast('还没有角色');
    return;
  }
  renderSessionList();
  $('#sessions-modal').hidden = false;
}

export function closeSessions() {
  const el = $('#sessions-modal');
  if (el) el.hidden = true;
}

function startNewChat() {
  const char = state.activeCharacter();
  if (!char) return;
  if (abortController) return toast('请先停止生成');
  const count = state.activeMessages().length;
  confirmFn?.(
    '开始新对话',
    count
      ? `当前 ${count} 条消息会归档（最多保留 10 段），角色卡与全部设定不受影响。`
      : '当前对话还没有内容，直接重新开始？',
    () => {
      state.startNewChat(char.id);
      closeSessions();
      renderChat();
      toast('已开始新对话');
    },
    '开始新对话',
  );
}

function restoreSession(id) {
  const char = state.activeCharacter();
  if (!char) return;
  if (abortController) return toast('请先停止生成');
  if (!state.restoreSession(id, char.id)) return;
  closeSessions();
  renderChat();
  toast('已恢复这段对话');
}

function removeSession(id) {
  const char = state.activeCharacter();
  if (!char) return;
  confirmFn?.('删除这段对话', '删除后无法恢复，当前正在进行的对话不受影响。', () => {
    state.deleteSession(id, char.id);
    renderSessionList();
  }, '删除');
}

/** 定位某条助手消息对应的上一条用户输入与前序历史 */
function findTurnContext(messageId) {
  const char = state.activeCharacter();
  if (!char) return null;
  const msgs = state.activeMessages();
  const idx = msgs.findIndex(m => m.id === messageId);
  if (idx < 0 || msgs[idx].role !== 'assistant') return null;
  let userIdx = idx - 1;
  while (userIdx >= 0 && msgs[userIdx].role !== 'user') userIdx -= 1;
  if (userIdx < 0) return null;
  return {
    char,
    msg: msgs[idx],
    userInput: msgs[userIdx].content,
    history: msgs.slice(0, userIdx),
  };
}

/** 失败消息原地重试 */
async function retryMessage(messageId) {
  if (abortController) return;
  const ctx = findTurnContext(messageId);
  if (!ctx) return;
  const s = state.getState();
  if (!s.settings.apiKey.trim()) {
    toast('请先配置 API Key');
    navigate('settings');
    return;
  }

  state.patchMessage(ctx.char.id, messageId, { content: '', status: 'streaming' });
  refreshMessageNode(messageId, ctx.char);

  await runChatCompletion({
    char: ctx.char,
    messageId,
    history: ctx.history,
    userInput: ctx.userInput,
    busyLabel: '重试中',
    onAbort: (partial) => {
      if (partial.trim()) state.addMessageVariant(ctx.char.id, messageId, partial);
      else state.patchMessage(ctx.char.id, messageId, { status: 'stopped' });
      paintMessageText(messageId, partial, false);
      toast('已停止生成');
      setStatus('ready', '已连接');
    },
    onError: (err) => {
      const msg = err instanceof APIError ? err.message : '发送失败';
      state.patchMessage(ctx.char.id, messageId, { content: msg, status: 'error' });
      paintMessageText(messageId, msg, false);
      setStatus('error', '请求失败');
    },
  });
}

function loadMoreMessages() {
  const box = $('#messages');
  const prevBottom = box ? (box.scrollHeight - box.scrollTop) : 0;
  visibleLimit += PAGE_STEP;
  const char = state.activeCharacter();
  const msgs = state.activeMessages();
  if (!char || !box) return;
  const hiddenCount = Math.max(0, msgs.length - visibleLimit);
  const shown = hiddenCount > 0 ? msgs.slice(-visibleLimit) : msgs;
  const moreBtn = hiddenCount > 0
    ? `<div class="load-more-wrap"><button type="button" class="secondary-btn sm-btn" data-action="load-more-messages">加载更早消息（还有 ${hiddenCount} 条）</button></div>`
    : '';
  const macroCtx = state.getMacroContext(char.id, char);
  box.innerHTML = `<div class="messages-inner">${moreBtn}${shown.map((m, i) => renderMessage(m, char, hiddenCount + i, msgs.length, macroCtx)).join('')}</div>`;
  box.scrollTo({ top: Math.max(0, box.scrollHeight - prevBottom), behavior: 'instant' });
}

function startEditMessage(messageId) {
  if (abortController) return;
  const char = state.activeCharacter();
  if (!char) return;
  hideSuggestionTray();
  if (editingMessageId && editingMessageId !== messageId) cancelEditMessage(editingMessageId);
  editingMessageId = messageId;
  refreshMessageNode(messageId, char);
  const ta = document.querySelector(`.msg-edit-input[data-edit-id="${messageId}"]`);
  if (ta) {
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
}

function saveEditMessage(messageId) {
  const char = state.activeCharacter();
  if (!char) return;
  const ta = document.querySelector(`.msg-edit-input[data-edit-id="${messageId}"]`);
  const val = ta?.value?.trim() || '';
  if (!val) {
    toast('消息内容不能为空');
    return;
  }
  editingMessageId = null;
  hideSuggestionTray();
  state.editMessage(char.id, messageId, val);
  refreshMessageNode(messageId, char);
  toast('消息已保存');
}

function cancelEditMessage(messageId) {
  const char = state.activeCharacter();
  editingMessageId = null;
  if (char) refreshMessageNode(messageId, char);
}

function deleteSingleMessage(messageId) {
  if (abortController) return;
  const char = state.activeCharacter();
  if (!char) return;
  confirmFn?.('删除消息', '确定删除这条消息吗？删除后无法恢复。', () => {
    if (editingMessageId === messageId) editingMessageId = null;
    hideSuggestionTray();
    state.removeMessage(char.id, messageId);
    const el = document.querySelector(`.message[data-msg-id="${messageId}"]`);
    const remaining = state.activeMessages();
    if (el && remaining.length > 0) {
      el.remove();
      if (remaining.length === 1 && remaining[0].variants?.length > 1 && (remaining[0].isGreeting || remaining[0].role === 'assistant')) {
        refreshMessageNode(remaining[0].id, char);
      }
    }
    else renderChat();
    toast('已删除消息');
  }, '删除');
}

function forkAtMessage(messageId) {
  if (abortController) return;
  const char = state.activeCharacter();
  if (!char) return;
  confirmFn?.(
    '从此分叉新对话',
    '当前完整对话会自动归档到「对话记录」，并从这条消息开启新的分支。',
    () => {
      editingMessageId = null;
      visibleLimit = PAGE_SIZE;
      state.forkFromMessage(char.id, messageId);
      renderChat();
      toast('已分叉为新对话，原对话已归档');
    },
    '分叉'
  );
}

/** 重新生成：用这条回复之前的上下文再要一版，旧版本保留在 variants 里 */
async function rerollMessage(messageId, extend = false) {
  if (abortController) return;
  const ctx = findTurnContext(messageId);
  if (!ctx) return;
  const s = state.getState();
  const previous = ctx.msg.content;
  const previousStatus = ctx.msg.status;
  if (extend && (!previous.trim() || ctx.msg !== state.activeMessages().at(-1))) return;

  if (!s.settings.apiKey.trim()) {
    toast('请先配置 API Key');
    navigate('settings');
    return;
  }

  state.patchMessage(ctx.char.id, messageId, {
    content: extend ? previous : '', status: 'streaming',
    ...(!ctx.msg.variants?.length && previous ? { variants: [previous], variantIndex: 0 } : {}),
  });
  refreshMessageNode(messageId, ctx.char);

  const restorePrev = (toastMsg) => {
    // 失败就把原来那版放回去，不留空白
    state.patchMessage(ctx.char.id, messageId, { content: previous, status: previousStatus });
    paintMessageText(messageId, previous, false);
    setStatus('ready', '已连接');
    toast(toastMsg);
  };

  await runChatCompletion({
    char: ctx.char,
    messageId,
    history: ctx.history,
    userInput: ctx.userInput,
    continueFrom: extend ? previous : '',
    busyLabel: extend ? '续写中' : '重新生成',
    onAbort: () => restorePrev(extend ? '已停止续写' : '已停止重新生成'),
    onError: (err) => restorePrev(err?.message || '生成失败'),
  });
}

function switchVariant(messageId, delta) {
  if (abortController) return;
  const char = state.activeCharacter();
  if (!char) return;
  const msg = state.activeMessages().find(m => m.id === messageId);
  if (!msg?.variants?.length) return;
  const next = Math.max(0, Math.min((msg.variantIndex || 0) + delta, msg.variants.length - 1));
  if (next === msg.variantIndex) return;
  const box = $('#messages');
  const pinned = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  hideSuggestionTray();
  state.setMessageVariant(char.id, messageId, next);
  paintMessageText(messageId, msg.variants[next], false);
  const el = document.querySelector(`.message[data-msg-id="${messageId}"]`);
  if (pinned && el?.matches(':last-child')) scrollToBottom(true, true);
  const body = el?.querySelector('.message-text');
  if (body?.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    body.animate([
      { opacity: .55, transform: `translateX(${delta * 9}px)` },
      { opacity: 1, transform: 'none' },
    ], { duration: 200, easing: 'cubic-bezier(.2, .8, .2, 1)' });
  }
  const label = el?.querySelector('.variant-label');
  if (label) {
    label.textContent = `${next + 1} / ${msg.variants.length}`;
    el.querySelector('[data-action="variant-prev"]').disabled = next === 0;
    el.querySelector('[data-action="variant-next"]').disabled = next === msg.variants.length - 1;
  }
}

/** 快捷输入：插入成对符号并把光标放到中间 */
function insertPair(pair) {
  const ta = $('#composer-input');
  if (!ta || ta.disabled) return;
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? start;
  const selected = ta.value.slice(start, end);
  let insert = '';
  let caret = start;
  if (pair === '「」') { insert = `「${selected}」`; caret = selected ? start + insert.length : start + 1; }
  else if (pair === '（）') { insert = `（${selected}）`; caret = selected ? start + insert.length : start + 1; }
  else if (pair === '*') { insert = `*${selected}*`; caret = selected ? start + insert.length : start + 1; }
  else { insert = '……'; caret = start + insert.length; }
  ta.value = ta.value.slice(0, start) + insert + ta.value.slice(end);
  ta.focus();
  ta.setSelectionRange(caret, caret);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

async function copyMessage(id) {
  const msg = state.activeMessages().find(item => item.id === id);
  if (!msg) return;
  try {
    await navigator.clipboard.writeText(applyMacros(msg.content, state.getMacroContext()));
    toast('已复制正文');
  } catch {
    toast('无法访问剪贴板，请选中文字复制', true);
  }
}

function stopGeneration() {
  if (abortController) { abortController.abort(); }
}

function updateSendButton() {
  syncWritingControls(!!abortController);
  const btn = $('#send-btn');
  if (abortController) {
    btn.classList.add('is-stop');
    btn.innerHTML = `<span class="icon">${ICONS.stop}</span>`;
    btn.setAttribute('aria-label', '停止生成');
  } else {
    btn.classList.remove('is-stop');
    btn.innerHTML = `<span class="icon">${ICONS.send}</span>`;
    btn.setAttribute('aria-label', '发送');
  }
}

/**
 * 视口同步：以 visualViewport.height 作为 app 高度的唯一来源。
 * 旧实现用「100dvh - 键盘高度」二次扣减，iOS 上 dvh 本身已经随键盘变化，
 * 结果是输入区被压扁或跳动；现在只认可视高度，不再做减法。
 */
let viewportBaseline = 0;

function isEditingField() {
  const el = document.activeElement;
  return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT');
}

function syncViewport() {
  const vv = window.visualViewport;
  const height = Math.round(vv ? vv.height : window.innerHeight);
  const offset = Math.round(vv?.offsetTop || 0);
  document.documentElement.style.setProperty('--app-height', `${height}px`);

  // 记录「没有键盘时的最大可见高度」，用来判断键盘是否弹起
  if (!isEditingField() && offset === 0) viewportBaseline = Math.max(viewportBaseline, height);
  const deficit = viewportBaseline - (height + offset);
  const mobile = window.matchMedia('(max-width: 719px)').matches;
  // 仅在「可视高度确实变小」时判定为键盘态；
  // 不能只看焦点，否则收起键盘但焦点还在时会一直压着底栏
  const open = mobile && (deficit > 80 || (isEditingField() && deficit > 20));

  const wasOpen = document.body.classList.contains('kb-open');
  document.body.classList.toggle('kb-open', open);
  if (open && !wasOpen) {
    requestAnimationFrame(() => {
      scrollToBottom(true, true);
      $('#composer')?.scrollIntoView({ block: 'nearest' });
    });
  } else {
    updateScrollBtn();
  }
}

function bindVisualViewport() {
  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener('resize', syncViewport, { passive: true });
    vv.addEventListener('scroll', syncViewport, { passive: true });
  }
  window.addEventListener('resize', syncViewport, { passive: true });
  window.addEventListener('orientationchange', () => {
    viewportBaseline = 0;
    setTimeout(syncViewport, 250);
  });
  // 输入框获得 / 失去焦点时，键盘高度可能滞后一两帧才更新
  document.addEventListener('focusin', () => {
    setTimeout(() => {
      syncViewport();
      // iOS 聚焦输入框时会把整个 visual viewport 上推，导致底部被截；
      // 页面本身不滚动，复位一次即可，不影响输入框位置
      if (document.body.classList.contains('kb-open')) window.scrollTo(0, 0);
    }, 90);
  });
  document.addEventListener('focusout', () => setTimeout(syncViewport, 140));
  syncViewport();
}

export function initChat(confirm) {
  confirmFn = confirm;
  const input = $('#composer-input');
  initWriting();
  const actions = $('#message-actions');
  actions.addEventListener('click', (e) => {
    // 点击菜单外或选择操作时先关闭，后续由 app.js 委派给原来的消息处理逻辑。
    if (e.target === actions || e.target.closest('button')) actions.close();
  });
  input.addEventListener('input', autoGrow);
  input.addEventListener('keydown', (e) => {
    if (!input.value && !editingMessageId && !abortController && !e.isComposing && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const last = state.activeMessages().at(-1);
      if (last && last.status !== 'error' && last.status !== 'streaming' && e.key === 'ArrowUp') {
        e.preventDefault();
        startEditMessage(last.id);
      } else if (last?.role === 'assistant' && last.variants?.length > 1 && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        switchVariant(last.id, e.key === 'ArrowLeft' ? -1 : 1);
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });
  $('#messages').addEventListener('keydown', (e) => {
    const id = e.target.dataset.editId;
    if (!id || e.isComposing) return;
    if (e.key === 'Escape') cancelEditMessage(id);
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveEditMessage(id);
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (!editingMessageId) input.focus();
  });
  $('#messages').addEventListener('scroll', updateScrollBtn);
  updateSendButton();
  bindVisualViewport();
  const composer = $('.composer-wrap');
  const box = $('#messages');
  let lastHeight = box.clientHeight;
  new ResizeObserver(() => {
    // 展开帮写或输入多行时，正在阅读最新回复的用户继续停在末尾。
    const wasAtEnd = box.scrollHeight - box.scrollTop - lastHeight < 40;
    lastHeight = box.clientHeight;
    if (wasAtEnd) box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
    $('#page-chat').style.setProperty('--composer-height', composer.offsetHeight + 'px');
    updateScrollBtn();
  }).observe(composer);

  // 根据 API Key 状态初始化状态点
  const s = state.getState();
  if (s.settings.apiKey.trim()) setStatus('ready', '已配置');
  else setStatus('idle', '未配置');
}

export function handleChatAction(action, id, el) {
  if (action === 'send') {
    if (abortController) stopGeneration(); else sendMessage();
  } else if (action === 'retry') {
    retryMessage(id);
  } else if (action === 'scroll-bottom') {
    scrollToBottom(true);
  } else if (action === 'goto-characters') {
    navigate('characters');
  } else if (action === 'copy-msg') {
    copyMessage(id);
  } else if (action === 'reroll' || action === 'continue-msg') {
    rerollMessage(id, action === 'continue-msg');
  } else if (action === 'edit-msg') {
    startEditMessage(id);
  } else if (action === 'save-edit-msg') {
    saveEditMessage(id);
  } else if (action === 'cancel-edit-msg') {
    cancelEditMessage(id);
  } else if (action === 'delete-msg') {
    deleteSingleMessage(id);
  } else if (action === 'fork-msg') {
    forkAtMessage(id);
  } else if (action === 'load-more-messages') {
    loadMoreMessages();
  } else if (action === 'variant-prev') {
    switchVariant(id, -1);
  } else if (action === 'variant-next') {
    switchVariant(id, 1);
  } else if (action === 'insert-pair') {
    insertPair(el?.dataset.pair || '「」');
  } else if (action === 'help-think') {
    toggleWriting();
  } else if (action === 'refresh-suggestions') {
    fetchAndShowSuggestions();
  } else if (action === 'close-suggestions') {
    hideSuggestionTray();
  } else if (action === 'open-sessions') {
    openSessions();
  } else if (action === 'close-sessions') {
    closeSessions();
  } else if (action === 'new-chat') {
    startNewChat();
  } else if (action === 'restore-session') {
    restoreSession(id);
  } else if (action === 'delete-session') {
    removeSession(id);
  }
}
