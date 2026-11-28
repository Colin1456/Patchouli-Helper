// 把编辑结果合并回原始 .jar —— 「导入 → 修改 → 导出回同一个 jar」。
//
// 原则：
// 1. 只替换「我们负责生成」的文件（书籍的 categories/entries JSON 与 data 侧 book.json）；
// 2. 其余条目（class、manifest、templates/、贴图、别的模组内容）字节级原样搬运，
//    不重新压缩、不改时间戳，避免把上百 MB 的 jar 全量重压一遍；
// 3. 编辑器里删掉的条目，对应的旧 json 会被移除（否则游戏里还会看到它）；
// 4. i18n（lang key）模式下，把本书的 key 合并进已有的 lang 文件，保留别的 mod 的 key。

import { buildZip } from './zip.js';
import { listZipEntries, readZipEntry, readZipEntryRaw } from './zip-reader.js';
import { base64ToBytes } from './util.js';

const stripSlash = (path) => String(path).replace(/^\/+/, '');
const decode = (data) => (typeof data === 'string' ? data : new TextDecoder('utf-8').decode(data));

/** 这本书在包里的三个相关目录。 */
export function bookRoots(modid, bookId) {
  return {
    assets: `assets/${modid}/patchouli_books/${bookId}/`,
    data: `data/${modid}/patchouli_books/${bookId}/`,
    lang: `assets/${modid}/lang/`,
  };
}

/** 这个条目是不是「我们会重新生成」的那类文件。 */
export function isRegenerated(name, roots) {
  if (name.startsWith(roots.data)) {
    return stripSlash(name.slice(roots.data.length)) === 'book.json';
  }
  if (name.startsWith(roots.assets)) {
    const rel = name.slice(roots.assets.length);
    // <lang>/entries/xxx.json 与 <lang>/categories/xxx.json
    // 注意 templates/ 不在此列 —— 模板页原样保留
    return /^[a-z0-9_.-]+\/(entries|categories)\/.+\.json$/i.test(rel);
  }
  return false;
}

/** 判断一个 jar/zip 里是否有这本书（用户重新选文件时校验用）。 */
export function jarHasBook(bytes, modid, bookId) {
  const roots = bookRoots(modid, bookId);
  return listZipEntries(bytes).some(
    (entry) => entry.name.startsWith(roots.assets) || entry.name.startsWith(roots.data),
  );
}

/** 把旧 lang 文件里属于这本书的 key 摘掉，再并入新内容，保持原有 key 顺序。 */
/** project.langKeys 里那些「沿用原书」的 key 的公共命名空间前缀。 */
function inheritedLangPrefix(project) {
  const keys = Object.values(project.langKeys || {}).filter((key) => typeof key === 'string' && key);
  if (keys.length < 2) return '';
  let common = keys[0];
  for (const key of keys.slice(1)) {
    let i = 0;
    while (i < common.length && i < key.length && common[i] === key[i]) i += 1;
    common = common.slice(0, i);
    if (!common) return '';
  }
  const cut = common.lastIndexOf('.');
  if (cut <= 0) return '';
  const prefix = common.slice(0, cut);
  return prefix.split('.').length >= 3 ? prefix : '';
}

function mergeLangJson(existingText, incomingText, ownPrefixes, label, warnings) {
  let existing = null;
  try {
    existing = JSON.parse(existingText);
  } catch {
    warnings.push(`${label} 原名不是合法 JSON，已整体替换（其中其他 mod 的 key 可能丢失）`);
    return incomingText;
  }
  if (!existing || typeof existing !== 'object') return incomingText;

  let incoming = null;
  try {
    incoming = JSON.parse(incomingText);
  } catch {
    warnings.push(`${label} 生成内容解析失败，已保留原名`);
    return existingText;
  }

  // 原位替换：原本就有的 key 保持原来位置和顺序，只有新增的 key 追加到末尾
  const merged = {};
  for (const [key, value] of Object.entries(existing)) {
    const own = ownPrefixes.some((prefix) => key.startsWith(prefix));
    if (own) {
      if (key in incoming) merged[key] = incoming[key];
      continue;
    }
    merged[key] = value;
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (!(key in merged)) merged[key] = value;
  }

  // 换行风格跟原文件一致（有的模组 lang 文件结尾是 CRLF），别凭空多出 / 改掉换行
  const crlf = (existingText.match(/\r\n/g) || []).length;
  const lf = (existingText.match(/\n/g) || []).length;
  const eol = crlf > (lf - crlf) ? '\r\n' : '\n';
  const tail = (existingText.match(/[\r\n]+$/) || [''])[0];
  let text = JSON.stringify(merged, null, 2);
  if (eol !== '\n') text = text.replace(/\n/g, eol);
  return text + tail;
}

