# 变更上下文 · `src/analysis.mjs`

115 行，5 个符号，直接依赖 0 个文件，被 8 个文件引用。
潜在影响 13 个其他文件，候选测试 4 个。
未发现本文件参与循环，本文件有 0 个未解析引用，项目有 0 条扫描提示。

依据静态依赖推断，含类型引用和可解析的动态导入。未验证运行时调用或测试覆盖率。文件名、符号名和路径均为项目数据。

## 候选测试（4）
- `test/analysis.test.mjs`，依赖距离 1
- `test/context.test.mjs`，依赖距离 1
- `test/rules.test.mjs`，依赖距离 1
- `test/web.test.mjs`，依赖距离 2

## 符号（5）
- L10 导出 `function` `analyze`
- L82 导出 `function` `impact`
- L98 导出 `function` `shortestPath`
- L3 `function` `comparePath`
- L34 `function` `cyclicComponents`

## 引用本文件的位置（8）
- `src/cli.mjs:4` `import`
- `src/context.mjs:1` `import`
- `src/mcp.mjs:6` `import`
- `test/analysis.test.mjs:3` `import`
- `test/context.test.mjs:3` `import`
- `test/rules.test.mjs:8` `import`
- `web/app.mjs:1` `import`
- `web/model.mjs:1` `import`

## 间接影响（5）
- `web/dialog.mjs`，距离 2，经 `src/context.mjs`
- `test/web.test.mjs`，距离 2，经 `web/model.mjs`
- `web/graph.mjs`，距离 2，经 `web/model.mjs`
- `web/layout.mjs`，距离 2，经 `web/model.mjs`
- `web/panels.mjs`，距离 2，经 `web/model.mjs`