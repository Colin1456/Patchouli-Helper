// Turns the in-memory project into real Patchouli files.
//
// Verified layout (Patchouli 1.20.1 / 1.21.x):
//   data/<modid>/patchouli_books/<book>/book.json          ← book declaration (data side!)
//   assets/<modid>/patchouli_books/<book>/<lang>/...       ← categories / entries / pages
//   assets/<modid>/lang/<lang>.json                        ← only in i18n (lang key) mode
//
// A resource pack cannot declare a book, so exporting a *new* book as packs
// produces two archives: <name>-resourcepack.zip and <name>-datapack.zip.

import { getProfile } from './profiles.js';
import { getText, bookResourceId, createBook, textHasContent } from './model.js';
import { ALL_BOOK_FIELDS, CATEGORY_FIELDS, ENTRY_FIELDS, pageFieldsOf, PAGE_TYPES } from './schema.js';

const BOOK_PRISTINE = createBook();

const FALLBACK_LANG = 'en_us';

const clean = (value) => (typeof value === 'string' ? value.trim() : value);
const pathJoin = (...parts) => parts.filter(Boolean).join('/').replace(/\/+/g, '/');
const sanitizeIdPath = (id) => String(id).replace(/^\/+|\/+$/g, '').replace(/\\/g, '/');

/** True when this language really has its own text for a field. */
function hasOwnText(holder, key, lang) {
  const raw = holder?.[key];
  if (typeof raw === 'string') return raw.trim() !== '';
  return Boolean(raw && typeof raw === 'object' && String(raw[lang] ?? '').trim() !== '');
}

/** Base of generated lang keys: "<modid>.patchouli.<book>" */
const langKeyBase = (project) => `${project.modid}.patchouli.${project.bookId}`;
export const bookNameKey = (project) => `item.${bookResourceId(project)}.name`;
export const bookLandingKey = (project) => `item.${bookResourceId(project)}.landing`;

/**
 * 从 jar 导入的书会带来它自己的 lang key（如 patchouli.<modid>.book.entries.a.name）。
 * 这里优先沿用原 key，避免导回 jar 时整本 lang 命名空间被改名。
 */
export function langKeyFor(project, slotId, fallbackKey) {
  const custom = project?.langKeys?.[slotId];
  return typeof custom === 'string' && custom.trim() ? custom : fallbackKey;
}

/** holder -> { field -> key }，让各序列化函数拿到「这本书真正使用的 key」。 */
function keyIndexOf(project) {
  const map = new WeakMap();
  for (const slot of langKeySlots(project)) {
    const bucket = map.get(slot.holder) || {};
    bucket[slot.field] = slot.key;
    map.set(slot.holder, bucket);
  }
  return map;
}

const pickKey = (keys, holder, field, fallback) => (keys && keys.get(holder)?.[field]) || fallback;

export const categoryFileName = (category) => `categories/${sanitizeIdPath(category.id)}.json`;
export const entryFileName = (entry) => `entries/${sanitizeIdPath(entry.id)}.json`;

/* ------------------------------------------------------------------ pages */

