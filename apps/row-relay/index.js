import { readSheet, message, reconcile, combine } from './relay.js'

export default {
  id: 'row-relay',
  name: '行归位',
  en: 'Row Relay',
  tagline: '分批翻译或分类，乱序回贴也能归位',
  description:
    '只把指定列连同行号和对照码分批交给 AI。粘回各批答案，找出漏行、错码和冲突，按原表顺序导出。',
  fields: [
    {
      key: 'input',
      label: '原表',
      type: 'textarea',
      rows: 7,
      required: true,
      placeholder: '编号,留言\n001,包裹没到\n002,如何换货',
      hint: '第一行为列名。粘贴 CSV，或直接从电子表格复制制表符分隔的行。',
    },
    {
      key: 'column',
      label: '发给 AI 的列名',
      type: 'text',
      placeholder: '留言',
      hint: '留空选择第一列。其他列仅在本地保留。',
    },
    {
      key: 'identity',
      label: '唯一编号列名（可选）',
      type: 'text',
      placeholder: '编号',
      hint: '指定唯一列后，即使原表重排也能核对。留空按原始行序编号。',
    },
    {
      key: 'task',
      label: '逐行任务',
      type: 'text',
      required: true,
      placeholder: '将留言归为物流、退换或其他，只输出类别。',
    },
    { key: 'size', label: '每批行数', type: 'number', min: 1, max: 100, step: 1, default: '20' },
  ],
  example: {
    input:
      '订单号,留言,内部备注\nA107,请问包裹到哪了,优先回电\nA108,"尺码偏小, 可以换吗",不外发\nA109,请发电子发票,周五跟进\nA110,还没有收到快递,已催促\nA111,想退一件衬衣,已联系',
    column: '留言',
    identity: '订单号',
    task: '按留言分类，只能回答物流、退换、其他中的一个。',
    size: '3',
  },
  async prepare(values) {
    const context = readSheet(values)
    const prompts = []
    for (let i = 0; i < context.rows.length; i += context.size) {
      const batch = context.rows.slice(i, i + context.size)
      prompts.push({
        label: '第 ' + (prompts.length + 1) + ' 批 · ' + batch.length + ' 行',
        text: message(context, batch),
      })
    }
    return {
      context,
      prompts,
      notes: [
        '只发送「' + context.column + '」列。复制每批提问，答案可一次乱序粘回，也可追加补答。',
        '对照码检查行与任务是否匹配。请另外抽查翻译和分类质量。',
      ],
      table: {
        heads: ['原序', '行号', '对照码', context.column],
        rows: context.rows.map((r) => [r.order, r.id, r.code, r.input]),
      },
    }
  },
  async demo({ rows }) {
    return [2, 0, 1, 4]
      .map(
        (i) =>
          rows[i].id +
          ' | ' +
          rows[i === 1 ? 0 : i].code +
          ' | ' +
          ['物流', '退换', '其他', '物流', '退换'][i]
      )
      .join('\n')
  },
  async evaluate(context, reply) {
    return reconcile(context, reply)
  },
  merge: combine,
}
