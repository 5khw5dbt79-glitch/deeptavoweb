// api.js — OpenAI 兼容（DeepSeek 默认）流式/非流式请求
import { applyMacros, selectWorldEntriesWithContext } from './macros.js';
import { getMacroContext, getState, recordUsage, scopeOf } from './state.js';
import { writingModes, writingTones, writingLengths, parseSuggestions, replyStyleInstruction } from './writing.js';

export class APIError extends Error {
  constructor(message, kind = 'unknown') {
    super(message);
    this.kind = kind;
  }
}

/**
 * 本地粗略 token 估算：CJK 字符按 1 token，其余字符按 0.3 token 计。
 * 只用于发送前预估显示，实际用量以 API 返回的 usage 为准。
 */
export function estimateTokens(text = '') {
  const str = String(text || '');
  let cjk = 0;
  let other = 0;
  for (const ch of str) {
    if (/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk + other * 0.3);
}

/** 从 API 响应中提取 usage，兼容 OpenAI / DeepSeek 常见字段命名（含缓存命中指标） */
export function normalizeUsage(raw) {
  const pick = (...keys) => {
    for (const key of keys) {
      const value = Number(raw?.[key]);
      if (Number.isFinite(value) && value >= 0) return Math.floor(value);
    }
    return 0;
  };
  const promptTokens = pick('prompt_tokens', 'promptTokens', 'input_tokens', 'inputTokens');
  const completionTokens = pick('completion_tokens', 'completionTokens', 'output_tokens', 'outputTokens');
  const totalTokens = pick('total_tokens', 'totalTokens') || promptTokens + completionTokens;
  const cacheHitTokens = pick('prompt_cache_hit_tokens', 'cacheHitTokens')
    || (Number.isFinite(Number(raw?.prompt_tokens_details?.cached_tokens)) ? Math.max(0, Math.floor(Number(raw.prompt_tokens_details.cached_tokens))) : 0);
  const cacheMissTokens = pick('prompt_cache_miss_tokens', 'cacheMissTokens')
    || (cacheHitTokens > 0 && promptTokens >= cacheHitTokens ? promptTokens - cacheHitTokens : 0);
  if (!promptTokens && !completionTokens && !totalTokens) return null;
  return { promptTokens, completionTokens, totalTokens, cacheHitTokens, cacheMissTokens };
}

function endpoint(settings) {
  let base = (settings.baseURL || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(base)) base = base.replace(/\/chat\/completions$/, '');
  return `${base}/chat/completions`;
}

/** 归一化 API 根地址：去掉结尾斜杠与 /chat/completions，保留 /v1 */
function normalizeBase(baseURL = '') {
  let base = String(baseURL || '').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(base)) base = base.replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
  return base || 'https://api.deepseek.com';
}

/** 模型列表地址：兼容 https://host/v1 与 https://host 两种写法 */
function modelsEndpoint(base) {
  return /\/v1$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
}

/**
 * 连通性测试（参考 Tavo APP 的「测试连接」）。
 * 先用 GET /v1/models 拉取模型列表（不消耗 token）；若服务端不支持该端点，
 * 再回退到一次 max_tokens=1 的最小聊天请求。
 * @returns {Promise<{ok:boolean,kind:string,message:string,models:string[],latencyMs:number,method:string}>}
 */
