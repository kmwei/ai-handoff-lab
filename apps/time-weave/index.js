import { prepare, evaluate } from './core.js'
export default {
  id: 'time-weave',
  name: '日程拼合',
  en: 'Time Weave',
  tagline: 'AI 说排得下，来回路上还有时间吗？',
  description:
    '把固定安排、可用时间和任务交给 AI 排程。贴回日程，检查遗漏、重叠和路程，再导出调整后的日历。',
  fields: [
    {
      key: 'date',
      label: '起始日期',
      type: 'text',
      placeholder: '2030-06-15',
      required: true,
      hint: '按本地时间填写 YYYY-MM-DD。',
    },
    {
      key: 'windows',
      label: '可用窗口',
      type: 'textarea',
      rows: 2,
      required: true,
      placeholder: '19:00-次日01:30',
      hint: '每行一个时段。午夜后开始的时间要加“次日”。',
    },
    {
      key: 'fixed',
      label: '固定事项（可选）',
      type: 'textarea',
      rows: 3,
      placeholder: '接朋友 | 22:00-22:30 | 10 | 15',
      hint: '名称 | 正事时段 | 前缓冲分钟 | 后缓冲分钟。路程只填一次。',
    },
    {
      key: 'tasks',
      label: '必须做的任务',
      type: 'textarea',
      rows: 4,
      required: true,
      placeholder: '布置场地 | 40 | 15 | 10',
      hint: '名称 | 最短分钟 | 前缓冲分钟 | 后缓冲分钟。缺省缓冲为 0。',
    },
  ],
  example: {
    date: '2030-06-15',
    windows: '20:00-次日01:30',
    fixed: '接朋友 | 22:00-22:30 | 10 | 15',
    tasks: '布置场地 | 40 | 15 | 10\n取蛋糕 | 25 | 5 | 5\n收拾桌面 | 30 | 0 | 5',
  },
  prepare,
  evaluate,
  demo: () => 'T1 | 20:30-21:20\nT2 | 21:35-21:55\nT3 | 次日00:10-次日00:45',
}
