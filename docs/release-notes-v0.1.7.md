# Patchouli Helper v0.1.7

**这次修的是「导入 / 导出菜单点一次就失灵」。**

## 修了什么

顶栏是 `overflow-x` 滚动容器，又带 `backdrop-filter`，会把 `position: fixed` 的浮层裁掉，
所以下拉菜单第一次打开时会被搬到 `<body>` 下面。搬是搬对了，但打开逻辑还在原来的 dropdown
里找菜单——`querySelector` 找不到已经不在它内部的节点，于是「有触发器、没菜单」，直接静默返回；
而代码同时又判定它「将要打开」，连关闭都不做。

表现就是：**每个菜单一辈子只能开一次**。刷新页面后第一次点「导入」正常，关掉、或者点开过「导出」，
再点就没反应。

改法：

- 新增 `menuOf(dropdown)`，用 `dropdown.__menu` 缓存菜单引用（`isConnected` 兜底），
  打开与切换逻辑都走它，不再依赖 DOM 父子关系；
- 点菜单里的提示文字（`.menu-note`）不再被误判成「点在外面」而把菜单关掉。

## 测试

- `scripts/ui-check.mjs` 新增回归断言「下拉菜单关闭后可再次打开（导入 / 导出各一次）」：
  连开两次，校验 `first / closed / reopened / visible / inBody` 五项；
- 顺手去掉 `check()` 里的即时打印（末尾汇总已经打过一遍，之前每条都打两遍）；
- 断言执行数 37 → 38 项（README 里原先写的「20 项」是按断言名称数的，实际执行数是 38），
  19 项单元测试全绿。

## 文档

- README：单文件体积、单元测试数、断言数对齐实测；补「改完直接导回 jar（v0.1.5 起）」小节，
  目录结构补 `jar-merge.js` / `jar-merge-check.mjs`，常见问题补「导回 jar 不可用」；
- `docs/build.md` 同步数字，并加一句「数字以发布物实测为准，改完记得同步 README 与本文」；
- `npm run check:html` 不再写死 `C:/Users/Colin/Desktop/...`，改成相对路径 `dist/Patchouli-Helper.html`，
  换目录、换机器都能跑。

单文件版 177 KB，双击即用。
