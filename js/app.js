// app.js — 启动入口与全局事件绑定
import { paintIcons, ICONS } from './icons.js';
import * as state from './state.js';
import * as router from './router.js';
import * as chat from './components/chat.js';
import * as characters from './components/characters.js';
import * as rules from './components/rules.js';
import * as world from './components/world.js';
import * as settings from './components/settings.js';
import * as scope from './components/scope.js';
import { initPreview } from './components/preview.js';
import { isUsableAvatar } from './avatar.js';

const $ = (sel) => document.querySelector(sel);

// ---- 侧栏渲染 ----
function renderSidebar() {
  const s = state.getState();
  const nav = $('#character-nav');
  if (!s.characters.length) {
    nav.innerHTML = '<div style="padding:12px;font-size:13px;color:var(--text-muted)">还没有角色</div>';
    return;
  }
  nav.innerHTML = s.characters.map(c => {
    const hasImage = isUsableAvatar(c.avatar);
    const description = state.expandMacros(c.description, c).trim().split('\n')[0];
    return `
    <button class="nav-item ${c.id === s.activeCharacterId ? 'active' : ''}" data-action="select-character" data-id="${c.id}">
      <span class="avatar-dot ${hasImage ? 'has-image' : ''}" style="background:${c.color}">${hasImage ? `<img src="${c.avatar}" alt="">` : escapeHTML(c.name.slice(0, 1))}</span>
      <span class="nav-item-label"><strong>${escapeHTML(c.name)}</strong>${description ? `<small>${escapeHTML(description)}</small>` : ''}</span>
    </button>`;
  }).join('');
}

function escapeHTML(str = '') {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---- 抽屉 ----
function openDrawer() {
  $('#sidebar').classList.add('open');
  $('#drawer-mask').classList.add('show');
}
function closeDrawer() {
  $('#sidebar').classList.remove('open');
  $('#drawer-mask').classList.remove('show');
}

// ---- 确认弹层通用 ----
let confirmCallback = null;
function openConfirm(title, text, cb, okText = '确认') {
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-ok').textContent = okText;
  confirmCallback = cb;
  $('#confirm-modal').hidden = false;
}
function closeConfirm() { $('#confirm-modal').hidden = true; confirmCallback = null; }

// ---- 路由切换 ----
function onRoute(page) {
  document.querySelectorAll('.page').forEach(el => {
    const active = el.dataset.page === page;
    el.classList.toggle('is-active', active);
    // 非激活页面同时摘出无障碍树与键盘 Tab 序列，避免读屏串读与焦点穿透
    el.setAttribute('aria-hidden', active ? 'false' : 'true');
    if (active) el.removeAttribute('inert');
    else el.setAttribute('inert', '');
  });
  document.querySelectorAll('.tab, .nav-item[data-route]').forEach(el => {
    el.classList.toggle('active', el.dataset.route === `#/${page}`);
  });
  closeDrawer();
  if (page !== 'chat') {
    chat.hideSuggestionTray();
    $('#message-actions').close();
  }
  if (page === 'chat') {
    chat.renderChat();
    chat.syncChatMacrosIfNeeded();
  }
  else if (page === 'characters') characters.renderCharacters();
  else if (page === 'world') world.renderWorld();
  else if (page === 'rules') rules.renderRules();
  else if (page === 'settings') settings.renderSettings();
  renderSidebar();
}

// ---- 全局事件委托 ----
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action], [data-route]');
  if (!el) return;

  if (el.dataset.route) { router.navigate(el.dataset.route.replace(/^#\//, '')); return; }

  const action = el.dataset.action;
  const id = el.dataset.id;

  switch (action) {
    case 'send': chat.handleChatAction('send'); break;
    case 'retry': chat.handleChatAction('retry', id); break;
    case 'scroll-bottom': chat.handleChatAction('scroll-bottom'); break;
    case 'more-msg': chat.openMessageActions(el, id); break;
    case 'copy-msg':
    case 'continue-msg':
    case 'reroll': chat.handleChatAction(action, id); break;
    case 'edit-msg': chat.handleChatAction('edit-msg', id); break;
    case 'save-edit-msg': chat.handleChatAction('save-edit-msg', id); break;
    case 'cancel-edit-msg': chat.handleChatAction('cancel-edit-msg', id); break;
    case 'delete-msg': chat.handleChatAction('delete-msg', id); break;
    case 'fork-msg': chat.handleChatAction('fork-msg', id); break;
    case 'load-more-messages': chat.handleChatAction('load-more-messages'); break;
    case 'variant-prev': chat.handleChatAction('variant-prev', id); break;
    case 'variant-next': chat.handleChatAction('variant-next', id); break;
    case 'insert-pair': chat.handleChatAction('insert-pair', null, el); break;
    case 'help-think': chat.handleChatAction('help-think'); break;
    case 'refresh-suggestions': chat.handleChatAction('refresh-suggestions'); break;
    case 'close-suggestions': chat.handleChatAction('close-suggestions'); break;
    case 'open-sessions': chat.handleChatAction('open-sessions'); break;
    case 'close-sessions': chat.handleChatAction('close-sessions'); break;
    case 'new-chat': chat.handleChatAction('new-chat'); break;
    case 'restore-session': chat.handleChatAction('restore-session', id); break;
    case 'delete-session': chat.handleChatAction('delete-session', id); break;
    case 'goto-characters': router.navigate('characters'); break;
    case 'open-drawer': openDrawer(); break;
    case 'close-drawer': closeDrawer(); break;
    case 'import-character': characters.handleCharacterAction('import-character'); break;
    case 'export-character': characters.handleCharacterAction('export-character', id); break;
    case 'new-character':
      characters.openCharacterModal();
      closeDrawer();
      break;
    case 'edit-character': characters.handleCharacterAction(action, id); break;
    case 'delete-character': characters.handleCharacterAction(action, id); break;
    case 'chat-with': characters.handleCharacterAction(action, id); closeDrawer(); break;
    case 'select-character': state.selectCharacter(id); closeDrawer(); router.navigate('chat'); break;
    case 'close-modal': characters.closeCharacterModal(); break;
    case 'new-world-entry': world.handleWorldAction('new-world-entry'); closeDrawer(); break;
    case 'edit-world-entry': world.handleWorldAction('edit-world-entry', id); break;
    case 'delete-world-entry': world.handleWorldAction('delete-world-entry', id, openConfirm); break;
    case 'close-world-modal': world.closeWorldModal(); break;
    case 'edit-protagonist': world.handleWorldAction('edit-protagonist'); closeDrawer(); break;
    case 'close-protagonist-modal': world.closeProtagonistModal(); break;
    case 'edit-memory': world.handleWorldAction('edit-memory'); closeDrawer(); break;
    case 'close-memory-modal': world.closeMemoryModal(); break;
    case 'close-rule-modal': rules.closeRuleModal(); break;
    case 'close-confirm': closeConfirm(); break;
    case 'confirm-ok':
      if (confirmCallback) { const cb = confirmCallback; closeConfirm(); cb(); }
      break;
    // 设置页的 export-data / clear-data 由 settings.js 内部监听处理
  }
});

// 弹层内部点击不误关：遮罩层与关闭按钮各自带 data-action，点到内容区不会匹配到关闭动作
// （不再全局 stopPropagation，否则会阻断 confirm-ok 等按钮的委托处理）

// ESC 关闭浮层
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('#message-actions').open) return;
  if (!$('#sessions-modal').hidden) chat.closeSessions();
  else if (!$('#character-modal').hidden) characters.closeCharacterModal();
  else if (!$('#world-modal').hidden) world.closeWorldModal();
  else if (!$('#protagonist-modal').hidden) world.closeProtagonistModal();
  else if (!$('#memory-modal').hidden) world.closeMemoryModal();
  else if (!$('#rule-modal').hidden) rules.closeRuleModal();
  else if (!$('#confirm-modal').hidden) closeConfirm();
  else if (!$('#suggest-tray').hidden) chat.hideSuggestionTray();
  else closeDrawer();
});