function serializePage(project, entry, page, pageIndex, lang, ctx) {
  const out = { type: page.rawType || page.type };
  // 导入时原样收下的未识别字段（模板页字段等）先铺一遍，下面已建模的字段再覆盖
  if (page.extra && typeof page.extra === 'object') Object.assign(out, page.extra);
  const data = page.data || {};
  const keyPrefix = `${langKeyBase(project)}.entry.${entry.id}.page${pageIndex + 1}`;

  for (const field of pageFieldsOf(page.type)) {
    const jsonKey = field.json || field.key;
    if (field.i18n) {
      if (ctx.i18nKeys) {
        if (!textHasContent(data[field.key]) && !field.required) continue;
        out[jsonKey] = pickKey(ctx.keys, data, field.key, `${keyPrefix}.${jsonKey}`);
        continue;
      }
      const value = getText(data, field.key, lang);
      if (!value && !field.required) continue;
      out[jsonKey] = value;
      continue;
    }
    if (field.type === 'bool') {
      const fallback = field.default ?? false;
      const value = data[field.key] === undefined || data[field.key] === null || data[field.key] === ''
        ? fallback
        : Boolean(data[field.key]);
      if (value !== fallback) out[jsonKey] = value;
      continue;
    }
    if (field.type === 'int' || field.type === 'float') {
      const raw = data[field.key];
      if (raw === undefined || raw === null || raw === '') continue;
      const num = Number(raw);
      if (!Number.isFinite(num)) continue;
      // 与页型默认值相同就不写：Patchouli 缺省时本来就用这个值，写出来只是往 jar 里加噪音
      if (num === Number(field.default ?? 0)) continue;
      out[jsonKey] = field.type === 'int' ? Math.round(num) : num;
      continue;
    }
    if (field.type === 'stringlist' || field.type === 'entrylist') {
      const list = Array.isArray(data[field.key])
        ? data[field.key].map((v) => String(v).trim()).filter(Boolean)
        : [];
      if (!list.length && !field.required) continue;
      out[jsonKey] = list;
      continue;
    }
    if (field.type === 'json') {
      const raw = data[field.key];
      if (raw === undefined || raw === null || raw === '') continue;
      out[jsonKey] = raw;
      continue;
    }
    const value = clean(data[field.key]);
    if (value || field.required) out[jsonKey] = value;
  }

  // multiblock: multiblock_id and multiblock are mutually exclusive
  if (page.type === 'patchouli:multiblock') {
    if (out.multiblock_id && out.multiblock) delete out.multiblock_id;
    if (!out.multiblock_id && !out.multiblock) delete out.multiblock;
  }
  return reorder(out, page.order);
}

/* --------------------------------------------------------------- category */

export function serializeCategory(project, category, lang, ctx = {}) {
  // 我们没建模的字段（导入时收在 extra 里）先铺一遍，后面已知字段再覆盖
  const out = { ...(category.extra || {}) };
  const keyBase = `${langKeyBase(project)}.category.${category.id}`;
  for (const field of CATEGORY_FIELDS) {
    const jsonKey = field.json;
    if (field.i18n) {
      if (ctx.i18nKeys) {
        if (!textHasContent(category.data?.[field.key]) && !field.required) continue;
        out[jsonKey] = pickKey(ctx.keys, category.data, field.key, `${keyBase}.${jsonKey}`);
        continue;
      }
      const value = getText(category.data, field.key, lang);
      if (!value && !field.required) continue;
      out[jsonKey] = value;
      continue;
    }
    if (field.type === 'bool') {
      if (category.data?.[field.key]) out[jsonKey] = true;
      continue;
    }
    if (field.type === 'int') {
      const raw = category.data?.[field.key];
      if (raw === '' || raw === undefined || raw === null || !Number.isFinite(Number(raw))) continue;
      out[jsonKey] = Math.round(Number(raw));
      continue;
    }
    const value = clean(category.data?.[field.key]);
    if (value) out[jsonKey] = value;
  }
  return reorder(out, category.order);
}

/** 除 i18n 文本字段外，这一页是否还有自己的内容（物品、配方、实体……）。 */
function pageHasPayload(page) {
  for (const field of pageFieldsOf(page.type)) {
    if (field.i18n) continue;
    const value = page.data?.[field.key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && !value.trim()) continue;
    if (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length) continue;
    if (Array.isArray(value) && !value.length) continue;
    return true;
  }
  return Boolean(page.extra && Object.keys(page.extra).length);
}

