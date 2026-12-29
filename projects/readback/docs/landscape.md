# 已有工具与选题边界

面向已经把资料发给聊天机器人的用户。最直接的需求是核对一条信息在**这轮对话**里能否被取回，尤其是同一资料有多个版本时。[OpenAI 开发者社区的附件可见但无法引用反馈](https://community.openai.com/t/uploaded-files-appear-under-sources-but-chatgpt-cannot-see-read-or-identify-them/1410385)记录了一个实际案例。它能说明这种问题存在，无法推算发生比例。

| 查到的相近产品 | 它已覆盖的工作 | 本项目取舍 |
| --- | --- | --- |
| [KeepFacts](https://github.com/MasakiNakao/keepfacts)、[Lossless Rewrite](https://github.com/dttfrancesco/lossless-rewrite) | AI 改稿前后的事实和原文保护 | 跳过通用改稿差异工具 |
| [Brand Armor](https://www.brandarmor.ai/tools/pdf-ai-readability-checker) | 本地 PDF 结构、文本层、扫描页和阅读顺序检查 | 文件解析交给现成组件，主要看实际聊天答复 |
| [Waggle](https://waggle.sh/) | 接入 MCP 的智能体取用文件的过程记录 | 通过可粘贴的原文补全题和可见核对条工作，适配不提供访问日志的普通聊天窗口 |
| [Before You Retry](https://beforeyouretry.com/why-chatgpt-misses-information-pdfs) | 在原文首尾和中间设置核对点的方法 | 自动寻找唯一位置，核对两版原文，保留分轮结果并提取待补发部分 |

公开检索没有发现一款同时提供跨聊天产品、原文盲问、旧版归因、PDF 图文分开记分、定向补发的同类成品。检索有局限，不能证明全球首创或所有用户都会采用。这里的“旧版命中”只代表给出的短文与旧版相符，无法从中推断对方的内部缓存机制。
