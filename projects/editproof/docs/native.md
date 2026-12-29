# 剪映现场验收

这条流程验证一次明确的修改。用独立测试工程导入无字幕样片和 SRT，在剪映内仅改中间一条字幕，保存后重开并导出。默认检测范围是 2.2 至 3.8 秒，原文为 `PRICE 120`，目标为 `PRICE 980`。

工作台的复测向导和命令行共用现场记录格式。向导适合日常使用，以下命令适合需要保留单步记录、检查局部界面文字的操作员。剪映 11.4 的部分界面控件不提供可用的 UI 自动化标识，命令行保留人工操作与现场确认。它不替你点击草稿、输入剪辑命令或同意覆盖文件。

## 建立隔离试验

在项目根目录、已安装依赖的 Python 环境中执行。换测试版本时请重新创建目录。下例版本号应换成实际版本。

```powershell
python scripts/native_jianying.py init .runs/trial-01 --version 11.4.2.14459
$project = (Get-Content -LiteralPath '.runs/trial-01/native-evidence.json' -Raw -Encoding utf8 | ConvertFrom-Json).project
$project
```

记录返回的专属名称。在剪映首页**新建空白工程**，命名为该名称。不要复用正在制作的项目。两次导出都选同一测试目录，使用完全相同的分辨率、帧率与音频选项。若发现同名导出文件，请停止本轮，换新目录重试。

| 步骤 | 在剪映中观察到的结果 |
| --- | --- |
| `opened` | 将 `editproof-sample.mp4` 从零秒放入主轨。在“字幕 → 新建字幕 → 导入本地字幕”中导入 `editproof.srt`，添加到时间线。能选中三条独立字幕，第二条是 `PRICE 120`。 |
| `edited` | 先导出 `original.mp4`，待文件写完后，仅修改第二条为 `PRICE 980`。首尾两条仍为 `EDITPROOF`、`END CARD`。 |
| `saved` | 出现本地保存完成提示，使用“菜单 → 返回首页”，找到测试卡片。 |
| `reopened` | 重开同一工程，核对完整名称。时间线上三条独立字幕仍存在，第二条仍显示 `PRICE 980`。 |
| `exported` | 重开后导出 `edited.mp4`，等导出完成。 |

每一步完成后再用 `record` 记录实际结果。将下例中的步骤和说明换成本次的实际操作。仅在直接观察到相应结果时使用 `--witnessed` 和 `pass`。

```powershell
python scripts/native_jianying.py record .runs/trial-01 --project $project --step opened --status pass --message '已核对字幕轨道与原文' --witnessed
```

无法核实时使用 `--status unknown`。观察到失败时使用 `--status fail --witnessed`。这两种结果都会终止当前记录。可用 `python -m editproof session .runs/trial-01/native-evidence.json` 汇总不完整的现场证据。

## 可选的 Windows 局部文字核对

`status` 仅检查前台是否为可识别的剪映编辑器。如果从终端运行，前台通常是终端，返回 `false` 属正常情况。

`capture` 可用于 `opened`、`edited`、`reopened` 三个阶段，需在对应的 `record` 之前执行。下例坐标仅适用于实测布局。两个区域均按相对于剪映窗口左上角的物理像素填写，依次为横坐标、纵坐标、宽、高。请根据实际布局调整，标题框只包含测试工程名，字幕框只包含中间一条字幕文字，避开闪烁的输入光标。

```powershell
python scripts/native_jianying.py capture .runs/trial-01 --project $project --step opened --title-box 1160 10 156 32 --caption-box 2100 166 138 22 --delay 5
```

在倒计时期间切到测试工程。工具只从当前剪映窗口读取两个限定区域，使用 Windows 本机英文 OCR 以两档放大比例核对。窗口被遮挡、失焦、版本不一致、识别有误或画面发生改变均会停止。通过后在本次目录下生成 `opened-ocr.png`，可在 `record` 加上 `--artifact opened-ocr.png` 绑定其指纹。截图不会自动替操作员确认通过。未经验证的版本、显示缩放和语言环境可能需要人工核对。

## 复核两份导出

```powershell
python -m editproof verify .runs/trial-01/original.mp4 .runs/trial-01/edited.mp4 --manifest .runs/trial-01/native-evidence.json
```

现场说明、时间、顺序和视频指纹能用于复核，不能独立证明操作员身份。完整验收还依赖视频检测和字幕识别结果。结论限于这一次修改和对应剪映版本，无法推断其他特效、模板、工程或平台的兼容性。
