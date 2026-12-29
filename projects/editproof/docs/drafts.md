# 剪映草稿预检和单条字幕变更核对

预检回答两个问题。保存的明文时间线里是否存在可识别的断链或结构异常？改完一句字幕后，轨道、素材、其他文字和关键帧有没有跟着变？

请在剪映保存完成后检查。建议使用两个不同目录的副本，保留原稿。检查只读取指定的项目结构和本地文件属性，不修改草稿，不启动剪映，不调用原生编解码器，也不读取媒体内容。无法可靠读取的正文返回 `unknown`。结构通过仍需在剪映里打开、播放、另存、重新打开，并检查导出画面和声音。

## 在 Python 中调用

```python
from pathlib import Path
from editproof.drafts import inspect_draft, compare_drafts, public_report

media = [Path("D:/EditProofDemo/footage")]
before = inspect_draft(Path("D:/EditProofDemo/before"), asset_roots=media, include_private=True)
after = inspect_draft(Path("D:/EditProofDemo/after"), asset_roots=media, include_private=True)
comparison = compare_drafts(before, after, "PRICE 120", "PRICE 99")

print(public_report(before))
print(public_report(after))
print(comparison)
```

单独预检可以省略 `include_private`。默认报告只含检查项、数量、时长和来源类别。开启私有对照后，`_private` 含按对象生成的摘要，用于关联两次保存。短字幕有可能通过猜测还原，请仅在受信环境中暂存。共享前用 `public_report` 移除私有字段。缺失任一份私有快照时，不能据此证明替换成功。

## 如何选取正文

- 可传入项目目录、`draft_content.json` 或 `draft_info.json`。有 `Timelines` 目录时，以 `Timelines/project.json` 的 `main_timeline_id` 确定检查对象。直接传入其中一个时间线文件也会核对主时间线清单。
- 根目录与已声明主时间线的关键字段不同会提示可能不同步。同目录两份正文互相矛盾、缺少主时间线、清单标识不一致或正文不可读时，不根据文件修改时间猜测。
- 仅识别 UTF-8 明文 JSON 对象，可带 BOM。单个 JSON 文件最多 32 MiB。只读取已知文件名，不遍历其他草稿。项目提供的链接和目录联接不会被跟随。

## 如何理解报告

| 检查 | 范围与限制 |
| --- | --- |
| 轨道和标识 | 检查片段集合、标识缺失或重复、素材主引用和附属引用。未直接引用的素材可能属于素材库，单列为提示。 |
| 媒体文件 | 对引用到的音视频、图片核验文件存在且非空。缺少直接路径时尝试匹配 `draft_meta_info.json` 的本地素材标识。默认只允许项目内的文件。额外素材目录通过 `asset_roots` 明确传入。网络位置、未识别的占位符、范围外路径保持未核实。不会校验媒体字节是否变化。 |
| 时长和片段 | 时间线、片段区间和关键帧以微秒计。末尾和素材时长核对允许一帧舍入误差，没有有效帧率时容差为一微秒。重叠、乱序、片尾留空、超出素材时长会提示复查。 |
| 文字和字幕 | 统计已关联的普通文字与字幕片段。核对 `content`、存在时的 `base_content`、样式区间和词级数组。整段样式长度允许 Unicode 码点或 UTF-16 长度。词级时间使用片段内的毫秒值。复杂模板和多语字幕可能需要手工核对。 |
| 关键帧 | 检查 `common_keyframes` 中的片段内偏移、顺序、数值或字符串值。无法在顶层集合中定位的独立关键帧引用单列为未核实。 |

`pass` 表示该项已检查字段未发现异常，`fail` 表示发现明确问题，`warn` 表示需复查的差异，`unknown` 表示证据不足。注意每项实际核验数量，零个关键帧时无需判定关键帧有效性。

## 只允许一句文字改变

对照采用完整字符串匹配，保留大小写、空格、换行。要求变更只对应一个文字素材，且该素材只被一个文字片段引用。文字关联关系必须一致，相关副本和词级内容也要相符。允许整段样式终点随文案长度变化。更复杂的逐字样式需要人工确认。

对照还会核验完整轨道对象、素材及样式、时长、帧率、画布和已知关键帧字段。时间戳等无关的顶层元信息不参与比较。剪映版本升级、自动补充默认字段或重新生成标识可能造成差异提示。嵌套组合素材不会递归进行完整预检，其他时间线和外部效果包也未播放验证。保存前后若工程正在并发写入，应在稳定后重做两次检查。

## 结构参考与测试

这些字段来自公开的兼容格式观察，具体剪映版本可能不同。可参阅 [多时间线文件布局实测](https://github.com/mynrd/capcut_mcp/blob/main/docs/capcut-format.md)、[根目录镜像不同步案例](https://github.com/renezander030/capcut-cli/issues/50) 和 [时间区间、文字样式及关键帧结构](https://github.com/chuk-development/chukcut/blob/master/docs/research/draft-format.md)。

使用 `python -m pytest -q tests/test_drafts.py` 运行合成样例测试。样例不依赖真实项目和剪映安装。
