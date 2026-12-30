# AI Handoff Lab

把资料交给 AI，又拿回一份很像正确答案的结果，怎么快速找到遗漏和算错的地方？这里收录了 **10 个可以离线使用的核对工具**。每个工具都能生成问题、检查回答、标出具体问题，并导出核对记录。

**[在线使用 · Try all 10 tools](https://kmwei.github.io/ai-handoff-lab/)** · **[下载离线版 ZIP](https://github.com/kmwei/ai-handoff-lab/releases/download/v1.0.0/AI-Handoff-Lab.zip)** · [全部发行文件](https://github.com/kmwei/ai-handoff-lab/releases) · [MIT 许可](LICENSE)

Ten offline tools for reviewing answers from your preferred AI. Extract the ZIP and open `index.html`. Each tool also works as a single HTML file. The interface is in Chinese. No account or API key is required.

## 先试一个例子

打开下面的任一工具，点「看示例结果」。内置样例已经准备好，无需上传文件或登录。

| 你想查什么 | 试用入口 |
| --- | --- |
| 取蛋糕和接朋友之间，漏算了几分钟路程？ | [日程拼合 · Schedule check](https://kmwei.github.io/ai-handoff-lab/time-weave.html) |
| 把分批翻译的答案乱序贴回来，哪一行漏了？ | [行归位 · CSV reconciliation](https://kmwei.github.io/ai-handoff-lab/row-relay.html) |
| 引文一字没错，是否省略了后面的限制？ | [引文补窗 · Quote context](https://kmwei.github.io/ai-handoff-lab/quote-window.html) |

## 第一次使用

1. 解压全部文件，用新版 Chrome 或 Edge 打开 `index.html`。点击任意项目，选「看示例结果」。模拟答复故意埋了问题，试用时不用连接 AI。
2. 清空示例，填自己的资料。点「生成提问」，查看内容后手动发给你使用的 AI。选片时需要能读图的模型，双轮盲测请分别开新对话。
3. 把带编号的回答贴回来，点「开始核对」。查看出错的行、缺失的条件或建议的调整。支持补答的项目可以只修正有问题的条目。
4. 下载要保留的核对记录和结果文件。页面不会主动保存你的输入，关闭页面前请自行留存。

![日程拼合示例，取蛋糕的时间不够，建议挪到接朋友之后](docs/time-weave.png)

## 十个项目

每个项目都有独立入口、算法、测试和用法说明。点击名称查看样例、边界和同类工具的对照。

| 项目 | 适合什么时候用 | 核对或导出 |
| --- | --- | --- |
| [行归位 · Row Relay](apps/row-relay) | 分批给表格做翻译、分类，回贴时行序乱了 | 用行号和对照码定位错行、旧答、漏答，按原序导出 CSV |
| [顺序偏差 · Order Mirror](apps/order-mirror) | 让 AI 帮你选择方案，想试试换个顺序是否影响推荐 | 隐去名称，比较两轮推荐、加权排名和改权重后的变化 |
| [选片回执 · Frame Vote](apps/frame-vote) | 把一组照片交给能看图的 AI 挑选 | 在本机生成两套换位编号图，核对遗漏与分歧，导出选中原图 |
| [日程拼合 · Time Weave](apps/time-weave) | 让 AI 安排行程，又担心忘算路上时间 | 检查固定安排、时长、路程和跨午夜冲突，提供调整建议及日历 |
| [引文补窗 · Quote Window](apps/quote-window) | 核实回答里的引文有没有拼接原句或漏掉但书 | 在所给原文中定位，展开上下文，标出需要人工判断的条件 |
| [步骤试跑 · Step Supply](apps/step-supply) | 一篇教程看起来很顺，但你手头缺一件工具 | 模拟消耗、依赖、执行顺序，对照缺件前后的可行步骤 |
| [字幕合缝 · Subtitle Loom](apps/subtitle-loom) | 分批翻译字幕，需要保留时间轴与术语 | 检查缺句、上下文误用、超速、标签和术语，回填 SRT 或 WebVTT |
| [整包核算 · Pack Math](apps/pack-math) | 按人数采购，手头有库存，商品只能整包买 | 按单位、库存和包装重算数量及总价，逐行对照 AI 的账单 |
| [临界题 · Cutoff Lab](apps/cutoff-lab) | 核对满额、刚好达标和例外优先的规则 | 生成临界值组合，隐藏标准答案，定位答错的相邻样例 |
| [折叠线 · Fold Line](apps/fold-line) | 短文案折叠后，承诺露出来了，限制条件可能没露出来 | 按字素试算不同预览长度，找出缺少配对条件的版本 |

## 数据与边界

- 核对逻辑在浏览器内运行。工具没有模型密钥、遥测、外部字体或在线推理接口。只有你主动发送给聊天服务的内容会交给相应服务。打开 GitHub 链接需联网。
- 计数、顺序、逐字匹配与资源依赖都按填写的规则判断。通过检查无法证明事实、翻译、评价或执行方案一定正确。顺序互换的两次结果也不足以证明普遍偏差。
- 提问、图片、剪贴板和下载内容可能带有敏感信息。选片联络表仍含画面，原图压缩包保留原始文件。发送或分享之前请自己检查。
- 部分工具需要 AI 按指定格式回答。若模型改变编号或夹带说明，先要求它按格式重发。各子项目说明列出了数量限制及核对范围。

## 从源码运行

根目录面向 Node.js 24 和 npm，使用锁文件安装依赖。无需后台服务即可打开打包后的 HTML。

```console
npm ci
npm run release
```

`npm run release` 构建十个独立页面与首页，运行核心、接口、离线页面及本地服务测试，随后生成 `dist/AI-Handoff-Lab.zip` 并校验包内文件。直接打开 `dist/index.html`，或运行 `npm start`，访问 http://127.0.0.1:4192/ 。

- 仅运行逻辑和接口测试用 `npm test`。重新构建全部页面用 `npm run build`。
- 只构建一个页面可运行 `node tools/build.mjs row-relay`。单页本身可以独立运行，返回合集需要同目录下的首页。
- [共享接口](docs/interface.md) 定义表单、问题、检查结果和下载文件。项目入口位于 `apps/<id>/index.js`。共用页面与交互在 `shared/`。
- 可选浏览器回归使用 Python 和 Playwright。运行下列命令将检查离线导航、示例、下载、重新核对、桌面和手机宽度。截图和报告写入被忽略的 `.runs/`。

```console
python -m pip install playwright
python -m playwright install chromium
python -B tools/browser_check.py
```

## 之前的三个项目

这三个目录各有依赖和运行说明，独立于十个新工具的构建与测试。

- [回读 Readback](projects/readback)　抽查聊天 AI 能否读到所给材料，核对是否沿用旧版本。支持 PDF 文字和图片校验码。[下载独立网页](https://github.com/kmwei/ai-handoff-lab/releases/download/v1.0.0/Readback.html)
- [EditProof](projects/editproof)　在 Windows 剪映中验证改字幕、保存、重开和再次导出。公开源码不含用户工程和现场证据。[下载源码包](https://github.com/kmwei/ai-handoff-lab/releases/download/v1.0.0/EditProof-source.zip)
- [Lattice](projects/lattice)　JavaScript 和 TypeScript 依赖地图与变更影响分析。已停止开发，仅保留现有源码供参考。

在 Windows 上用 Codex 同时跑多个项目？同一作者的 [ThreadGlance](https://kmwei.github.io/threadglance/) 可以从置顶浮窗切换聊天、查看运行状态。

## 许可和依赖

原创源码按 [MIT](LICENSE) 发布。十个网页使用 [Lucide](https://lucide.dev/) 图标、[Papa Parse](https://www.papaparse.com/) 读写 CSV、[fflate](https://github.com/101arrowz/fflate) 生成 ZIP、[esbuild](https://esbuild.github.io/) 打包。离线包内附第三方许可和声明。旧项目依赖见各目录。