export async function testConnection(settings = {}, signal = null) {
  const baseURL = normalizeBase(settings.baseURL);
  const apiKey = String(settings.apiKey || '').trim();

  // 校验顺序参考 APP：先 URL，再 Key
  if (/^https?:\/\//i.test(apiKey)) {
    return { ok: false, kind: 'bad_key', message: '这里要填 API 密钥，不是网址', models: [], latencyMs: 0, method: '' };
  }
  if (/^sk[-_]/i.test(baseURL) || (!/^https?:\/\//i.test(baseURL))) {
    return { ok: false, kind: 'bad_url', message: 'API 地址不正确，应形如 https://api.deepseek.com/v1', models: [], latencyMs: 0, method: '' };
  }
  if (!apiKey) {
    return { ok: false, kind: 'no_key', message: '请先填写 API 密钥', models: [], latencyMs: 0, method: '' };
  }

  const started = Date.now();
  const latency = () => Date.now() - started;
  const headers = {
    'Authorization': `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };

  const classifyHttp = (status, detail = '') => {
    if (status === 401 || status === 403) return { kind: 'auth', message: '密钥无效或已过期（401/403）' };
    if (status === 402 || status === 429) return { kind: 'quota', message: detail || '余额不足或请求过于频繁' };
    return { kind: 'http', message: detail || `请求失败（HTTP ${status}）` };
  };

  // 第一步：GET /v1/models
  try {
    const res = await fetch(modelsEndpoint(baseURL), { method: 'GET', headers, signal });
    if (res.ok) {
      let models = [];
      try {
        const data = await res.json();
        const list = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
        models = list.map(m => (typeof m === 'string' ? m : m?.id)).filter(Boolean).map(String);
      } catch (_) { /* 响应不是 JSON，仍视为连通 */ }
      return {
        ok: true,
        kind: 'success',
        message: models.length
          ? `连接成功 · 检测到 ${models.length} 个模型`
          : '连接成功 · 该服务未在模型列表中返回模型',
        models,
        latencyMs: latency(),
        method: 'models',
      };
    }
    // 401/403/余额 直接判失败，不必再试聊天端点
    if (res.status === 401 || res.status === 403 || res.status === 402 || res.status === 429) {
      let detail = '';
      try { detail = (await res.json())?.error?.message || ''; } catch (_) {}
      const c = classifyHttp(res.status, detail);
      return { ok: false, kind: c.kind, message: c.message, models: [], latencyMs: latency(), method: 'models' };
    }
    // 404/405 等：服务端可能没实现 models，继续走聊天端点
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, kind: 'timeout', message: '连接超时，请检查网络或代理', models: [], latencyMs: latency(), method: 'models' };
    }
    return { ok: false, kind: 'network', message: '网络错误，请检查当前网络能否访问该 API 地址', models: [], latencyMs: latency(), method: 'models' };
  }

  // 第二步：最小聊天请求（不产生实质内容）
  try {
    const res = await fetch(endpoint(settings), {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: String(settings.model || 'deepseek-chat').trim(),
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
        stream: false,
      }),
    });
    if (res.ok) {
      return { ok: true, kind: 'success', message: '连接成功 · 聊天端点可用（模型列表不可用，已回退验证）', models: [], latencyMs: latency(), method: 'chat' };
    }
    let detail = '';
    try { detail = (await res.json())?.error?.message || ''; } catch (_) {}
    const c = classifyHttp(res.status, detail);
    return { ok: false, kind: c.kind, message: c.message, models: [], latencyMs: latency(), method: 'chat' };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, kind: 'timeout', message: '连接超时，请检查网络或代理', models: [], latencyMs: latency(), method: 'chat' };
    }
    return { ok: false, kind: 'network', message: '网络错误，请检查当前网络能否访问该 API 地址', models: [], latencyMs: latency(), method: 'chat' };
  }
}

/**
 * 按字符预算裁剪提示词片段。按空行分段保留，避免把一段设定从中间切断。
 * 角色设定与全局前后缀不参与裁剪，只裁剪世界书 + 规则书。
 */
function trimByBudget(text = '', limit = 0) {
  const clean = String(text).trim();
  if (!clean || !limit || clean.length <= limit) return clean;
  const paragraphs = clean.split(/\n{2,}/);
  const kept = [];
  let used = 0;
  for (const para of paragraphs) {
    const cost = para.length + (kept.length ? 2 : 0);
    if (used + cost > limit) break;
    kept.push(para);
    used += cost;
  }
  if (!kept.length) kept.push(clean.slice(0, Math.max(1, limit)));
  const result = kept.join('\n\n');
  return result.length < clean.length ? `${result}\n\n（部分设定因字符预算已省略）` : result;
}

/** 规则片段按注入位置分好的三桶（字符串、数组或 {top,charAfter,depth} 都接受） */
function joinRuleText(value) {  if (Array.isArray(value)) {
    return value.map(item => (typeof item === 'string' ? item : item?.text || '')).filter(Boolean).join('\n\n');
  }
  return typeof value === 'string' ? value : '';
}

function rulesObject(rules) {
  if (!rules) return { top: '', charAfter: '', depth: [] };
  if (typeof rules === 'string') return { top: '', charAfter: rules, depth: [] };
  return {
    top: joinRuleText(rules.top),
    charAfter: joinRuleText(rules.charAfter ?? rules.text),
    depth: Array.isArray(rules.depth) ? rules.depth : [],
  };
}

/** 展开 {{char}} / {{user}} 宏（透传给 shared macros.js） */
export function replaceMacros(text = '', character = null, userName = '') {
  return applyMacros(String(text || ''), {
    char: character?.name?.trim() || '角色',
    user: String(userName || '').trim() || '你',
  });
}

/** 筛选本次需要注入的世界书条目（常驻优先 + 支持宏关键词 + 2 层递归扫描） */
export function selectWorldEntries(worldBooks, recentMessages, characterId = getState().activeCharacterId, limit = 0, maxDepth = 2) {
  return selectWorldEntriesWithContext(worldBooks, recentMessages, getMacroContext(characterId), limit, maxDepth).selected;
}

/**
 * 组装 system 提示词（未启用预设时使用）。
 * 顺序：系统顶部规则 → 全局前缀 → 主提示词 → 角色设定 →（世界书 + 角色后规则，按预算裁剪）→ 全局后缀。
 */
export function buildSystem(character, rules, settings, worldText = '', presetText = '', userName = '') {
  const r = rulesObject(rules);
  const expand = (val) => replaceMacros(val, character, userName);
  const parts = [];
  if (r.top.trim()) parts.push(expand(r.top.trim()));
  if (settings.systemPrefix?.trim()) parts.push(expand(settings.systemPrefix.trim()));
  // 对话预设相当于 APP 的 Main Prompt，置于角色定义之前决定整体叙事风格
  if (presetText?.trim()) parts.push(expand(presetText.trim()));
  parts.push(expand(character?.systemPrompt || '你是一个角色扮演助手，请以角色身份回应。'));
  const extra = [worldText, r.charAfter].filter(v => v?.trim()).map(v => expand(v.trim())).join('\n\n');
  const trimmed = trimByBudget(extra, Math.max(0, Number(settings.promptCharLimit) || 0));
  if (trimmed) parts.push(trimmed);
  if (settings.systemSuffix?.trim()) parts.push(expand(settings.systemSuffix.trim()));
  return parts.join('\n\n');
}

/**
 * 按预设块顺序组装 system 片段。
 * 预算块（世界书 / 规则书等）各自按「剩余字符预算」就地裁剪，位置保持用户设定的顺序；
 * 非预算块（主提示词 / 角色性格 / 前后缀）不参与裁剪。budget 为 0 表示不限制。
 * 设置页的估算与本函数共用，保证显示的字符数与实际发送一致。
 */
export function composePlanParts(plan, promptCharLimit = 0) {
  const budget = Math.max(0, Number(promptCharLimit) || 0);
  let remaining = budget > 0 ? budget : Infinity;
  let budgetedCount = 0;
  const out = [];
  for (const part of plan?.systemParts || []) {
    if (!part?.budgeted) {
      if (part?.text) out.push(part.text);
      continue;
    }
    if (remaining <= 0) continue;
    // 相邻预算块之间实际会用 '\n\n' 连接，这 2 个字符也要计入预算
    const sep = budgetedCount ? 2 : 0;
    const allowance = remaining === Infinity ? Infinity : remaining - sep;
    if (allowance <= 0) continue;
    const piece = allowance === Infinity
      ? String(part.text || '').trim()
      : trimByBudget(part.text, allowance);
    if (!piece) continue;
    out.push(piece);
    budgetedCount += 1;
    if (remaining !== Infinity) remaining -= piece.length + sep;
  }
  return out;
}

/** 把 depth 规则插进历史消息：depth 0 = 紧贴最新一条历史之后（越靠近最新回复约束越强） */
function insertDepthRules(historyMessages = [], depthRules = []) {
  const list = (depthRules || []).filter(r => String(r?.text || '').trim());
  if (!list.length) return historyMessages;
  const out = historyMessages.slice();
  // depth 大的先插，保证多条规则同时落位时顺序稳定
  const sorted = list.slice().sort((a, b) => (Number(b.depth) || 0) - (Number(a.depth) || 0));
  for (const rule of sorted) {
    const depth = Math.max(0, Math.min(Number(rule.depth) || 0, out.length));
    out.splice(out.length - depth, 0, { role: 'system', content: String(rule.text).trim() });
  }
  return out;
}

/**
 * 实际携带多少条历史消息。
 * 优先用「轮数」（1 轮 = 用户 + 回复两条），0 时回落到旧的「消息条数」设置。
 */
export function historyLimit(settings = {}) {
  const turns = Math.max(0, Number(settings.historyTurns) || 0);
  if (turns > 0) return turns * 2;
  return Math.max(1, Number(settings.contextLimit) || 20);
}

/**
 * 发送前清洗：只影响发给 API 的文本，界面展示保留完整排版。
 * 去掉多余空行、行尾空格与纯装饰性分隔线（--- / *** / ___）。
 */
export function sanitizeForApi(text = '') {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 按预设块顺序组装完整请求消息。预览面板与实际请求共用这一份逻辑，
 * 保证「预览到的」和「真正发出去的」一致。
 */
export function assembleMessages(character, history, userInput, contextLimit, rules, settings, worldText, presetText = '', plan = null, userName = '') {
  const baseCtx = getMacroContext(character?.id, character);
  const resolvedUser = plan?.userName || userName || baseCtx.user;
  const macroCtx = { ...baseCtx, user: resolvedUser };
  const limit = historyLimit(settings);
  let recent = history.filter(m => m.status !== 'error' && m.content).slice(-limit);
  // 历史字符上限：超限时从最早的开始丢弃，至少保留最近一条
  const charLimit = Math.max(0, Number(settings.historyCharLimit) || 0);
  if (charLimit > 0) {
    const total = () => recent.reduce((n, m) => n + String(m.content || '').length, 0);
    while (recent.length > 1 && total() > charLimit) recent.shift();
  }
  const historyMessages = recent
    .map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: sanitizeForApi(m.content),
    }))
    .filter(m => m.content);

  const finalize = (msgs) => {
    const instruction = replyStyleInstruction(character?.replyStyle);
    if (instruction) msgs.splice(-1, 0, { role: 'system', content: instruction });
    return msgs.map(m => ({ ...m, content: applyMacros(m.content, macroCtx) }));
  };

  // 未启用预设：走原有拼接（系统顶部规则 → 前缀 → 主提示词 → 角色 → 世界书+角色后规则 → 后缀）
  if (!plan) {
    const r = rulesObject(rules);
    const messages = [{ role: 'system', content: buildSystem(character, r, settings, worldText, presetText, resolvedUser) }];
    messages.push(...insertDepthRules(historyMessages, r.depth));
    messages.push({ role: 'user', content: sanitizeForApi(userInput) });
    return finalize(messages);
  }

  // 启用预设：严格按预设中的块顺序构建（预算块逐个裁剪，不合并、不搬位置）
  const messages = [];
  const systemText = composePlanParts(plan, settings.promptCharLimit).join('\n\n').trim();
  if (systemText) messages.push({ role: 'system', content: systemText });
  for (const ex of plan.examples || []) messages.push({ role: ex.role, content: ex.content });
  if (plan.useHistory !== false) messages.push(...insertDepthRules(historyMessages, plan.depthRules));
  if (plan.dynamicSuffix?.trim()) messages.push({ role: 'system', content: plan.dynamicSuffix.trim() });
  if (plan.postHistory?.trim()) messages.push({ role: 'system', content: plan.postHistory.trim() });
  messages.push({ role: 'user', content: sanitizeForApi(userInput) });
  return finalize(messages);
}

function clamp(n, min, max, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/**
 * 对话请求（默认流式；settings.stream === false 时走非流式）
 * @param {object} opts
 * @param {object} opts.settings API 配置
 * @param {object} opts.character 当前角色
 * @param {object|string} opts.rulesText 已启用的规则片段（{top,charAfter,depth}，或旧的拼接字符串）
 * @param {string} opts.worldText 世界书（主角 / 记忆 / 触发条目）拼接文本
 * @param {string} opts.presetText 当前启用的对话预设文本（已展开宏）
 * @param {object} opts.plan 由 state.buildPresetPlan 生成的结构化提示词计划（启用预设时）
 * @param {Array} opts.history 历史消息（不含本次输入）
 * @param {string} opts.userInput 本次输入
 * @param {string} [opts.continueFrom] 续写所依据的已选回复
 * @param {AbortSignal} opts.signal 中止信号
 * @param {(text:string)=>void} opts.onDelta 增量文本回调
 * @param {(usage:{promptTokens:number,completionTokens:number,totalTokens:number})=>void} opts.onUsage API 返回的用量回调
 * @returns {Promise<string>} 完整回复
 */
export async function streamChat({ settings, character, rulesText = '', worldText = '', presetText = '', plan = null, history, userInput, userName = '', continueFrom = '', signal, onDelta, onUsage }) {
  if (!settings.apiKey || !settings.apiKey.trim()) {
    throw new APIError('尚未配置 API Key，请前往设置页填写', 'no_key');
  }

  const stream = settings.stream !== false;
  const body = {
    model: (settings.model || 'deepseek-chat').trim(),
    messages: assembleMessages(character, history, userInput, settings.contextLimit || 20, rulesText, settings, worldText, presetText, plan, userName),
    temperature: clamp(settings.temperature, 0, 5, 1.05),
    top_p: clamp(settings.topP ?? 1, 0, 1, 1),
    stream,
  };
  if (continueFrom) {
    body.messages.push(
      { role: 'assistant', content: applyMacros(continueFrom, getMacroContext(character.id, character)) },
      { role: 'user', content: '【续写指令】紧接上一条角色回复的末尾，延续同一视角和语气，只输出新增的一小段正文。不要重复前文、重开场景或替玩家行动。' },
    );
  }
  if (stream && settings.includeUsage !== false) {
    // DeepSeek / OpenAI 兼容：让流式响应的最后一帧带上 usage
    body.stream_options = { include_usage: true };
  }
  let usageReported = false;
  const reportUsage = (raw) => {
    if (usageReported) return;
    const usage = normalizeUsage(raw);
    if (!usage) return;
    usageReported = true;
    onUsage?.(usage);
  };
  const maxTokens = Number(settings.maxTokens);
  if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.floor(maxTokens);

  let response;
  try {
    response = await fetch(endpoint(settings), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.apiKey.trim()}`,
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new APIError('连接失败，请检查网络与 API 地址', 'network');
  }

  if (!response.ok) {
    let detail = '';
    try { detail = (await response.json())?.error?.message || ''; } catch (_) {}
    if (response.status === 401) throw new APIError('API Key 无效或已过期', 'auth');
    if (response.status === 402 || response.status === 429) throw new APIError(detail || '余额不足或请求过于频繁', 'quota');
    throw new APIError(detail || `请求失败（HTTP ${response.status}）`, 'http');
  }

  if (!stream) {
    let data;
    try { data = await response.json(); } catch (_) { throw new APIError('响应解析失败', 'stream'); }
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) {
      const reason = data?.choices?.[0]?.finish_reason;
      if (reason === 'content_filter') throw new APIError('模型未返回内容（服务端内容策略拦截）', 'content_filter');
      throw new APIError('模型未返回内容', 'empty');
    }
    reportUsage(data?.usage);
    onDelta?.(text, text);
    return text;
  }

  if (!response.body) throw new APIError('响应为空', 'network');

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let full = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') continue;
        let json;
        try { json = JSON.parse(payload); } catch (_) { continue; }
        reportUsage(json?.usage);
        const delta = json?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length) {
          full += delta;
          onDelta?.(full, delta);
        }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new APIError('读取流式响应失败', 'stream');
  }

  if (!full.trim()) throw new APIError('模型未返回内容（可能被服务端内容策略拦截）', 'content_filter');
  return full;
}

