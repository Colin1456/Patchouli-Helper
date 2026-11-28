// Imports an existing Patchouli book (mod resources / resource pack folder) back
// into the editor model. Works on a flat list of {path, data} text files.

import { createProject, newCategory, newEntry, newPage, getText, textSlots } from './model.js';
import { BOOK_FIELDS, CATEGORY_FIELDS, ENTRY_FIELDS, pageFieldsOf, PAGE_TYPES } from './schema.js';

const uniq = (list) => [...new Set(list)];

function jsonParse(text, path, warnings) {
  try {
    return JSON.parse(text);
  } catch (error) {
    warnings.push(`${path} 不是合法 JSON：${error.message}`);
    return null;
  }
}

/** Finds the book root inside a list of paths. */
function locateBook(files) {
  const bookJson = files.find((file) => /(^|\/)(data|assets)\/[^/]+\/patchouli_books\/[^/]+\/book\.json$/.test(file.path.replace(/\\/g, '/')));
  if (bookJson) {
    const path = bookJson.path.replace(/\\/g, '/');
    const match = path.match(/^(.*?)(?:data|assets)\/([^/]+)\/patchouli_books\/([^/]+)\/book\.json$/);
    if (match) {
      return {
        prefix: match[1] || '',
        modid: match[2],
        bookId: match[3],
        bookFile: bookJson,
        root: `${match[1] || ''}assets/${match[2]}/patchouli_books/${match[3]}`,
        dataRoot: `${match[1] || ''}data/${match[2]}/patchouli_books/${match[3]}`,
      };
    }
  }
  // no book.json: fall back to "assets/<ns>/patchouli_books/<book>/..." layout
  const content = files.find((file) => /assets\/[^/]+\/patchouli_books\/[^/]+\/[^/]+\/(entries|categories)\//.test(file.path.replace(/\\/g, '/')));
  if (!content) return null;
  const path = content.path.replace(/\\/g, '/');
  const match = path.match(/^(.*?)assets\/([^/]+)\/patchouli_books\/([^/]+)\//);
  if (!match) return null;
  return {
    prefix: match[1] || '',
    modid: match[2],
    bookId: match[3],
    bookFile: null,
    root: `${match[1] || ''}assets/${match[2]}/patchouli_books/${match[3]}`,
    dataRoot: `${match[1] || ''}data/${match[2]}/patchouli_books/${match[3]}`,
  };
}

const jsonToModelKey = (fields) => {
  const map = new Map();
  for (const field of fields) map.set(field.json || field.key, field);
  return map;
};

function applyFields(target, object, fields, lang) {
  const byJson = jsonToModelKey(fields);
  for (const [jsonKey, value] of Object.entries(object || {})) {
    const field = byJson.get(jsonKey);
    if (!field) continue;
    if (field.i18n) {
      const existing = typeof target[field.key] === 'object' && target[field.key] !== null ? target[field.key] : {};
      target[field.key] = { ...existing, [lang]: value };
      continue;
    }
    if (field.type === 'json') {
      target[field.key] = value;
      continue;
    }
    target[field.key] = value;
  }
}

/**
 * @param {{path: string, data: string}[]} files
 * @param {{profileId?: string}} options
 */
export function importBookFiles(files, { profileId = 'forge-1.20.1' } = {}) {
  const warnings = [];
  const book = locateBook(files);
  if (!book) {
    return { project: null, warnings: ['没有找到 patchouli_books/<book>/book.json 或 entries 目录，请确认选择的是书籍目录或资源包根目录'], found: null };
  }

  const project = createProject({ modid: book.modid, bookId: book.bookId, profileId });
  project.categories = [];
  project.entries = [];
  project.macros = [];
  project.assets = [];
  project.languages = ['en_us'];

  const bookRoot = book.root.endsWith('/') ? book.root : `${book.root}/`;

  // 每个 json 文件自己的换行风格（CRLF/LF）和结尾有没有换行。
  // 同一个模组里两种写法混着很常见，所以要逐个文件记，导出时照原样写回去。
  const jsonStyles = {};
  const styleOf = (text) => {
    const crlf = (text.match(/\r\n/g) || []).length;
    const lf = (text.match(/\n/g) || []).length;
    const tail = (text.match(/[\r\n]+$/) || [''])[0];
    return { eol: crlf > (lf - crlf) ? '\r\n' : '\n', tail, finalNewline: Boolean(tail) };
  };
  for (const file of files) {
    const path = file.path.replace(/\\/g, '/');
    if (!/\.json$/i.test(path) || typeof file.data !== 'string') continue;
    if (!path.includes(`patchouli_books/${book.bookId}/`) && !new RegExp(`^assets/${book.modid}/lang/[^/]+\\.json$`).test(path)) continue;
    jsonStyles[path] = styleOf(file.data);
  }

  // i18n（lang key）模式的书：正文里存的是 lang key，真文本在 assets/<modid>/lang/<lang>.json。
  // 不解析回来，编辑器里看到的会是一串 key，导出时还会把 key 当正文写回去，书就废了。
  const langTables = new Map();
  for (const file of files) {
    const path = file.path.replace(/\\/g, '/');
    const match = path.match(/^assets\/([^/]+)\/lang\/([a-z0-9_.-]+)\.json$/i);
    if (!match || match[1] !== book.modid) continue;
    const table = jsonParse(file.data, path, warnings);
    if (table && typeof table === 'object') langTables.set(match[2].toLowerCase(), table);
  }

  const rel = (path) => path.replace(/\\/g, '/').replace(bookRoot, '');

  // --- languages -----------------------------------------------------------
  const langs = [];
  for (const file of files) {
    const path = file.path.replace(/\\/g, '/');
    if (!path.startsWith(bookRoot)) continue;
    const rest = rel(path);
    const match = rest.match(/^([a-z0-9_.-]+)\/(entries|categories)\//);
    if (match) langs.push(match[1]);
  }
  const languages = uniq(langs.length ? langs : ['en_us']);
  project.languages = languages.length ? languages : ['en_us'];
  if (!project.languages.includes('en_us')) project.languages.unshift('en_us');
  project.primaryLanguage = project.languages.includes('en_us') ? 'en_us' : project.languages[0];

  // --- book.json -----------------------------------------------------------
  let bookJson = null;
  if (book.bookFile) {
    bookJson = jsonParse(book.bookFile.data, book.bookFile.path, warnings);
  }
  const i18nBook = Boolean(bookJson && bookJson.i18n === true);
  if (i18nBook) project.localization = 'keys';
  if (bookJson) {
    applyFields(project.book, bookJson, [...BOOK_FIELDS.identity, ...BOOK_FIELDS.appearance, ...BOOK_FIELDS.behaviour], project.primaryLanguage);
    // name/landing_text are plain strings in book.json
    if (typeof bookJson.name === 'string') project.book.name = { [project.primaryLanguage]: bookJson.name };
    if (typeof bookJson.landing_text === 'string') project.book.landingText = { [project.primaryLanguage]: bookJson.landing_text };
    project.bookJsonKeys = Object.keys(bookJson);
    project.bookOrder = Object.keys(bookJson);
    // 兜底风格：取原书文件里最常见的写法（逐文件风格见 project.jsonStyles）
    const tally = new Map();
    for (const style of Object.values(jsonStyles)) {
      const key = `${style.eol}|${style.finalNewline}`;
      tally.set(key, (tally.get(key) || 0) + 1);
    }
    const top = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]?.split('|');
    project.jsonStyle = top ? { eol: top[0], finalNewline: top[1] === 'true' } : { eol: '\n', finalNewline: false };
    project.jsonStyles = jsonStyles;
    project.bookExtra = unknownFields(project.book, bookJson, [...BOOK_FIELDS.identity, ...BOOK_FIELDS.appearance, ...BOOK_FIELDS.behaviour]);
    if (Array.isArray(Object.entries(bookJson.macros || {}))) {
      project.macros = Object.entries(bookJson.macros || {}).map(([key, value]) => ({ key, value: String(value) }));
    }
    if (bookJson.use_resource_pack === false) {
      warnings.push('原书 use_resource_pack 为 false（旧版格式），已自动改为 true。');
      project.book.useResourcePack = true;
    }
  } else {
    warnings.push('没有读到 book.json，书将使用默认设置，请手动填写书名等信息。');
  }

  // --- categories & entries ------------------------------------------------
  const categoryMap = new Map();
  const entryMap = new Map();

  const contentFiles = files
    .map((file) => ({ ...file, path: file.path.replace(/\\/g, '/') }))
    .filter((file) => file.path.startsWith(bookRoot))
    .map((file) => ({ ...file, rest: rel(file.path) }))
    .filter((file) => /^([a-z0-9_.-]+)\/(entries|categories)\/.+\.json$/.test(file.rest));

  for (const file of contentFiles) {
    const match = file.rest.match(/^([a-z0-9_.-]+)\/(entries|categories)\/(.+)\.json$/);
    if (!match) continue;
    const [, lang, kind, idPath] = match;
    const data = jsonParse(file.data, file.path, warnings);
    if (!data) continue;

    if (kind === 'categories') {
      if (!categoryMap.has(idPath)) {
        const category = newCategory(idPath);
        category.data = { ...category.data, name: {}, description: {} };
        categoryMap.set(idPath, category);
      }
      applyFields(categoryMap.get(idPath).data, data, CATEGORY_FIELDS, lang);
      if (lang === project.primaryLanguage) categoryMap.get(idPath).order = Object.keys(data);
      if (lang === project.primaryLanguage) {
        const extra = unknownFields(categoryMap.get(idPath).data, data, CATEGORY_FIELDS);
        if (Object.keys(extra).length) categoryMap.get(idPath).extra = extra;
      }
    } else {
      if (!entryMap.has(idPath)) {
        const entry = newEntry(idPath, '');
        entry.data = { ...entry.data, name: {} };
        entry.pages = [];
        entryMap.set(idPath, entry);
      }
      const entry = entryMap.get(idPath);
      applyFields(entry.data, data, ENTRY_FIELDS, lang);
      if (lang === project.primaryLanguage) entry.order = Object.keys(data);
      if (lang === project.primaryLanguage) {
        const extra = unknownFields(entry.data, data, ENTRY_FIELDS);
        if (Object.keys(extra).length) entry.extra = extra;
      }
      const categoryId = String(data.category || '').split(':').pop();
      if (categoryId) entry.category = categoryId;
      if (Array.isArray(data.pages)) {
        // 每种语言各有一份 pages：按页号合并，i18n 字段逐语言累积
        mergePages(entry, data.pages, lang, warnings);
      }
    }
  }

  project.categories = [...categoryMap.values()];
  project.entries = [...entryMap.values()].map((entry) => ({
    ...entry,
    category: entry.category || project.categories[0]?.id || '',
  }));

  // attach remaining languages' titles (already merged above through per-lang files)
  for (const entry of project.entries) {
    if (!entry.data.name || typeof entry.data.name !== 'object') entry.data.name = {};
  }

  // --- images --------------------------------------------------------------
  for (const file of files) {
    const path = file.path.replace(/\\/g, '/');
    if (!/assets\/[^/]+\/textures\/.+\.(png|jpg|jpeg)$/i.test(path)) continue;
    const match = path.match(/assets\/([^/]+)\/(textures\/.+)$/);
    if (!match) continue;
    project.assets.push({
      path: `${match[1]}:${match[2]}`,
      base64: file.base64 ? file.data : null,
      source: path,
    });
  }

  // i18n 书：正文里存的是 lang key，用 lang 表把 key 换成真文本，并把其他语言的译文一起填进来
  if (i18nBook) {
    const filled = resolveLangKeys(project, langTables, warnings);
    if (filled) warnings.push(`原书开启了 i18n（lang key）模式：已用 lang 文件还原 ${filled} 处正文，导出时会重新生成 keys。`);
    else warnings.push('原书开启了 i18n（lang key）模式，但没找到对应 lang 文件，正文现在还是 key。');
  }

  if (!project.categories.length) {
    project.categories.push(newCategory('basics', { name: { en_us: 'Basics' }, description: { en_us: '' } }));
    warnings.push('没有读到任何分类，已创建一个空分类。');
  }

  // pages of entries in other languages are not merged: keep the primary one
  for (const entry of project.entries) {
    if (!entry.pages.length) {
      entry.pages.push(newPage('patchouli:text', { text: { [project.primaryLanguage]: '' } }));
    }
  }

  void getText;
  void PAGE_TYPES;
  void pageFieldsOf;
  return { project, warnings, found: book };
}


/**
 * 把某个语言的 pages 合并进已有页面数组：同页号合并字段，
 * 文本类字段（{lang: text}）按语言累积，非文本字段以先到者为准。
 */
function mergePages(entry, rawPages, lang, warnings) {
  rawPages.forEach((rawPage, index) => {
    const incoming = importPage(rawPage, lang, warnings);
    const target = entry.pages[index];
    if (!target) {
      entry.pages[index] = incoming;
      return;
    }
    for (const [key, value] of Object.entries(incoming.data)) {
      const isLangMap = value !== null && typeof value === 'object' && !Array.isArray(value);
      const current = target.data[key];
      if (isLangMap) {
        const merged = current !== null && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
        Object.assign(merged, value);
        target.data[key] = merged;
      } else if (current === undefined || current === null || current === '') {
        target.data[key] = value;
      }
    }
  });
}

/** book.json / 分类 / 条目里我们没建模的字段，原样收着，导出时写回去。 */
function unknownFields(holder, object, fields) {
  const known = new Set();
  for (const field of fields) known.add(field.json || field.key);
  const dataKeys = new Set(Object.keys(holder || {}));
  const extra = {};
  for (const [key, value] of Object.entries(object || {})) {
    if (key === 'type' || known.has(key)) continue;
    if (dataKeys.has(key)) continue; // 就是 holder 上的同名数据字段，别重复收
    extra[key] = value;
  }
  return extra;
}

function importPage(rawPage, lang, warnings) {
  if (typeof rawPage === 'string') {
    return newPage('patchouli:text', { text: { [lang]: rawPage } });
  }
  const type = String(rawPage.type || 'patchouli:text').includes(':') ? rawPage.type : `patchouli:${rawPage.type}`;
  const page = newPage(type, {});
  // 原书可能写成无命名空间的 'spotlight'（Patchouli 会自动补 patchouli:），导出时照原样写回
  if (typeof rawPage.type === 'string' && rawPage.type !== type) page.rawType = rawPage.type;
  // 记住原文件的 key 顺序，导出时照同样顺序写，方便和原文件直接 diff
  page.order = Object.keys(rawPage);
  const fields = pageFieldsOf(type);
  for (const field of fields) {
    const jsonKey = field.json || field.key;
    if (!(jsonKey in rawPage)) continue;
    const value = rawPage[jsonKey];
    if (field.i18n) {
      page.data[field.key] = { [lang]: value };
      continue;
    }
    page.data[field.key] = value;
  }
  // 认不出的字段（模板页自己的字段、或内置页型里我们没建模的字段）原样留着，导出时写回去
  const consumed = new Set(fields.map((field) => field.json || field.key));
  const extra = {};
  for (const [key, value] of Object.entries(rawPage)) {
    if (key === 'type' || consumed.has(key)) continue;
    extra[key] = value;
  }
  if (Object.keys(extra).length) page.extra = extra;
  if (!PAGE_TYPES[type]) {
    warnings.push(`页型 ${type} 不是内置页型（可能是模板页）：字段已原样保留，只是不能可视化编辑。`);
  }
  return page;
}

/**
 * i18n 书的 key → 正文还原。
 *
 * Patchouli 的 i18n 模式把正文替换成 lang key（如 patchouli.<modid>.book.entries.a.name），
 * 真文本在 assets/<modid>/lang/<lang>.json。这里逐个文本槽位查表：
 * 命中的槽位把每种语言都填上，顺带把语言开关里缺的语言补进来。
 */
function resolveLangKeys(project, langTables, warnings) {
  if (!langTables.size) return 0;
  const primary = project.primaryLanguage || 'en_us';
  const languages = [...langTables.keys()];
  let filled = 0;
  const hitLangs = new Set();

  for (const { holder, key, slotId } of textSlots(project)) {
    const raw = holder[key];
    if (!raw || typeof raw !== 'object') continue;
    const candidate = raw[primary] ?? Object.values(raw).find((v) => typeof v === 'string' && v);
    if (typeof candidate !== 'string') continue;

    let matched = false;
    const next = { ...raw };
    for (const lang of languages) {
      const text = langTables.get(lang)?.[candidate];
      if (typeof text !== 'string' || !text.trim()) continue;
      next[lang] = text;
      matched = true;
      hitLangs.add(lang);
    }
    if (!matched) continue;
    holder[key] = next;
    // 记住原来的 key：导出时照原样写回，避免整本 lang 改名
    if (slotId) {
      project.langKeys = project.langKeys || {};
      project.langKeys[slotId] = candidate;
    }
    filled += 1;
  }

  if (filled) {
    for (const lang of hitLangs) if (!project.languages.includes(lang)) project.languages.push(lang);
    project.languages.sort((a, b) => (a === 'en_us' ? -1 : b === 'en_us' ? 1 : 0));
  }
  return filled;
}
