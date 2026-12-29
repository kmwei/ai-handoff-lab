# 用 Lattice 检查依赖边界

从 Lattice 根目录运行以下命令即可检查项目自带的两条规则。CLI 仅在传入 `--rules` 时读取规则文件。

```sh
node src/cli.mjs . --rules ./lattice.rules.json
node src/cli.mjs . --rules ./lattice.rules.json --fail-on-cycle --json
```

第一条规则限制浏览器代码只能使用三个共享模块。第二条规则禁止生产代码直接引用测试。

```json
{
  "deny": [
    {
      "name": "浏览器只使用共享模块",
      "from": "web/",
      "to": "src/",
      "except": ["src/analysis.mjs", "src/context.mjs", "src/rules.mjs"],
      "transitive": true
    },
    {
      "name": "生产代码不能引用测试",
      "from": "src/",
      "to": "test/"
    }
  ]
}
```

## 配置格式

使用 UTF-8 JSON，支持文件开头的 BOM。根对象只接受 `deny`，值为非空数组。每条规则使用下表中的字段，拼错字段、类型不符或路径格式错误都会导致检查中止。

| 字段         | 类型           | 含义                                                       |
| ------------ | -------------- | ---------------------------------------------------------- |
| `name`       | 必填字符串     | 诊断中显示的名称，去掉首尾空格后须非空且唯一               |
| `from`       | 必填字符串     | 被检查的来源文件或目录                                     |
| `to`         | 必填字符串     | 禁止引入的文件或目录                                       |
| `except`     | 可选字符串数组 | 默认 `[]`。只能列出 `to` 目录内允许引入的具体文件          |
| `transitive` | 可选布尔值     | 默认 `false`，只检查直接引用。设为 `true` 后也检查间接依赖 |

命令中的 `--rules` 文件路径相对于执行命令的目录。规则内部路径相对于**被扫描项目**根目录，区分大小写。用 `/` 分隔，不加 `./`。禁止绝对路径、空路径段、`..`、`*` 和 `?`。目录须以 `/` 结尾。`web/` 会包含 `web/pages/home.ts`，不会匹配 `website/home.ts`。`web/app.ts` 只匹配这个文件。

例如单独检查另一个项目中的两个文件，可将下列规则保存到该项目的 `lattice.rules.json`。

```json
{
  "deny": [
    {
      "name": "首页不直接或间接依赖数据库",
      "from": "web/home.ts",
      "to": "server/db.ts",
      "transitive": true
    }
  ]
}
```

```sh
node src/cli.mjs ../my-app --rules ../my-app/lattice.rules.json
```

## 如何定位违规

如果 `web/home.ts` 第 8 行引用 `shared/api.ts`，后者第 15 行又导出 `server/db.ts`，上述检查会显示以下路径。

```text
[首页不直接或间接依赖数据库] web/home.ts → server/db.ts（2 步）
  web/home.ts:8  import → shared/api.ts
  shared/api.ts:15  export → server/db.ts
```

先检查报告中越过边界的最后一行。若前端只需要数据类型，可将类型移到独立共享模块，并从那里导入。`except` 只豁免指定的目标文件。启用间接检查后，Lattice 仍会沿豁免文件继续查找被禁止的目标。

同一来源与目标之间重复引用时，只列最早的引用位置。每个来源会列出所有直接违规目标。开启间接检查且该来源没有直接违规时，报告会给出一条抵达最近违规目标的最短路径。路径超过 12 步时保留开头 11 步和最后一步。可用 `--route` 查看完整路径。

```sh
node src/cli.mjs ../my-app --route web/home.ts server/db.ts
```

## 持续集成

| 退出码 | 含义                                                  |
| ------ | ----------------------------------------------------- |
| `0`    | 未触发所选检查                                        |
| `1`    | 命中禁止规则，或指定 `--fail-on-cycle` 后发现循环依赖 |
| `2`    | 参数、规则配置或项目读取错误                          |

`--json` 保留完整报告，即使退出码为 1。启用规则后，`summary` 会增加 `ruleCount` 和 `violationCount`，顶层会增加两个数组。

- `violations` 的每项含规则名 `rule`、来源 `from`、目标 `to`、路径总步数 `distance`、省略步数 `omittedSteps` 和证据 `steps`。每一步包含 `from`、`to`、从 1 开始的行号 `line` 和引用类型 `kind`。
- `ruleWarnings` 列出未匹配任何来源或目标文件的规则。未匹配仅作提示，可结合 `warnings` 和未解析引用数量 `summary.unresolvedCount` 判断索引是否完整。

同时使用 `--context` 且未指定 `--json` 时，架构检查写入标准错误流，标准输出仍为 Markdown。

检查仅覆盖已索引文件之间可解析的静态依赖，包括类型引用、再导出、`require` 和可解析的动态导入。第三方模块、运行时拼接路径和忽略的文件不在检查范围内。
