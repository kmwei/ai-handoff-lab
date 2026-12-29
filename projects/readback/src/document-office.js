import { unzipSync } from 'fflate'
import { SaxesParser } from 'saxes'

const MiB = 1024 * 1024
const parts = {
  docx: /^word\/(?:document|styles)\.xml$/,
  pptx: /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide[0-9]+\.xml)$/,
  xlsx: /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet[0-9]+\.xml)$/,
}
const tooLarge = () => new Error('文档超过本地解析上限，请减少页数、表格或图片后重试。')
const invalid = () => new Error('无法安全读取 Office 文档。请确认格式正确、未加密，或重新另存为标准格式。')
const truth = (s) => /^(?:1|true|on)$/i.test(s || '')
const off = (s) => /^(?:0|false|off)$/i.test(s || '')
const attr = (tag, name) =>
  tag.attributes[name]?.value ?? Object.values(tag.attributes).find((a) => a.local === name)?.value
const relationId = (tag) =>
  Object.values(tag.attributes).find(
    (a) => a.local === 'id' && a.prefix && a.uri.endsWith('/relationships'),
  )?.value

function unpack(bytes, kind) {
  if (bytes.length > 32 * MiB) throw tooLarge()
  let entries = 0,
    expanded = 0,
    compressed = 0
  const selected = new Map()
  let files
  try {
    files = unzipSync(bytes, {
      filter({ name, size, originalSize, compression }) {
        if (++entries > 3000) throw tooLarge()
        if (!parts[kind].test(name)) return false
        if (selected.has(name) || (!compression && originalSize !== size)) throw invalid()
        expanded += originalSize
        compressed += size
        if (
          !Number.isSafeInteger(expanded) ||
          !Number.isSafeInteger(compressed) ||
          originalSize > 8 * MiB ||
          expanded > 20 * MiB ||
          compressed > bytes.length ||
          originalSize > 300 * size
        )
          throw tooLarge()
        selected.set(name, originalSize)
        return true
      },
    })
  } catch (e) {
    if (e.message === tooLarge().message) throw e
    throw invalid()
  }
  for (const [name, size] of selected) if (files[name]?.length !== size) throw invalid()
  return files
}

// OOXML is processed in one pass per selected part, without DOM construction,
// entity resolution, document rendering, fetching URLs, or evaluating expressions.
function reader(files, warnings) {
  let nodes = 0,
    output = 0
  function charge(value) {
    output += value.length
    if (output > 2_000_000) throw tooLarge()
    return value
  }
  function parse(path, handlers) {
    if (!files[path]) throw invalid()
    try {
      const data = files[path]
      const encoding =
        data[0] === 255 && data[1] === 254
          ? 'utf-16le'
          : data[0] === 254 && data[1] === 255
            ? 'utf-16be'
            : 'utf-8'
      const xml = new TextDecoder(encoding, { fatal: true }).decode(data)
      if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) || /<[^<>]{65536}/.test(xml)) throw invalid()
      const parser = new SaxesParser({ xmlns: true })
      const stack = []
      let skipped = 0
      parser.on('doctype', () => {
        throw invalid()
      })
      parser.on('opentag', (tag) => {
        if (++nodes > 400000 || stack.length >= 80 || Object.keys(tag.attributes).length > 300)
          throw tooLarge()
        if (skipped || tag.local === 'AlternateContent' || handlers.open?.(tag, stack) === false) {
          if (tag.local === 'AlternateContent') warnings.add('已略过嵌入对象或兼容性备用内容。')
          skipped++
        }
        stack.push(tag.local)
      })
      parser.on('closetag', (tag) => {
        stack.pop()
        if (skipped) skipped--
        else handlers.close?.(tag, stack)
      })
      const text = (value) => {
        if (!skipped && value) handlers.text?.(value, stack)
      }
      parser.on('text', text)
      parser.on('cdata', text)
      parser.write(xml).close()
    } catch (e) {
      if (e.message === tooLarge().message) throw e
      throw invalid()
    }
  }
  return { parse, charge, warnings, files }
}

function officeOrder({ parse, warnings }, type) {
  const slides = type === 'pptx'
  const dir = slides ? 'ppt' : 'xl'
  const main = slides ? 'presentation.xml' : 'workbook.xml'
  const relType = slides ? '/slide' : '/worksheet'
  const valid = slides ? /^slides\/slide[0-9]+\.xml$/ : /^worksheets\/sheet[0-9]+\.xml$/
  const byId = new Map(),
    paths = new Set(),
    ordered = []
  parse(dir + '/_rels/' + main + '.rels', {
    open(tag) {
      if (tag.local !== 'Relationship' || !attr(tag, 'Type')?.endsWith(relType)) return
      const target = attr(tag, 'Target') || ''
      const local = target.startsWith('/' + dir + '/') ? target.slice(dir.length + 2) : target
      if ((attr(tag, 'TargetMode') || 'Internal') !== 'Internal' || !valid.test(local)) {
        warnings.add('已略过外部链接或未支持的工作表、幻灯片路径。')
        return
      }
      const id = attr(tag, 'Id')
      const path = dir + '/' + local
      if (!id || byId.has(id) || paths.has(path)) throw invalid()
      byId.set(id, path)
      paths.add(path)
    },
  })
  let index = 0
  parse(dir + '/' + main, {
    open(tag, stack) {
      if (tag.local !== (slides ? 'sldId' : 'sheet') || stack.at(-1) !== (slides ? 'sldIdLst' : 'sheets'))
        return
      const number = ++index
      if (index > 1000) throw tooLarge()
      const id = relationId(tag)
      const path = byId.get(id)
      byId.delete(id)
      if (!slides && (attr(tag, 'state') || 'visible') !== 'visible') {
        warnings.add('已跳过隐藏的工作表。')
      } else if (!path) {
        warnings.add('部分页面引用缺失或无法安全读取，已略过。')
      } else ordered.push({ number, path })
    },
  })
  return ordered
}

