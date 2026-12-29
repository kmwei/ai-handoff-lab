import { plan, run, prompt, merge } from './rules.js'

export default {
  id: 'cutoff-lab',
  name: '临界题',
  en: 'Cutoff Lab',
  tagline: '把刚好达标和只差一步的情况交给 AI',
  description:
    '写出有先后顺序的简单规则，把自动生成的临界值和交叉条件发给 AI。回贴后按规则精确核算，找出只差一步就答错的例子。',
  fields: [
    {
      key: 'input',
      label: '判断规则',
      type: 'textarea',
      rows: 8,
      required: true,
      placeholder: '偏远 = 是 -> 加价\n金额 >= 99.90 且 件数 >= 2 -> 免运\n其他 -> 常规',
      hint: '每行一条，从上到下取第一条满足的规则，最后一行写“其他 -> 结果”。支持且、或、=、!=、<、<=、>、>=。',
    },
    {
      key: 'digits',
      label: '小数精度',
      type: 'select',
      default: 'auto',
      options: [
        { value: 'auto', label: '每个字段按写入的小数位数确定步长' },
        { value: '2', label: '所有数值至少保留两位小数' },
      ],
      hint: '例如 99.90 的前后是 99.89、99.91。人数等整数请保留自动设置。',
    },
  ],
  example: {
    input: '偏远 = 是 -> 加价\n金额 >= 99.90 且 件数 >= 2 -> 免运\n其他 -> 常规',
    digits: 'auto',
  },
  async prepare(values) {
    const context = plan(values)
    return {
      context,
      prompt: prompt(context, context.cases),
      notes: [
        '共 ' + context.cases.length + ' 组输入。先用最上面满足的规则，越靠上的例外越优先。',
        ...context.notes,
      ],
      table: {
        heads: ['题号', ...context.fields.map((f) => f.name)],
        rows: context.cases.map((c) => [c.id, ...c.values]),
      },
    }
  },
  async demo(context) {
    return context.cases
      .map(
        (c) =>
          c.id +
          ' | ' +
          (c.values.join('/') === '否/99.90/2'
            ? '常规'
            : c.values.join('/') === '是/99.91/3'
              ? '免运'
              : c.expected)
      )
      .join('\n')
  },
  async evaluate(context, reply) {
    return run(context, reply)
  },
  merge,
}
