import { prepare, demo, evaluate } from './core.js'
export default {
  id: 'order-mirror',
  name: '顺序偏差',
  en: 'Order Mirror',
  tagline: '同样的方案，换个顺序 AI 还会选它吗？',
  description:
    '给同一模型的两个独立新对话分别发送一组匿名方案。把两份评分表一起贴回来，核对排名、推荐和加权总分。',
  fields: [
    {
      key: 'goal',
      label: '要做什么决定',
      type: 'text',
      placeholder: '为周末读书会选场地',
      required: true,
    },
    {
      key: 'plans',
      label: '备选方案',
      type: 'textarea',
      rows: 5,
      required: true,
      placeholder: '河畔店 | 步行 10 分钟，有独立包间\n图书馆 | 步行 25 分钟，场地免费',
      hint: '每行写 名称 | 内容，填 2–8 行。名称留在本机。',
    },
    {
      key: 'weights',
      label: '评审标准和权重',
      type: 'textarea',
      rows: 3,
      required: true,
      placeholder: '交通便利 | 60\n安静程度 | 40',
      hint: '每行写 标准 | 百分比，合计 100，分数越高越好。',
    },
    {
      key: 'alternate',
      label: '换权重试算（可选）',
      type: 'text',
      placeholder: '40,60',
      hint: '按上面的顺序填写，合计 100。只在本机试算。',
    },
  ],
  example: {
    goal: '为 10 人周末读书会选择能讨论两小时的地点。',
    plans:
      '河畔店 | 地铁口步行 10 分钟，有独立包间，每人最低消费 38 元。\n共享教室 | 地铁口步行 25 分钟，整场 120 元，隔壁练琴可能有噪音。\n社区空间 | 公交直达，免费使用两小时，与其他小组共用一间大厅。',
    weights: '交通方便 | 40\n适合讨论 | 40\n花费低 | 20',
    alternate: '25,35,40',
  },
  prepare: async (values) => prepare(values),
  demo,
  evaluate,
}
