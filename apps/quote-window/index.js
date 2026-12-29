import { prepare, review, merge } from './quotes.js'

export default {
  id: 'quote-window',
  name: '引文补窗',
  en: 'Quote Window',
  tagline: '引文逐字对得上，也要看看前后的但书',
  description:
    '让 AI 为每条主张附上连续原文。粘回答案，在本地定位行号、拼接痕迹和引文外的限制词，再决定哪些结论需要重问。',
  fields: [
    {
      key: 'input',
      label: '核对用原文',
      type: 'textarea',
      rows: 9,
      required: true,
      placeholder: '每段可另起一行，系统会按原始行号定位。',
    },
    {
      key: 'task',
      label: '想了解什么',
      type: 'text',
      required: true,
      placeholder: '梳理开放时间、免票条件和退票期限。',
    },
    { key: 'count', label: '需要几条主张', type: 'number', min: 1, max: 20, step: 1, default: '4' },
    {
      key: 'attach',
      label: '在提问中附上原文',
      type: 'checkbox',
      default: false,
      hint: '若 AI 已收到资料可不勾选。勾选后复制提问会一并复制原文。',
    },
  ],
  example: {
    input:
      '白桦公园春日游园须知\n公园每日九点开放，下午五点闭园。\n周末儿童可以免费入园，但须有持票成人陪同。\n南门提供纸质地图，北门只提供电子导览。\n失物招领点设在游客中心西侧。',
    task: '总结开放时间、儿童入园、地图与失物招领安排。',
    count: '4',
    attach: true,
  },
  async prepare(values) {
    return prepare(values)
  },
  async demo() {
    return [
      'C01 | 上午九点开园 | 公园每日九点开放，下午五点闭园。',
      'C02 | 周末儿童可自行免费入园 | 周末儿童可以免费入园',
      'C03 | 南门提供电子导览 | 南门提供……电子导览。',
      'C04 | 去游客中心西侧找失物 | 失物招领点设在游客中心西侧。',
    ].join('\n')
  },
  async evaluate(context, reply) {
    return review(context, reply)
  },
  merge,
}