function word({ parse, charge, warnings, files }) {
  const rows = []
  const hiddenStyles = new Set()
  const basedOn = new Map()
  if (files['word/styles.xml']) {
    let style = null
    parse('word/styles.xml', {
      open(tag) {
        if (tag.local === 'style') style = attr(tag, 'styleId')
        if (!style) return
        if (tag.local === 'basedOn') basedOn.set(style, attr(tag, 'val'))
        if (['vanish', 'webHidden'].includes(tag.local) && !off(attr(tag, 'val'))) hiddenStyles.add(style)
      },
      close(tag) {
        if (tag.local === 'style') style = null
      },
    })
  }
  function hidden(id) {
    let depth = 0
    while (id) {
      if (++depth >= 80 || hiddenStyles.has(id)) return true
      id = basedOn.get(id)
    }
    return false
  }
  let number = 0,
    paragraph = null,
    run = null
  const tableParts = []
  const ignored = new Set([
    'instrText',
    'delText',
    'delInstrText',
    'rPrChange',
    'pPrChange',
    'tblPrChange',
    'drawing',
    'pict',
    'object',
    'txbxContent',
    'fldSimple',
    'sdtPr',
    'customXmlPr',
    'trPrChange',
    'tcPrChange',
  ])
  parse('word/document.xml', {
    open(tag, stack) {
      const name = tag.local
      if (name === 'tr' || name === 'tc') tableParts.push({ start: rows.length, deleted: false })
      if (
        ((name === 'del' || (name === 'hidden' && !off(attr(tag, 'val')))) && stack.at(-1) === 'trPr') ||
        (name === 'cellDel' && stack.at(-1) === 'tcPr')
      ) {
        if (tableParts.length) tableParts.at(-1).deleted = true
      }
      if (name === 'del' || name === 'moveFrom' || ignored.has(name)) return false
      if (name === 'p' && stack.includes('body')) {
        if (paragraph) return false
        paragraph = { parts: [], hidden: false }
        number++
      }
      if (!paragraph) return
      if (name === 'pStyle' && hidden(attr(tag, 'val'))) paragraph.hidden = true
      if (name === 'r') run = { parts: [], hidden: false }
      if (!run) return
      if (
        (['vanish', 'webHidden'].includes(name) && !off(attr(tag, 'val'))) ||
        (name === 'rStyle' && hidden(attr(tag, 'val')))
      )
        run.hidden = true
      if (name === 'tab') run.parts.push('\t')
      if (name === 'br' || name === 'cr') run.parts.push('\n')
    },
    text(value, stack) {
      if (run && stack.at(-1) === 't') run.parts.push(value)
    },
    close(tag) {
      if (tag.local === 'tr' || tag.local === 'tc') {
        const part = tableParts.pop()
        if (part.deleted) rows.length = part.start
      }
      if (tag.local === 'r' && run) {
        if (!run.hidden) paragraph.parts.push(run.parts.join(''))
        run = null
      }
      if (tag.local === 'p' && paragraph) {
        const text = paragraph.parts.join('')
        if (text.trim() && !paragraph.hidden) rows.push({ number, text: charge(text) })
        paragraph = null
      }
    },
  })
  warnings.add('Word 按正文段落定位，含表格文字。未读取页眉页脚、批注、图片和文本框，复杂样式请核对。')
  return [{ prefix: '正文', kind: '段', rows }]
}

function slides(ctx) {
  const { parse, charge, warnings } = ctx
  const units = []
  for (const { number, path } of officeOrder(ctx, 'pptx')) {
    const groups = [{ parts: [], hidden: false }]
    const shapes = new Set(['sp', 'grpSp', 'graphicFrame', 'cxnSp'])
    let hidden = false
    parse(path, {
      open(tag) {
        if (tag.local === 'sld' && off(attr(tag, 'show'))) {
          hidden = true
          warnings.add('已跳过隐藏幻灯片。')
          return false
        }
        if (shapes.has(tag.local)) groups.push({ parts: [], hidden: false })
        if (tag.local === 'cNvPr' && truth(attr(tag, 'hidden'))) groups.at(-1).hidden = true
        if (tag.local === 'br') groups.at(-1).parts.push('\n')
      },
      text(value, stack) {
        if (stack.at(-1) === 't' && stack.includes('p') && stack.includes('spTree'))
          groups.at(-1).parts.push(value)
      },
      close(tag) {
        if (tag.local === 'p') groups.at(-1).parts.push('\n')
        if (shapes.has(tag.local)) {
          const shape = groups.pop()
          if (!shape.hidden) groups.at(-1).parts.push(shape.parts.join(''))
        }
      },
    })
    if (hidden) continue
    const text = groups[0].hidden ? '' : groups[0].parts.join('').trim()
    if (text) units.push({ label: '第 ' + number + ' 页', text: charge(text) })
    else warnings.add('有幻灯片未提取到可见正文，已保留原页码。')
  }
  warnings.add('PPT 按幻灯片顺序读取文本框和表格。未读取备注、图片、母版和图表，文字顺序可能与画面不同。')
  return units
}

