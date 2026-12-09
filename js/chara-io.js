// chara-io.js — 纯本地 SillyTavern PNG（V2 / V3）与 JSON 角色卡解析
// 只做二进制块读取与字段映射，不联网、不执行任何脚本。

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const WECHAT_HINT = '若图片经微信或社交软件转发过，请使用原图或改用 JSON 角色卡';

/** Base64 安全解码为 UTF-8 字符串（避免中文乱码） */
function decodeBase64Utf8(base64) {
  const clean = String(base64 || '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const padded = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
  const binStr = atob(padded);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/** 解析单个 PNG 文本块（支持 tEXt 与未压缩的 iTXt） */
function readPngTextChunk(type, chunkData, latin1, utf8) {
  const nullIdx = chunkData.indexOf(0);
  if (nullIdx <= 0) return null;
  const keyword = latin1.decode(chunkData.subarray(0, nullIdx)).trim().toLowerCase();
  if (keyword !== 'ccv3' && keyword !== 'chara') return null;

  if (type === 'tEXt') {
    return { keyword, text: latin1.decode(chunkData.subarray(nullIdx + 1)), isRawJson: false };
  }
  // iTXt: keyword \0 compressionFlag(1) compressionMethod(1) languageTag \0 translatedKeyword \0 text
  if (type === 'iTXt' && nullIdx + 3 < chunkData.length) {
    const compressionFlag = chunkData[nullIdx + 1];
    if (compressionFlag !== 0) return null; // 压缩 iTXt 不常见，避免额外依赖
    const langEnd = chunkData.indexOf(0, nullIdx + 3);
    if (langEnd < 0) return null;
    const transEnd = chunkData.indexOf(0, langEnd + 1);
    if (transEnd < 0) return null;
    return { keyword, text: utf8.decode(chunkData.subarray(transEnd + 1)), isRawJson: true };
  }
  return null;
}

/** 从 PNG ArrayBuffer 中提取 chara / ccv3 元数据并解析为对象 */
export function extractPngCharaJson(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 8) throw new Error('不是有效的 PNG 图片文件');
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('不是有效的 PNG 图片文件');
    }
  }

  const view = new DataView(buffer);
  const latin1 = new TextDecoder('latin1');
  const utf8 = new TextDecoder('utf-8');
  let offset = 8;
  let v2Entry = null;
  let v3Entry = null;

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = latin1.decode(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (length > bytes.length || dataEnd > bytes.length) break;

    if (type === 'tEXt' || type === 'iTXt') {
      const hit = readPngTextChunk(type, bytes.subarray(dataStart, dataEnd), latin1, utf8);
      if (hit?.keyword === 'ccv3') v3Entry = hit;
      else if (hit?.keyword === 'chara') v2Entry = hit;
    }

    if (type === 'IEND') break;
    offset = dataEnd + 4;
  }

  const picked = v3Entry || v2Entry;
  if (!picked || !picked.text?.trim()) {
    throw new Error(`未检测到角色卡数据（chara / ccv3）。${WECHAT_HINT}`);
  }

  const rawText = picked.text.trim();
  if (picked.isRawJson && rawText.startsWith('{')) {
    return JSON.parse(rawText);
  }
  try {
    return JSON.parse(decodeBase64Utf8(rawText));
  } catch (_) {
    if (rawText.startsWith('{')) return JSON.parse(rawText);
    throw new Error('角色卡元数据解码失败，文件可能已损坏');
  }
}