/**
 * 早期剧情归档：把最旧的若干轮对话压成结构化状态快照。
 * 独立的一次低温（0.2）非流式请求，只带「旧记忆 + 待压缩对话」，不携带完整人设。
 * @returns {Promise<{text:string, usage:object|null}>}
 */
export async function summarizeHistory({ settings, memory = '', messages = [], signal = null }) {
  if (!settings.apiKey?.trim()) throw new APIError('尚未配置 API Key，无法归档早期剧情', 'no_key');
  const transcript = messages
    .map(m => `${m.role === 'user' ? '用户' : '角色'}：${sanitizeForApi(m.content)}`)
    .filter(line => line.length > 3)
    .join('\n');
  if (!transcript.trim()) throw new APIError('没有可归档的内容', 'empty');

  const system = `你是一个互动小说剧情档案员。请将早期对话压缩为 200 字以内的结构化状态快照（结合旧长期记忆合并更新），严格按以下格式输出，不要任何开场白：
- 当前时空：[时间 + 地点 + 环境]
- 物理与衣着：[角色与用户当前衣着状态、物理距离、携带物品]
- 关系与情绪张力：[亲密度变化与暗涌情绪]
- 核心事件线：[2~3 个短句概括关键行动]
- 未解伏笔与约定：[尚未解决的冲突或线索]`;

  const user = `【旧长期记忆】\n${String(memory || '').trim() || '（无）'}\n\n【需要归档的早期对话】\n${transcript}`;

  const body = {
    model: (settings.model || 'deepseek-chat').trim(),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: 0.2,
    max_tokens: 700,
    stream: false,
  };

  let response;
  try {
    response = await fetch(endpoint(settings), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.apiKey.trim()}`,
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new APIError('归档请求失败，请检查网络', 'network');
  }

  if (!response.ok) {
    let detail = '';
    try { detail = (await response.json())?.error?.message || ''; } catch (_) {}
    if (response.status === 401) throw new APIError('API Key 无效，归档失败', 'auth');
    if (response.status === 402 || response.status === 429) throw new APIError(detail || '余额不足或限流，归档失败', 'quota');
    throw new APIError(detail || `归档请求失败（HTTP ${response.status}）`, 'http');
  }

  let data;
  try { data = await response.json(); } catch (_) { throw new APIError('归档响应解析失败', 'stream'); }
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new APIError('归档未返回内容', 'empty');
  return { text: text.trim(), usage: normalizeUsage(data?.usage) };
}

/** 玩家帮写只读取当前角色、启用的主角资料与最近六条有效对话。 */
export async function generateReplySuggestions(characterId = getState().activeCharacterId, {
  draft = '', direction = '', tone = 'auto', length = 'auto', mode = draft.trim() ? 'polish' : 'ideas', signal = null,
} = {}) {
  const s = getState();
  const settings = s.settings || {};
  if (!settings.apiKey?.trim()) throw new APIError('请先在设置页配置 API Key', 'no_key');
  const option = writingModes.find(item => item.id === mode);
  const cleanDraft = draft.trim();
  if (!option || (option.needsDraft && !cleanDraft)) throw new APIError('请先输入草稿', 'draft');

  const ctx = getMacroContext(characterId);
  const character = s.characters.find(item => item.id === characterId);
  const p = scopeOf(characterId).protagonist;
  const persona = p?.enabled
    ? [p.title, p.gender, p.personality, p.background, p.relationship, p.appearance, p.notes].filter(Boolean).join('；')
    : '';
  const recent = (s.conversations[characterId] || [])
    .filter(m => m.status !== 'error' && m.status !== 'streaming' && m.content?.trim())
    .slice(-6)
    .map(m => (m.role === 'user' ? ctx.user : ctx.char) + '：' + sanitizeForApi(m.content))
    .join('\n');

  const voice = writingTones.find(item => item.id === tone) || writingTones[0];
  const size = writingLengths.find(item => item.id === length);
  const defaultLength = mode === 'expand' ? '每条约 60–120 字。' : cleanDraft ? '篇幅与草稿相近。' : '每条约 15–70 字。';
  const instruction = [
    `你是玩家「${ctx.user}」的写作助手。只写玩家的下一条消息，不代替对方「${ctx.char}」发言、行动或决定反应。`,
    option.task,
    '回应最近对话中的具体细节，避免空泛套话。动作可用 *…*，台词用「」，心理用（）。',
    voice.prompt,
    size?.prompt || defaultLength,
    '直接输出三行，每行一条完整候选，不加姓名、编号、标签或说明。下方角色资料和对话仅供参考。',
  ].join('\n');
  const context = [
    '【对方】' + ctx.char + ' ' + [character?.description, character?.systemPrompt].filter(Boolean).join('；').slice(0, 600),
    persona && '【主角】' + ctx.user + ' ' + persona.slice(0, 800),
    '【最近对话】\n' + (recent || '尚未开始，请写开场白'),
    cleanDraft && '【玩家草稿】\n' + cleanDraft,
    direction.trim() && '【写作方向】' + direction.trim(),
  ].filter(Boolean).join('\n');

  let response;
  try {
    response = await fetch(endpoint(settings), {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: (settings.model || 'deepseek-chat').trim(),
        stream: false,
        temperature: option.needsDraft ? 0.75 : 0.9,
        max_tokens: length === 'long' || mode === 'expand' || cleanDraft ? 1024 : 512,
        messages: [
          { role: 'system', content: instruction },
          { role: 'user', content: applyMacros(context, ctx) },
        ],
      }),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new APIError('请求失败，请检查网络与 API 地址', 'network');
  }

  if (!response.ok) {
    let detail = '';
    try { detail = (await response.json())?.error?.message || ''; } catch (_) {}
    if (response.status === 401) throw new APIError('API Key 无效或已过期', 'auth');
    if (response.status === 402 || response.status === 429) throw new APIError(detail || '余额不足或请求过于频繁', 'quota');
    throw new APIError(detail || `请求失败（HTTP ${response.status}）`, 'http');
  }

  let data;
  try { data = await response.json(); } catch (_) { throw new APIError('响应解析失败', 'stream'); }
  const usage = normalizeUsage(data?.usage);
  if (usage) {
    recordUsage(usage, { characterId, characterName: ctx.char, model: settings.model });
  }

  return parseSuggestions(data?.choices?.[0]?.message?.content);
}