/** 这一页在给定语言里有没有正文（只看各语言自己的文本，不看回退）。 */
function pageHasText(page, langs) {
  for (const field of pageFieldsOf(page.type)) {
    if (!field.i18n) continue;
    const raw = page.data?.[field.key];
    if (typeof raw === 'string') {
      if (raw.trim()) return true;
      continue;
    }
    if (raw && langs.some((code) => String(raw[code] ?? '').trim())) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ entry */

export function serializeEntry(project, entry, lang, ctx = {}) {
  const out = { ...(entry.extra || {}) };
  const keyBase = `${langKeyBase(project)}.entry.${entry.id}`;
  out.name = ctx.i18nKeys
    ? pickKey(ctx.keys, entry.data, 'name', `${keyBase}.name`)
    : getText(entry.data, 'name', lang);
  out.icon = clean(entry.data?.icon) || 'minecraft:paper';
  const categoryId = entry.category || '';
  out.category = String(categoryId).includes(':') ? categoryId : `${project.modid}:${categoryId}`;
  const rawSortnum = entry.data?.sortnum;
  if (rawSortnum !== '' && rawSortnum !== undefined && rawSortnum !== null && Number.isFinite(Number(rawSortnum))) {
    out.sortnum = Math.round(Number(rawSortnum));
  }

  for (const field of ENTRY_FIELDS) {
    if (field.key === 'name' || field.key === 'icon' || field.key === 'sortnum') continue;
    const jsonKey = field.json;
    if (field.type === 'bool') {
      if (entry.data?.[field.key]) out[jsonKey] = true;
      continue;
    }
    if (field.type === 'int') {
      const num = Number(entry.data?.[field.key] ?? 0);
      if (Number.isFinite(num) && num !== 0) out[jsonKey] = Math.round(num);
      continue;
    }
    const value = clean(entry.data?.[field.key]);
    if (value) out[jsonKey] = value;
  }

  const mappings = entry.data?.extraRecipeMappings;
  if (mappings && typeof mappings === 'object' && Object.keys(mappings).length) {
    out.extra_recipe_mappings = mappings;
  }

  // 各语言的页面数量可能本来就不一样（中文 4 页、英文 1 页），
  // 这一语言既没正文又没别的内容的页就别写出去，免得导出后凭空多出空白页。
  const textLangs = ctx.i18nKeys ? project.languages || [] : [lang];
  const pages = [];
  (entry.pages || []).forEach((page, index) => {
    if (!pageHasPayload(page) && !pageHasText(page, textLangs)) return;
    pages.push(serializePage(project, entry, page, index, lang, ctx));
  });
  out.pages = pages;
  return reorder(out, entry.order);
}

/* ------------------------------------------------------------------- book */

export function serializeBook(project, lang, { i18nKeys = false } = {}) {
  const book = project.book || {};
  const out = {};
  const keys = i18nKeys ? keyIndexOf(project) : null;
  out.name = i18nKeys ? pickKey(keys, book, 'name', bookNameKey(project)) : getText(book, 'name', lang) || 'Guide Book';
  out.landing_text = i18nKeys ? pickKey(keys, book, 'landingText', bookLandingKey(project)) : getText(book, 'landingText', lang);
  if (i18nKeys) {
    out.version = clean(book.version) || '0';
    if (clean(book.subtitle?.[FALLBACK_LANG]) || Object.values(book.subtitle || {}).some((v) => String(v || '').trim())) {
      out.subtitle = pickKey(keys, book, 'subtitle', `${langKeyBase(project)}.subtitle`);
    }
  }

  // 从 jar 导入时记下原 book.json 的字段集合：原来没写的字段只要没被改过，就继续不写，
  // 免得导回 jar 时 book.json 里凭空多出一堆默认值。
  const declared = Array.isArray(project.bookJsonKeys) ? new Set(project.bookJsonKeys) : null;
  const untouched = (field, value) => Boolean(declared)
    && !declared.has(field.json)
    && field.key in BOOK_PRISTINE
    && value === BOOK_PRISTINE[field.key];

  for (const field of ALL_BOOK_FIELDS) {
    const jsonKey = field.json;
    if (field.i18n) {
      if (i18nKeys) continue; // already handled above (key form)
      const value = getText(book, field.key, lang);
      if (value) out[jsonKey] = value;
      continue;
    }
    if (field.type === 'bool') {
      const fallback = field.default ?? false;
      const raw = book[field.key];
      const value = raw === undefined || raw === null ? fallback : Boolean(raw);
      if (untouched(field, Boolean(raw))) continue;
      out[jsonKey] = value;
      continue;
    }
    if (field.type === 'int' || field.type === 'float') {
      const raw = book[field.key];
      if (raw !== undefined && raw !== null && raw !== '') {
        if (untouched(field, raw)) continue;
        out[jsonKey] = Number(raw);
      }
      continue;
    }
    const value = clean(book[field.key]);
    if (value) {
      if (untouched(field, value)) continue;
      out[jsonKey] = value;
    }
  }

  // Patchouli refuses to load a book from data/ without this flag.
  out.use_resource_pack = true;
  if (i18nKeys) out.i18n = true;
  // 新工程补个 version；从模组导入的书照原样，别凭空多一个字段
  if (!out.version && !project.bookJsonKeys) out.version = '0';
  return reorder(out, project.bookOrder);
}

/* -------------------------------------------------------- lang key support */

/** Every localized text in the project, with the lang key used in i18n mode. */
export function* langKeySlots(project) {
  const base = langKeyBase(project);
  const slot = (slotId, holder, field, fallbackKey, label) =>
    ({ slotId, key: langKeyFor(project, slotId, fallbackKey), holder, field, label });

  yield slot('book.name', project.book, 'name', bookNameKey(project), '书名');
  yield slot('book.landing_text', project.book, 'landingText', bookLandingKey(project), '首页文本');
  const subtitle = project.book?.subtitle;
  if (subtitle && Object.values(subtitle).some((v) => String(v || '').trim())) {
    yield slot('book.subtitle', project.book, 'subtitle', `${base}.subtitle`, '副标题');
  }
  for (const category of project.categories) {
    yield slot(`category.${category.id}.name`, category.data, 'name', `${base}.category.${category.id}.name`, `分类 ${category.id} 名称`);
    yield slot(`category.${category.id}.description`, category.data, 'description', `${base}.category.${category.id}.description`, `分类 ${category.id} 描述`);
  }
  for (const entry of project.entries) {
    yield slot(`entry.${entry.id}.name`, entry.data, 'name', `${base}.entry.${entry.id}.name`, `条目 ${entry.id} 名称`);
    for (const [index, page] of (entry.pages || []).entries()) {
      for (const field of pageFieldsOf(page.type)) {
        if (!field.i18n) continue;
        const jsonKey = field.json || field.key;
        yield slot(
          `entry.${entry.id}.page${index + 1}.${jsonKey}`,
          page.data,
          field.key,
          `${base}.entry.${entry.id}.page${index + 1}.${jsonKey}`,
          `条目 ${entry.id} 第 ${index + 1} 页「${field.label}」`,
        );
      }
    }
  }
}

export function buildLangFile(project, lang) {
  const out = {};
  for (const slot of langKeySlots(project)) {
    // 只写这个语言自己的文本：缺翻译时让游戏按 key 回退到 en_us，
    // 不要把我们回退出来的英文写进别的语言文件（那样会把英文钉死）。
    const own = slot.holder?.[slot.field];
    const text = typeof own === 'string' ? own : own && typeof own === 'object' ? own[lang] : '';
    if (!String(text ?? '').trim()) continue;
    out[slot.key] = text;
  }
  return out;
}

/* ------------------------------------------------------------ export files */

export function categoryHasText(category, lang) {
  return ['name', 'description'].some((key) => hasOwnText(category.data, key, lang));
}

export function entryHasText(entry, lang) {
  if (hasOwnText(entry.data, 'name', lang)) return true;
  return (entry.pages || []).some((page) =>
    pageFieldsOf(page.type).some((field) => field.i18n && hasOwnText(page.data, field.key, lang)),
  );
}

/** Content files (everything under assets/<modid>). */
export function serializeContent(project, { langs = null } = {}) {
  const i18nKeys = project.localization === 'keys' || Boolean(project.book?.i18n);
  const bookRoot = `assets/${project.modid}/patchouli_books/${project.bookId}`;
  const ctx = { i18nKeys, keys: i18nKeys ? keyIndexOf(project) : null };
  const files = [];
  const skippedLangs = [];

  const requested = (langs && langs.length ? langs : project.languages).slice();
  const ordered = [FALLBACK_LANG, ...requested.filter((l) => l !== FALLBACK_LANG)];
  const activeLangs = i18nKeys ? [FALLBACK_LANG] : ordered;

  for (const lang of activeLangs) {
    const isFallback = lang === FALLBACK_LANG;
    let emitted = 0;

    for (const category of project.categories) {
      if (!isFallback && !categoryHasText(category, lang)) continue;
      files.push({
        path: pathJoin(bookRoot, lang, categoryFileName(category)),
        data: jsonText(
          project,
          serializeCategory(project, category, lang, ctx),
          pathJoin(bookRoot, lang, categoryFileName(category)),
        ),
      });
      emitted += 1;
    }
    for (const entry of project.entries) {
      if (!isFallback && !entryHasText(entry, lang)) continue;
      files.push({
        path: pathJoin(bookRoot, lang, entryFileName(entry)),
        data: jsonText(
          project,
          serializeEntry(project, entry, lang, ctx),
          pathJoin(bookRoot, lang, entryFileName(entry)),
        ),
      });
      emitted += 1;
    }
    if (!isFallback && !emitted) skippedLangs.push(lang);
  }

  if (i18nKeys) {
    for (const lang of project.languages) {
      const langFile = buildLangFile(project, lang);
      const hasContent = Object.values(langFile).some((v) => String(v ?? '').trim());
      if (!hasContent) continue;
      files.push({
        path: `assets/${project.modid}/lang/${lang}.json`,
        data: jsonText(project, langFile, `assets/${project.modid}/lang/${lang}.json`),
      });
    }
  }

  for (const asset of project.assets || []) {
    const resPath = String(asset.path || '').trim();
    if (!resPath) continue;
    const [ns, ...rest] = resPath.split(':');
    const rel = rest.join(':');
    if (!rel) continue;
    files.push({ path: `assets/${ns}/${rel}`, data: asset.base64, base64: true });
  }

  return { files, skippedLangs };
}

/** 按原文件的 key 顺序重排，让我们生成的字段顺序和原文件一致。 */
function reorder(out, order) {
  if (!Array.isArray(order) || !order.length) return out;
  const result = {};
  for (const key of order) if (Object.prototype.hasOwnProperty.call(out, key)) result[key] = out[key];
  for (const key of Object.keys(out)) if (!(key in result)) result[key] = out[key];
  return result;
}

/**
 * 按工程记住的格式把 JSON 序列化成文本：换行风格跟原书一致，
 * 原书末尾没有换行就也不加（新建工程默认不加）。
 */
function jsonText(project, value, path = null) {
  const style = (path && project?.jsonStyles?.[path]) || project?.jsonStyle || null;
  const eol = style?.eol === '\r\n' ? '\r\n' : '\n';
  let text = JSON.stringify(value, null, 2);
  if (eol !== '\n') text = text.replace(/\n/g, eol);
  if (style && typeof style.tail === 'string') return text + style.tail;
  return style?.finalNewline ? text + eol : text;
}

export const bookJsonPath = (project) => `data/${project.modid}/patchouli_books/${project.bookId}/book.json`;

export function packMeta({ description, packFormat, supportedFormats = null }) {
  const pack = { description, pack_format: packFormat };
  if (supportedFormats && supportedFormats.length) {
    pack.supported_formats = {
      min_inclusive: supportedFormats[0],
      max_inclusive: supportedFormats[supportedFormats.length - 1],
    };
  }
  return JSON.stringify({ pack }, null, 2) + '\n';
}

/**
 * Full export plan.
 * @param {object} project
 * @param {{mode?: 'resourcepack'|'mod', langs?: string[]}} options
 */
export function buildExport(project, { mode = 'resourcepack', langs = null } = {}) {
  const profile = getProfile(project.profileId);
  const i18nKeys = project.localization === 'keys' || Boolean(project.book?.i18n);
  const lang = project.primaryLanguage || FALLBACK_LANG;
  const { files: contentFiles, skippedLangs } = serializeContent(project, { langs });
  const bookJson = jsonText(project, serializeBook(project, lang, { i18nKeys }), bookJsonPath(project));
  const description = `${project.meta?.name || project.bookId} (${profile.mc} Patchouli)`;

  if (mode === 'mod') {
    return { mode, files: [{ path: bookJsonPath(project), data: bookJson }, ...contentFiles], skippedLangs, profile };
  }

  const resourcePackFiles = [
    {
      path: 'pack.mcmeta',
      data: packMeta({
        description,
        packFormat: profile.resourcePackFormat,
        supportedFormats: profile.supportsSupportedFormats ? [profile.resourcePackFormat] : null,
      }),
    },
    ...contentFiles,
  ];
  const dataPackFiles = [
    {
      path: 'pack.mcmeta',
      data: packMeta({
        description: `${description} (data)`,
        packFormat: profile.dataPackFormat,
        supportedFormats: profile.supportsSupportedFormats ? [profile.dataPackFormat] : null,
      }),
    },
    { path: bookJsonPath(project), data: bookJson },
  ];
  return { mode, resourcePackFiles, dataPackFiles, skippedLangs, profile };
}

export const pageTypeLabel = (type) => PAGE_TYPES[type]?.label || type;