/** 将 SillyTavern character_book 条目映射为 scoped.worldBooks 格式 */
function normalizeCardWorldBooks(book) {
  const rawEntries = book?.entries;
  const entryList = Array.isArray(rawEntries)
    ? rawEntries
    : (rawEntries && typeof rawEntries === 'object' ? Object.values(rawEntries) : []);

  const worldBooks = [];
  const now = Date.now();
  for (let i = 0; i < entryList.length; i++) {
    const item = entryList[i];
    if (!item || !String(item.content || '').trim()) continue;
    const keysRaw = item.keys ?? item.key ?? '';
    const keysStr = Array.isArray(keysRaw) ? keysRaw.map(k => String(k || '').trim()).filter(Boolean).join(', ') : String(keysRaw || '').trim();
    const fallbackName = Array.isArray(keysRaw) ? keysRaw[0] : keysStr.split(/[,，]/)[0];
    const name = String(item.name || item.comment || fallbackName || '导入条目').trim().slice(0, 40) || '导入条目';

    worldBooks.push({
      id: `wb_imp_${now.toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      content: String(item.content).trim(),
      keys: keysStr,
      constant: Boolean(item.constant),
      builtin: false,
      enabled: item.enabled !== false && !item.disable,
      createdAt: now,
      updatedAt: now,
    });
  }
  return worldBooks;
}

/** 将 V1 / V2 / V3 角色卡对象映射为 tavo-web 角色与独立世界书 */
export function normalizeCharaCard(raw) {
  const d = (raw && raw.data && typeof raw.data === 'object') ? raw.data : raw;
  const name = String(d?.name || '').trim();
  if (!d || typeof d !== 'object' || !name) {
    throw new Error('角色卡缺少 name 字段，格式不受支持');
  }

  const promptParts = [];
  if (String(d.description || '').trim()) promptParts.push(String(d.description).trim());
  if (String(d.personality || '').trim()) promptParts.push(`【性格】\n${String(d.personality).trim()}`);
  if (String(d.scenario || '').trim()) promptParts.push(`【场景】\n${String(d.scenario).trim()}`);
  if (String(d.system_prompt || '').trim()) promptParts.push(String(d.system_prompt).trim());

  const shortDesc = String(d.creator_notes || d.personality || d.description || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);

  const firstMes = String(d.first_mes || '').trim();
  const alternateGreetings = Array.isArray(d.alternate_greetings)
    ? d.alternate_greetings
      .map(g => String(g || '').trim())
      .filter((g, i, arr) => g.length > 0 && g !== firstMes && arr.indexOf(g) === i)
    : [];
  const savedColor = d.extensions?.yetan?.color;

  return {
    character: {
      name: name.slice(0, 40),
      description: shortDesc,
      systemPrompt: promptParts.join('\n\n'),
      greeting: firstMes,
      alternateGreetings,
      ...(typeof savedColor === 'string' && /^#[0-9a-f]{3,8}$/i.test(savedColor) ? { color: savedColor } : {}),
    },
    worldBooks: normalizeCardWorldBooks(d.character_book),
  };
}

/** 统一入口：解析用户选择的 .png 或 .json 角色卡文件 */
export async function parseCharacterCardFile(file) {
  if (!file) throw new Error('没有选择角色卡文件');
  const fileName = String(file.name || '').toLowerCase();
  const isPng = file.type === 'image/png' || fileName.endsWith('.png');
  const isJson = file.type === 'application/json' || fileName.endsWith('.json');

  let raw;
  if (isPng) {
    const buffer = await file.arrayBuffer();
    raw = extractPngCharaJson(buffer);
  } else if (isJson) {
    try {
      raw = JSON.parse(await file.text());
    } catch (_) {
      throw new Error('JSON 解析失败，请确认是有效的角色卡文件');
    }
  } else {
    // 兜底：部分移动端浏览器未传 MIME 或扩展名，先探测 PNG 文件头再尝试 JSON
    const buffer = await file.arrayBuffer();
    const head = new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength));
    const looksPng = head.length === 8 && PNG_SIGNATURE.every((b, i) => head[i] === b);
    if (looksPng) {
      raw = extractPngCharaJson(buffer);
      return { ...normalizeCharaCard(raw), isPng: true };
    }
    throw new Error('仅支持 .png 角色卡或 .json 文件');
  }

  return {
    ...normalizeCharaCard(raw),
    isPng,
  };
}

// ---- SillyTavern V2 PNG 角色卡导出 ----

/** UTF-8 字符串安全转 Base64（分块处理，避免大世界书触发调用栈溢出） */
function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildPngTextChunk(keyword, text) {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(keyword);
  const textBytes = enc.encode(text);
  const dataLen = keyBytes.length + 1 + textBytes.length;

  const chunk = new Uint8Array(12 + dataLen);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, dataLen, false);
  chunk.set([116, 69, 88, 116], 4); // "tEXt"
  chunk.set(keyBytes, 8);
  chunk[8 + keyBytes.length] = 0;
  chunk.set(textBytes, 8 + keyBytes.length + 1);
  view.setUint32(8 + dataLen, crc32(chunk.subarray(4, 8 + dataLen)), false);
  return chunk;
}

function injectCharaIntoPng(pngBuffer, base64Json) {
  const src = new Uint8Array(pngBuffer);
  const view = new DataView(pngBuffer);
  const latin1 = new TextDecoder('latin1');
  let offset = 8;
  let iendOffset = -1;

  while (offset + 12 <= src.length) {
    const length = view.getUint32(offset, false);
    const type = latin1.decode(src.subarray(offset + 4, offset + 8));
    if (type === 'IEND') { iendOffset = offset; break; }
    offset += 12 + length;
  }
  if (iendOffset === -1) throw new Error('底图 PNG 结构异常，未找到 IEND 块');

  const textChunk = buildPngTextChunk('chara', base64Json);
  const out = new Uint8Array(src.length + textChunk.length);
  out.set(src.subarray(0, iendOffset), 0);
  out.set(textChunk, iendOffset);
  out.set(src.subarray(iendOffset), iendOffset + textChunk.length);
  return out;
}

async function renderBasePngBuffer(character) {
  const canvas = document.createElement('canvas');
  canvas.width = 400;
  canvas.height = 400;
  const ctx = canvas.getContext('2d');

  if (character.avatar && /^data:image\//i.test(character.avatar)) {
    await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => { ctx.drawImage(img, 0, 0, canvas.width, canvas.height); resolve(); };
      img.onerror = () => reject(new Error('角色头像加载失败'));
      img.src = character.avatar;
    });
  } else {
    ctx.fillStyle = character.color || '#2A303C';
    ctx.fillRect(0, 0, 400, 400);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.font = 'bold 160px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((character.name || '?').slice(0, 1), 200, 210);
  }

  const blob = await new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('生成 PNG 失败'))), 'image/png'));
  return blob.arrayBuffer();
}

/** 构造 SillyTavern V2 规范角色卡 JSON（同时附带 extensions.yetan.color 无损回导） */
export function buildV2CardJson(character, worldBooks = []) {
  const entries = (Array.isArray(worldBooks) ? worldBooks : [])
    .filter(w => w && w.content?.trim())
    .map((w, idx) => ({
      id: idx,
      keys: String(w.keys || '').split(/[,，|、\n]+/).map(k => k.trim()).filter(Boolean),
      secondary_keys: [],
      comment: w.name || `条目 ${idx + 1}`,
      name: w.name || `条目 ${idx + 1}`,
      content: w.content,
      constant: Boolean(w.constant),
      selective: false,
      insertion_order: 100 + idx,
      enabled: w.enabled !== false,
      position: 'before_char',
      extensions: {},
    }));

  const data = {
    name: character.name || '未命名角色',
    description: character.systemPrompt || '',
    personality: '',
    scenario: '',
    first_mes: character.greeting || '',
    mes_example: '',
    creator_notes: character.description || '',
    system_prompt: '',
    post_history_instructions: '',
    alternate_greetings: Array.isArray(character.alternateGreetings)
      ? character.alternateGreetings.filter(Boolean)
      : [],
    tags: [],
    creator: 'tavo-web',
    character_version: '1.0',
    extensions: {
      yetan: { color: character.color || '#E0B872' },
    },
  };

  if (entries.length > 0) {
    data.character_book = { name: `${data.name} - 世界书`, entries };
  }

  return {
    name: data.name,
    description: data.description,
    personality: data.personality,
    scenario: data.scenario,
    first_mes: data.first_mes,
    mes_example: '',
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data,
  };
}

/** 导出角色、多开场白与独立世界书为 SillyTavern V2 PNG 角色卡并触发下载 */
export async function exportCharacterCardPng(character, worldBooks = []) {
  const cardObj = buildV2CardJson(character, worldBooks);
  const base64Json = encodeBase64Utf8(JSON.stringify(cardObj));
  const basePngBuffer = await renderBasePngBuffer(character);
  const finalPngBytes = injectCharaIntoPng(basePngBuffer, base64Json);

  const blob = new Blob([finalPngBytes], { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = (character.name || 'character').replace(/[\\/:*?"<>|]/g, '_');
  a.href = url;
  a.download = `${safeName}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
