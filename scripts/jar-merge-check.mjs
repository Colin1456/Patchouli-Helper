// 用真实模组 jar 跑一遍「导入 → 改 → 合并导出」，输出到 out/ 供人工/脚本校验。
// 用法：node scripts/jar-merge-check.mjs <jar 路径> [输出目录]

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { listZipEntries, readZipEntry, readZip } from '../web/js/zip-reader.js';
import { importBookFiles } from '../web/js/import.js';
import { buildExport } from '../web/js/serialize.js';
import { buildPatchedJar, describePatch } from '../web/js/jar-merge.js';

const jarPath = process.argv[2];
const outDir = process.argv[3] || 'out';
if (!jarPath) {
  console.error('用法：node scripts/jar-merge-check.mjs <jar 路径> [输出目录]');
  process.exit(1);
}

const bytes = new Uint8Array(await readFile(jarPath));
const entries = listZipEntries(bytes);
const books = [...new Set(
  entries
    .map((entry) => entry.name.match(/^(?:assets|data)\/([^/]+)\/patchouli_books\/([^/]+)\//))
    .filter(Boolean)
    .map((m) => `${m[1]}:${m[2]}`),
)];
console.log(`jar: ${basename(jarPath)}  条目 ${entries.length} 个  书: ${books.join(', ') || '(无)'}`);
if (!books.length) process.exit(2);

const [modid, bookId] = books[0].split(':');
const root = `assets/${modid}/patchouli_books/${bookId}/`;

const fileMap = await readZip(bytes);
const files = [];
for (const [path, data] of fileMap) {
  const rel = path.startsWith(root) ? path.slice(root.length) : path;
  if (/\.(json|mcmeta)$/i.test(path) && (path.startsWith(root) || /patchouli_books/.test(path))) {
    files.push({ path, data: new TextDecoder('utf-8').decode(data) });
  }
  void rel;
}

// 与应用内一致：i18n 书需要 assets/<modid>/lang/*.json 才能把 key 还原成正文
const langRe = new RegExp(`^assets/${modid}/lang/([a-z0-9_]+)\\.json$`);
for (const [path, data] of fileMap) {
  if (langRe.test(path)) files.push({ path, data: new TextDecoder('utf-8').decode(data) });
}

const { project, warnings } = importBookFiles(files);
console.log(`导入：${project.modid}:${project.bookId}  分类 ${project.categories.length} 条目 ${project.entries.length} 语言 ${project.languages.join(',')}`);
if (warnings.length) console.log('导入告警：\n  - ' + warnings.join('\n  - '));

// 制造改动：改第一条目的第一页正文，另加一条新条目
const first = project.entries[0];
if (first?.pages[0]) {
  const key = first.pages[0].data.text && typeof first.pages[0].data.text === 'object' ? 'text' : 'title';
  const prev = first.pages[0].data[key];
  if (prev && typeof prev === 'object') prev[project.primaryLanguage] = `[merge-check] ${prev[project.primaryLanguage] ?? ''}`;
  console.log(`改动：条目 ${first.id} 的 ${key} 加了前缀`);
  const sample = project.entries[1]?.pages[0]?.data.text ?? first.pages[0].data.text;
  if (sample && typeof sample === 'object') {
    console.log('正文抽样：' + Object.entries(sample).map(([lang, text]) => `${lang}=${JSON.stringify(String(text).slice(0, 40))}`).join(' | '));
  }
}

const generated = buildExport(project, { mode: 'mod' }).files;
const result = await buildPatchedJar({
  sourceBytes: bytes,
  sourceName: basename(jarPath),
  project,
  generatedFiles: generated,
});

await mkdir(outDir, { recursive: true });
const outPath = join(outDir, result.fileName);
await writeFile(outPath, result.bytes);

console.log('合并结果：');
for (const line of describePatch(result.stats)) console.log(`  · ${line}`);
if (result.warnings.length) console.log('  告警：' + result.warnings.join('; '));
console.log(`原 jar ${(bytes.length / 1024).toFixed(0)} KB → 新 jar ${(result.bytes.length / 1024).toFixed(0)} KB`);
console.log(`写出：${outPath}`);
