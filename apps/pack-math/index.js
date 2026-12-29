import { prepare, evaluate } from './core.js'
export default {
  id: 'pack-math',
  name: '整包核算',
  en: 'Pack Math',
  tagline: 'AI 的采购单，算对了人数、库存和整包吗？',
  description:
    '把人数、物料规格和库存发给 AI 做采购表。贴回明细，逐项查出少买、多买和算错的金额，下载更正清单。',
  fields: [
    {
      key: 'people',
      label: '参加人数',
      type: 'number',
      min: 1,
      max: 100000,
      step: 1,
      placeholder: '30',
      required: true,
    },
    {
      key: 'budget',
      label: '总预算（元，可选）',
      type: 'number',
      min: 0,
      step: 0.01,
      placeholder: '140.00',
    },
    {
      key: 'items',
      label: '物料和整包报价',
      type: 'textarea',
      rows: 6,
      required: true,
      placeholder: '柠檬茶 | 250ml | 0.5L | 6×330ml | 17.90\n纸杯 | 2个 | 12个 | 25个 | 8.50',
      hint: '每行写 物品 | 每人量 | 库存 | 每包规格 | 包价（元）。支持 g、kg、ml、L、个、张等。无库存填 0。',
    },
  ],
  example: {
    people: '30',
    budget: '140.00',
    items:
      '柠檬茶 | 250ml | 0.5L | 6×330ml | 17.90\n纸杯 | 2个 | 12个 | 25个 | 8.50\n果干 | 35g | 0.2kg | 500g | 22.00',
  },
  prepare,
  evaluate,
  demo: () =>
    [
      'P1 | 30 | 250ml | 7500ml | 500ml | 990ml | 8 | 143.20',
      'P2 | 30 | 2个 | 60个 | 0个 | 25个 | 3 | 25.50',
      'P3 | 30 | 35g | 1050g | 200g | 500g | 2 | 44.00',
      '合计 | 212.70',
    ].join('\n'),
}