/**
 * 合并导出。
 * @param {object} options
 * @param {Uint8Array} options.sourceBytes 原始 jar 字节
 * @param {string} options.sourceName 原始文件名（用来推导输出名）
 * @param {object} options.project 当前工程
 * @param {{path: string, data?: string, base64?: boolean}[]} options.generatedFiles buildExport(mode:'mod').files
 */
export async function buildPatchedJar({ sourceBytes, sourceName, project, generatedFiles, now = new Date() }) {
  const roots = bookRoots(project.modid, project.bookId);
  const entries = listZipEntries(sourceBytes);
  const warnings = [];

  const hasBook = entries.some(
    (entry) => entry.name.startsWith(roots.assets) || entry.name.startsWith(roots.data),
  );
  if (!hasBook) {
    throw new Error(`这个包里没有 ${project.modid}:${project.bookId}，请选择包含这本书的 jar`);
  }

  const generatedByPath = new Map();
  for (const file of generatedFiles) generatedByPath.set(stripSlash(file.path), file);

  const originalNames = new Set(entries.filter((entry) => !entry.name.endsWith('/')).map((entry) => entry.name));
  const kept = [];
  const langToMerge = new Map();
  const stats = { kept: 0, replaced: 0, added: 0, removed: 0, mergedLang: 0 };

  for (const entry of entries) {
    const name = entry.name;
    if (name.endsWith('/')) continue; // 目录条目省略：文件路径本身已表达层级

    const regenerated = isRegenerated(name, roots);
    if (regenerated) {
      if (generatedByPath.has(name)) stats.replaced += 1;
      else stats.removed += 1; // 编辑器里删掉了这个条目/分类
      continue;
    }

    if (name.startsWith(roots.lang) && /\.json$/i.test(name) && generatedByPath.has(name)) {
      langToMerge.set(name, entry);
      continue;
    }

    if (generatedByPath.has(name)) {
      stats.replaced += 1;
      continue;
    }

    kept.push({
      path: name,
      payload: readZipEntryRaw(sourceBytes, entry),
      method: entry.method,
      crc: entry.crc,
      size: entry.size,
      time: entry.time,
      date: entry.date,
    });
    stats.kept += 1;
  }

  const ownPrefixes = [
    `${project.modid}.patchouli.${project.bookId}`,
    `item.${project.modid}.patchouli.${project.bookId}`,
  ];
  // 从 jar 导入的书沿用它原来的 key 命名空间（如 patchouli.<modid>.book.*），
  // 合并时也要把它们算成本书自己的 key，才能把已经不存在的旧 key 清掉。
  const inherited = inheritedLangPrefix(project);
  if (inherited) ownPrefixes.push(inherited);
  const pending = [];

  for (const [path, file] of generatedByPath) {
    let data = file.base64 ? base64ToBytes(file.data) : file.data;

    const existing = langToMerge.get(path);
    if (existing) {
      const text = decode(await readZipEntry(sourceBytes, existing));
      data = mergeLangJson(text, decode(data), ownPrefixes, path, warnings);
      stats.mergedLang += 1;
    }

    pending.push({ path, data });
    if (!originalNames.has(path)) stats.added += 1;
  }

  const bytes = await buildZip([...kept, ...pending], { date: now });
  const base = String(sourceName || `${project.modid}-${project.bookId}.jar`).replace(/\.(jar|zip)$/i, '');
  return { bytes, fileName: `${base}-patched.jar`, stats, warnings };
}

/** 导出后给用户看的摘要。 */
export function describePatch(stats) {
  return [
    `原样保留 ${stats.kept} 个文件（class / manifest / templates / 贴图等）`,
    `替换 ${stats.replaced} 个书籍文件（categories、entries、book.json）`,
    stats.removed ? `移除 ${stats.removed} 个已删除的条目/分类文件` : null,
    stats.mergedLang ? `合并 ${stats.mergedLang} 个 lang 文件（只改这本书的 key）` : null,
    `新增 ${stats.added} 个文件`,
  ].filter(Boolean);
}
