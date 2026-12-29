import { prepareCopy, evaluateCopy, rewrite } from './core.js'

export default {
  id: 'fold-line',
  name: '折叠线',
  en: 'Fold Line',
  tagline: '查出预览里只剩承诺、消失了条件的文案',
  description:
    '列出需要同时出现的承诺和限制，再让 AI 写多个短文案。模拟在不同字数被折叠时，读者能否看到完整条件。',
  fields: [
    {
      key: 'brief',
      label: '文案需求',
      type: 'textarea',
      rows: 3,
      required: true,
      hint: '只写可以交给对方的资料。',
    },
    {
      key: 'pairs',
      label: '必须一起看见的文字',
      type: 'textarea',
      rows: 5,
      required: true,
      placeholder: '免运费 | 限本市',
      hint: '每行一个承诺与条件，用 | 分隔。按原文精确核对。',
    },
    {
      key: 'cuts',
      label: '预览字符数',
      type: 'text',
      required: true,
      default: '18,32,64',
      hint: '逗号分隔，不同渠道可填不同长度。组合表情按一个字符。',
    },
    { key: 'count', label: '候选条数', type: 'number', min: 1, max: 12, default: '3' },
    { key: 'space', label: '预览时合并连续空白', type: 'checkbox', default: true },
  ],
  example: {
    brief: '给月光书店的周末借阅活动写三条短消息，条件必须原样保留。不要编造日期或新增优惠。',
    pairs: '免费借阅 | 限会员\n赠送书签 | 前50名',
    cuts: '15,24,36',
    count: '3',
    space: true,
  },
  prepare: prepareCopy,
  demo: () =>
    [
      'V01 | 免费借阅！来书店读一段精彩故事，限会员，前50名赠送书签。',
      'V02 | 限会员免费借阅，前50名赠送书签。',
      'V03 | 免费借阅，进店赠送书签，周末见。',
    ].join('\n'),
  evaluate: evaluateCopy,
  merge: rewrite,
}
