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

  return {
    character: {
      name: name.slice(0, 40),
      description: shortDesc,
      systemPrompt: promptParts.join('\n\n'),
      greeting: String(d.first_mes || '').trim(),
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
