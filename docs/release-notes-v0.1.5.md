# Patchouli Helper v0.1.5

**这次补上的是最实用的一条：从 jar 导入改完，能直接合并回 jar。**

## 新增：改完直接导回 jar

导出菜单第一项现在是「导回 jar（合并原模组）…」。

1. 用「从 jar / zip 导入」打开一个模组 jar，编辑器会自动记下这本书属于哪个模组、哪个书 id；
2. 随便改内容；
3. 导出 → 导出回 jar，得到 `原文件名-patched.jar`。

合并规则：

- 只替换这本书自己的文件（`book.json`、`<语言>/entries/*.json`、`<语言>/categories/*.json`），
  同 jar 里其它模组文件、贴图、类文件、`templates/`、`macros` 全部原样搬回去，字节不变；
- i18n 模式的书只合并本书的 lang key，模组自己的几百上千条翻译一个字都不动；
- zip 时间戳、压缩方式、CRC 按原条目保留，改出来的 jar 和原 jar 一样能被游戏直接加载。

如果换了工程或者忘了来源，导出时会让你重新挑一次原 jar，并检查里面确实有这本书才会动手。

## 保真度（拿真实模组逐个比过）

拿 4 个真实模组 jar 做了导入 → 改一个字 → 导回 → 逐文件比对：

| 模组 | 条目数 | 书籍 JSON 一致 | 丢文件 |
| --- | --- | --- | --- |
| touhoulittlemaid（i18n 书，17 种语言） | 5159 | 56/56 | 0 |
| croptopia:guide（7 分类 165 条目） | — | 172/173（差异是测试改动） | 0 |
| Create: Hand Made | — | 38/39（差异是测试改动） | 0 |
| EnderIO | — | 2/3（差异是测试改动） | 0 |

无关文件逐个字节比对全等，`python zipfile.testzip()` 与 `jar tf` 均通过。

顺带修掉的坑：

- **i18n 书（`book.json` 里 `i18n: true`）以前会导坏**：这种书正文其实存在 `assets/<modid>/lang/<语言>.json` 里，条目 JSON 里只是 key。现在导入时会用 lang 文件把正文还原、记住原来的 key 名，导出照原样写回，不再整本 lang 改名。
- 各语言页数不一样的条目（英文 1 页、中文 4 页），不再把这一语言里空的页导出成空白页。
- 模板页 / 未内置的页型（`altar_recipe`、`spotlight` 之类）里的字段原样保留，不会因为不能可视化编辑就被抹掉。
- `book.json` 里没建模的字段（比如 `custom_book_item`）现在也原样带回，同时「外观」里补了 `custom_book_item` 输入框。

## 其它

- 状态栏、导出菜单会显示当前关联的是哪个 jar；重新导入会覆盖关联。
- 新增 `scripts/jar-merge-check.mjs`：`node scripts/jar-merge-check.mjs <jar> out` 一键验证合并结果。
- 单元测试 18 项、浏览器端断言 35+ 项全绿。

单文件版 180 KB，双击即用，无需安装。