// ---- 启动 ----
await state.hydrate();
paintIcons();
chat.initChat(openConfirm);
characters.initCharacters(openConfirm);
rules.initRules(openConfirm);
world.initWorld(openConfirm);
settings.initSettings(openConfirm);
scope.initScope(openConfirm);
initPreview();

state.subscribe((_s, hint) => {
  // 'messages' 变化由 chat.js 做局部 DOM 更新，不整页重渲染（否则打断流式打字）
  if (hint === 'messages') return;
  renderSidebar();
  const page = router.currentPage();
  if (hint === 'characters') {
    chat.resetVisibleLimit?.();
    if (page === 'characters') characters.renderCharacters();
    if (page === 'chat') { chat.renderChat(); chat.syncChatMacrosIfNeeded(); }
    // 切换角色后，规则书 / 世界书页要跟着切到该角色的那一套
    if (page === 'rules') rules.renderRules();
    if (page === 'world') world.renderWorld();
  } else if (hint === 'scope' && (page === 'rules' || page === 'world')) {
    if (page === 'rules') rules.renderRules();
    else world.renderWorld();
  } else if (hint === 'rules' && page === 'rules') {
    rules.renderRules();
  } else if (hint === 'presets' && page === 'rules') {
    rules.renderRules();
  } else if (['world', 'protagonist', 'memory'].includes(hint) && page === 'world') {
    world.renderWorld();
  } else if (hint === 'protagonist' && page === 'chat') {
    chat.syncChatMacrosIfNeeded();
  } else if (hint === 'settings' && page === 'chat') {
    chat.refreshChatBackground();
  } else if (hint === 'usage' && page === 'settings') {
    settings.renderSettings();
  }
});

router.startRouter(onRoute);
renderSidebar();