function excel(ctx) {
  const { parse, charge, files, warnings } = ctx
  const shared = []
  if (files['xl/sharedStrings.xml']) {
    let parts
    parse('xl/sharedStrings.xml', {
      open(tag) {
        if (tag.local === 'si') parts = []
      },
      text(value, stack) {
        if (parts && stack.at(-1) === 't' && !stack.includes('rPh')) parts.push(value)
      },
      close(tag) {
        if (tag.local === 'si') {
          shared.push(parts.join(''))
          parts = null
        }
      },
    })
  }
  const blocks = []
  for (const { number, path } of officeOrder(ctx, 'xlsx')) {
    const hidden = new Int32Array(16386)
    const rows = []
    let started = false,
      zeroHeight = false,
      row = null,
      previous = 0,
      cell = null,
      last = 0
    parse(path, {
      open(tag, stack) {
        const name = tag.local
        if (name === 'sheetFormatPr') zeroHeight = truth(attr(tag, 'zeroHeight'))
        if (name === 'col' && stack.at(-1) === 'cols') {
          if (started) throw invalid()
          if (!truth(attr(tag, 'hidden')) && Number(attr(tag, 'width')) !== 0) return
          const start = Number(attr(tag, 'min')),
            end = Number(attr(tag, 'max'))
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > 16384)
            throw invalid()
          hidden[start]++
          hidden[end + 1]--
          warnings.add('已跳过隐藏行、列或零宽度内容。')
        }
        if (name === 'sheetData') {
          if (started) throw invalid()
          started = true
          for (let i = 1; i <= 16384; i++) hidden[i] += hidden[i - 1]
        }
        if (name === 'row' && stack.at(-1) === 'sheetData') {
          previous = Number(attr(tag, 'r') ?? previous + 1)
          if (!Number.isInteger(previous) || previous < 1 || previous > 1048576) throw invalid()
          if (
            truth(attr(tag, 'hidden')) ||
            Number(attr(tag, 'ht')) === 0 ||
            (zeroHeight && !off(attr(tag, 'hidden')) && !truth(attr(tag, 'customHeight')))
          ) {
            warnings.add('已跳过隐藏行、列或零宽度内容。')
            return false
          }
          last = 0
          row = []
        }
        if (row && name === 'c' && stack.at(-1) === 'row') {
          const ref = attr(tag, 'r')
          if (ref) {
            const m = /^([A-Z]{1,3})([0-9]{1,7})$/.exec(ref)
            if (!m || Number(m[2]) !== previous) throw invalid()
            last = 0
            for (const ch of m[1]) last = last * 26 + ch.charCodeAt(0) - 64
          } else last++
          if (last > 16384) throw invalid()
          if (hidden[last]) return false
          cell = { type: attr(tag, 't') || 'n', formula: false, parts: [] }
        }
        if (cell && name === 'f') {
          cell.formula = true
          warnings.add('已跳过公式及其缓存结果。如需检查，请先复制为可见值。')
          return false
        }
      },
      text(value, stack) {
        if (!cell) return
        if (
          cell.type === 'inlineStr' ? stack.at(-1) === 't' && !stack.includes('rPh') : stack.at(-1) === 'v'
        ) {
          cell.parts.push(value)
        }
      },
      close(tag) {
        if (tag.local === 'c' && cell) {
          let value = cell.parts.join('')
          if (value && !cell.formula) {
            if (cell.type === 's') {
              value = /^\d+$/.test(value) ? shared[Number(value)] : undefined
              if (value == null) warnings.add('有单元格的共享文本缺失，已略过。')
            } else if (cell.type === 'b') value = truth(value) ? 'TRUE' : 'FALSE'
            if (value?.trim()) row.push(charge(value))
          }
          cell = null
        }
        if (tag.local === 'row' && row) {
          if (row.length) rows.push({ number: previous, text: row.join('\t') })
          row = null
        }
      },
    })
    if (rows.length) blocks.push({ prefix: '工作表 ' + number, kind: '行', rows })
  }
  warnings.add('Excel 按可见行读取，省略空白单元格。日期、百分比和自定义格式可能显示原始值。')
  return blocks
}

export function readOffice(bytes, kind, warnings) {
  const ctx = reader(unpack(bytes, kind), warnings)
  if (kind === 'docx') return word(ctx)
  if (kind === 'pptx') return slides(ctx)
  return excel(ctx)
}
