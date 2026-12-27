import { generateReplySuggestions } from '../api.js';
import { activeCharacter, setReplyStyle } from '../state.js';
import { replyStyles, writingModes, writingTones, writingLengths } from '../writing.js';

const tray = document.querySelector('#suggest-tray');
const input = document.querySelector('#composer-input');
const toggle = document.querySelector('#btn-help-think');
const direction = document.querySelector('#writing-direction');
const tone = document.querySelector('#writing-tone');
const length = document.querySelector('#writing-length');
const list = document.querySelector('#suggest-list');
const modes = document.querySelector('#writing-modes');
const status = document.querySelector('#writing-status');
const generate = tray.querySelector('[data-action="refresh-suggestions"]');
const style = document.querySelector('#reply-style');
let currentMode;
let pending;

export function syncWritingControls(busy) {
  const char = activeCharacter();
  toggle.disabled = !char || busy;
  style.disabled = !char;
  style.value = replyStyles.find(item => item.id === char?.replyStyle)?.id || 'preset';
  style.parentElement.hidden = !char;
  if (!char || busy) hideSuggestionTray();
}

export function hideSuggestionTray() {
  pending?.abort();
  pending = null;
  tray.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  direction.value = '';
  tone.value = 'auto';
  length.value = 'auto';
  list.replaceChildren();
}

function selectMode(mode) {
  pending?.abort();
  pending = null;
  list.replaceChildren();
  tray.scrollTop = 0;
  generate.disabled = false;
  generate.textContent = '生成建议';
  const hasDraft = Boolean(input.value.trim());
  currentMode = mode.needsDraft && !hasDraft ? writingModes.find(item => item.id === 'voice') : mode;
  modes.style.setProperty('--mode-index', writingModes.indexOf(currentMode));
  for (const [i, button] of [...modes.children].entries()) {
    button.disabled = !!writingModes[i].needsDraft && !hasDraft;
    button.title = button.disabled ? '先在消息框输入草稿' : writingModes[i].hint;
    button.setAttribute('aria-pressed', String(currentMode === writingModes[i]));
  }
  status.textContent = currentMode.hint + (hasDraft ? '' : ' · 输入草稿后可润色或扩写');
}

export function toggleWriting() {
  if (!tray.hidden) return hideSuggestionTray();
  tray.hidden = false;
  toggle.setAttribute('aria-expanded', 'true');
  selectMode(writingModes.find(item => item.id === (input.value.trim() ? 'polish' : 'voice')));
}

function applySuggestion(text) {
  hideSuggestionTray();
  input.focus();
  input.select();
  // 保留浏览器的撤销历史，用户可撤销替换，继续改原稿。
  if (!document.execCommand?.('insertText', false, text)) {
    input.setRangeText(text, 0, input.value.length, 'end');
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export async function fetchAndShowSuggestions() {
  const char = activeCharacter();
  if (!char || pending || tray.hidden) return;
  const request = new AbortController();
  pending = request;
  generate.disabled = true;
  generate.textContent = '生成中…';
  status.textContent = '正在起草，关闭面板可取消';
  list.replaceChildren();
  try {
    const items = await generateReplySuggestions(char.id, {
      mode: currentMode.id, draft: input.value, direction: direction.value,
      tone: tone.value, length: length.value, signal: request.signal,
    });
    if (pending !== request) return;
    if (!items.length) throw new Error('没有生成有效建议，请重试');
    status.textContent = input.value.trim() ? '选一条替换草稿，可继续编辑' : '选一条填入输入框，可继续编辑';
    items.forEach(text => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'suggest-item';
      button.textContent = text;
      button.addEventListener('click', () => applySuggestion(text));
      list.appendChild(button);
    });
    // 软键盘或横屏压缩可用高度时，在面板内部露出首条结果。
    const first = list.firstElementChild;
    const offset = first.getBoundingClientRect().top - tray.getBoundingClientRect().top;
    if (offset + Math.min(first.offsetHeight, 72) > tray.clientHeight) {
      tray.scrollTop += offset - status.offsetHeight - 12;
    }
  } catch (err) {
    if (pending === request) status.textContent = err.message || '生成失败，请重试';
  } finally {
    if (pending === request) {
      pending = null;
      generate.disabled = false;
      generate.textContent = list.childElementCount ? '换一批' : '重试';
    }
  }
}

export function initWriting() {
  modes.style.setProperty('--mode-count', writingModes.length);
  for (const mode of writingModes) {
    const button = document.createElement('button');
    button.textContent = mode.label;
    button.setAttribute('aria-controls', 'suggest-list');
    button.type = 'button';
    button.dataset.mode = mode.id;
    button.addEventListener('click', () => selectMode(mode));
    modes.appendChild(button);
  }
  for (const [select, options] of [[style, replyStyles], [tone, writingTones], [length, writingLengths]]) {
    for (const item of options) select.add(new Option(item.label, item.id));
  }
  style.addEventListener('change', () => {
    const char = activeCharacter();
    if (char) setReplyStyle(char.id, style.value);
  });
  direction.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) fetchAndShowSuggestions();
  });
  for (const el of [direction, input, tone, length]) {
    el.addEventListener('input', () => {
      if (!tray.hidden) selectMode(currentMode);
    });
  }
}
