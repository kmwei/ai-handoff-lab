# EditProof · 剪映工程验收

本开源版本只包含源代码与自动生成校准样片的程序。实测用的桌面截图、剪映工程、视频与本机目录配置不在仓库内。

验证交付工程能否在剪映里改动一条字幕，保存、重开、再次导出，并检查改动之外的画面和音频。工作台只监听本机。首个实测版本为 Windows 剪映专业版 11.4.2.14459。

## 打开工作台

双击 [Start-EditProof.cmd](Start-EditProof.cmd)，访问 [127.0.0.1:4178](http://127.0.0.1:4178/)。源代码包在新电脑上首次运行需要 Windows 64 位 Python 3.13 和网络，用于安装项目依赖。后续视频分析和 OCR 都在本地运行。退出前可以点击侧栏的「停止本地服务」。详见 [启动和草稿目录设置](docs/launch.md)。

| 手里的材料 | 使用入口 | 交付结论 |
| --- | --- | --- |
| 一个可复制的剪映草稿 | 原生复测 → 勾选「验收我的剪映工程副本」 | 结合五步现场观察和两次导出，验收本次副本的指定字幕 |
| 只有两个 MP4、MOV 或 M4V | 成片对比 | 核对实际画面和声音，不证明工程可编辑 |
| 一份或两份可读的草稿 | 草稿预检 | 查看结构、断链、轨道或字幕变化，无法解析时保留未验证 |
| 想先检查检测器 | 检测器自检 | 用六秒合成片跑正确修改和故意漏改两种情况 |
| 接到别人发的证据 ZIP | 核验证据包 | 复核图片指纹、结论和离线网页的一致性，不证明操作员身份 |

## 验收一份工程副本

1. 在「原生复测」填写真实版本，勾选副本模式，指定起止秒数、旧字幕、新字幕和字幕范围。缩小范围能减少漏检，给两版文字、描边与阴影留少量边距。
2. 在剪映首页复制工程，只对副本使用向导生成的专用名称。如果不能安全创建副本，记录「无法确认」。向导不会替你修改原稿。
3. 选中目标文字，确认可编辑，再将未改版本导出到向导给出的目录，命名为 `original.mp4`。仅修改指定字幕，等保存完成后返回剪映首页。
4. 重开同一副本，确认文字仍可选中和编辑。使用一致的分辨率、帧率、音频配置，将修改版导出到同一目录并命名为 `edited.mp4`。
5. 每一步按实际结果确认，可以附上只含必要内容的 PNG 截图。点「生成报告」，检查差异图、时间轴、OCR、异常说明和现场证据。缺少证据时请复核，勿将其视为通过。

未勾选副本模式时，向导会生成独立样片和 SRT。首轮试用可以走这一条流程。手动筛查两个视频时，还可以在「成片对比」中拖框选区，或者提供两份时间一致、仅一条文字不同的 UTF-8 SRT。浏览器解码不了预览时，可以直接填写四个百分比。

## 检测边界

- 目前针对单条、定时、清晰的字幕替换，字幕取目标时段的 25%、50%、75% 三帧，核对整行，忽略大小写和空白。小字、竖排、动效、多行或复杂背景可能使 OCR 无法确认。需要本机 Windows 英语或中文 OCR 语言支持。
- 视频按固定帧率对齐，最多比较 3600 对帧。超出时抽样并提示复核。低运动画面、静音、无音轨和识别不足都可能导致证据不足。音频只比较第一音轨的单声道信号。
- Web 请求合计限制 1 GiB，命令行和向导目录中每份视频限制 2 GiB。请只使用受信的本地媒体。测试结果不能外推到素材替换、关键帧编辑、其他设备或其他剪映版本。
- 导出物指纹能发现记录与视频不一致。截图和步骤来自操作员，时间由本机记录，均不具备第三方签发的身份保证。
- 仅检查能读取的草稿字段。无法识别的正文不尝试还原，请走原生复测。

## 本地数据

成片对比中的视频副本只在处理期间暂存。`.runs/reports` 保存核验结果、截图和指标，`.runs/trials` 保留向导要求、输入、两次导出和现场记录。副本模式会在该目录保存原文和目标文字。报告默认不写入独立的原文字段，但画面、报告名和现场备注可能出现敏感内容。分享前请检查。剪映可能引用样片路径，请在项目使用期间保留原素材。

## 命令行

在解压后的项目根目录运行。下例用 Windows PowerShell。

```powershell
$py = '.\.venv\Scripts\python.exe'
& $py -m editproof control
& $py -m editproof control --negative
& $py -m editproof inspect 'D:\Drafts\验收副本'
& $py -m editproof verify before.mp4 after.mp4 --old '原价 120' --new '原价 980' --start 2.2 --end 3.8 --roi 0.20 0.70 0.80 0.96
& $py -m editproof verify before.mp4 after.mp4 --srt before.srt after.srt
& $py -m editproof list
& $py -m editproof export '报告编号' report.zip
& $py -m editproof export '报告编号' report.html
& $py -m editproof audit report.zip --videos before.mp4 after.mp4
```

将 `报告编号` 换成列表里的 id。单文件 HTML 可直接双击打开。ZIP 内含网页、JSON 和所有证据图，解压后打开 `index.html`。退出状态 0 表示通过或操作成功，1 表示验收异常，2 表示参数、输入或包核验出错，3 表示证据不足或需复核。故意漏改的反例应返回 1。对报告包执行 audit 时，退出 0 仅说明材料相互一致。

## 实测与开发

[11.4.2 实测过程](docs/trial.md) · [原生操作与局部 OCR](docs/native.md) · [视频与音频判定规则](docs/media.md) · [草稿检查规则](docs/drafts.md)

分析使用 OpenCV、NumPy、FFmpeg、Pillow、Windows OCR 和 pysubs2，工作台基于 Flask、Waitress 和 Jinja2。可选窗口取证复用 pywin32 和 pywinauto。浏览器回归使用 Playwright。

```powershell
$py = '.\.venv\Scripts\python.exe'
& $py -m ensurepip
& $py -m pip install -r requirements-dev.txt
& $py -m pytest tests -q
& $py -m playwright install chromium
& $py scripts/browser_check.py
& $py scripts/region_check.py
```
