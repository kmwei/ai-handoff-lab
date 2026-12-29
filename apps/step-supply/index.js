import { prepare, evaluate } from './core.js'
export default {
  id: 'step-supply',
  name: '步骤试跑',
  en: 'Step Supply',
  tagline: '拿走一件工具，看看教程还能不能做完',
  description:
    '输入手头的材料和要达成的结果，让 AI 逐步列出投入和产出。检查顺序、缺件和耗材复用，找出一个能走完的步骤组合。',
  fields: [
    { key: 'goal', type: 'textarea', label: '准备做什么', rows: 3, required: true },
    {
      key: 'initial',
      type: 'textarea',
      label: '已有工具和材料',
      rows: 3,
      hint: '用逗号或换行分隔。每项表示一份，同类多件请分别命名。',
    },
    {
      key: 'target',
      type: 'text',
      required: true,
      label: '必须得到的结果',
      hint: '多个结果请用逗号分隔，要求最终同时具备。',
    },
    {
      key: 'remove',
      type: 'text',
      label: '模拟缺少的物品（可选）',
      hint: '只从已有物品中移除。不会把这个假设发给 AI。',
    },
  ],
  example: {
    goal: '把读书会邀请函送到小林手里，给出纸质、电子两种做法。',
    initial: '邀请函文案，电脑，打印机，信纸，邮箱',
    target: '小林收到邀请函',
    remove: '打印机',
  },
  prepare,
  demo: () =>
    [
      'S01 | 打印邀请函 | 打印机,排版文件 | 信纸 | 纸质邀请函',
      'S02 | 用电脑排版 | 电脑,邀请函文案 | - | 排版文件',
      'S03 | 打印留档 | 打印机,排版文件 | 信纸 | 纸质存档',
      'S04 | 当面送出邀请 | - | 纸质邀请函 | 小林收到邀请函',
      'S05 | 导出电子版 | 电脑,排版文件 | - | 电子邀请函',
      'S06 | 邮件发送电子版 | 邮箱,电子邀请函 | - | 小林收到邀请函',
    ].join('\n'),
  evaluate,
}
