import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { readDocument, splitText } from '../src/documents.js'

const encode = (s) => strToU8(s)
const archive = (parts) =>
  zipSync(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, encode(xml)])))
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const body = (data) => data.units.map((u) => u.text).join('')
const word = (xml) => '<w:document xmlns:w="urn:word"><w:body>' + xml + '</w:body></w:document>'
const para = (s) => '<w:p><w:r><w:t>' + s + '</w:t></w:r></w:p>'
const relationships = (...rows) =>
  '<Relationships>' +
  rows
    .map(
      ([id, type, target, external]) =>
        '<Relationship Id="' +
        id +
        '" Type="' +
        rel +
        '/' +
        type +
        '" Target="' +
        target +
        '"' +
        (external ? ' TargetMode="External"' : '') +
        '/>',
    )
    .join('') +
  '</Relationships>'

test('pasted notes split at paragraphs, preserve text and avoid copying content into labels', () => {
  const lines = ['行程', '排期', '主办方'].map(
    (s, i) => '## ' + s + '\r\n' + '每日上午八点到北门集合。'.repeat(4) + i,
  )
  const text = lines.join('\r\n\r\n')
  const data = splitText(text)
  assert.equal(body(data), text)
  assert.equal(data.units.length, 3)
  assert.ok(data.units.every((u, i) => u.text.trim() === lines[i] && !u.label.includes('集合')))
  assert.match(data.units[1].label, /第 4–5 行/)
})

test('single paragraphs, English, emoji and common lengths yield usable checks', () => {
  const texts = [
    'There are five stops on this route. '.repeat(30),
    '材料'.repeat(100),
    '明天上午十点集合。'.repeat(160),
    '🌱'.repeat(321),
    '文'.repeat(92),
  ]
  for (const text of texts) {
    const parsed = splitText(text)
    assert.equal(body(parsed), text)
    assert.ok(parsed.units.every((unit) => unit.text.length >= 45 && unit.text.isWellFormed()))
    assert.ok(parsed.units.length >= (text.length >= 200 ? 3 : 2))
    assert.equal(new Set(parsed.units.map((u) => u.label)).size, parsed.units.length)
  }
  assert.deepEqual(splitText('\n\t').units, [])
  assert.ok(splitText('few').warnings.length)
  assert.throws(() => splitText('大'.repeat(2000001)), /分批/)
})

test('text encoding, BOM, binary and unsupported files', async () => {
  const s = '测试 documents!'
  const le = Buffer.from('\ufeff' + s, 'utf16le')
  for (const bytes of [encode('\ufeff' + s), le, Buffer.from(le).swap16(), le.subarray(2)]) {
    assert.equal(body(await readDocument(bytes, 'notes.MD')), s)
  }
  const gb = await readDocument(Uint8Array.of(0xb2, 0xe2, 0xca, 0xd4), 'notes.txt')
  assert.equal(body(gb), '测试')
  assert.match(gb.warnings.join(''), /GB18030/)
  await assert.rejects(readDocument(Uint8Array.of(255, 255, 255), 'bad.txt'), /编码/)
  await assert.rejects(readDocument(encode('\x01\x02\x03'), 'bad.txt'), /非文本/)
  await assert.rejects(readDocument(encode('x'), 'bad.docm'), /暂不支持/)
})

test('CSV, TSV keep quoted commas, embedded newlines and leading zeroes', async () => {
  const data = await readDocument(encode('代号,说明\r\n0001,"a,b"\r\n0002,"first\r\nsecond"\r\n'), 'a.csv')
  assert.equal(body(data), '代号\t说明\n0001\ta,b\n0002\tfirst\r\nsecond')
  assert.match(data.units[0].label, /第 1–3 条记录/)
  const tsv = await readDocument(encode('a\tb\n1\t2\t3'), 'a.tsv')
  assert.match(tsv.warnings.join(''), /列数/)
  await assert.rejects(readDocument(encode('a,b\n"bad,b'), 'a.csv'), /引号/)
})

test('Word body joins visible runs, ignores revisions, hidden styles, deleted rows, comments and drawing contents', async () => {
  const data = await readDocument(
    archive({
      'word/document.xml': word(
        '<w:p><w:r><w:t>公开</w:t><w:tab/><w:t>文本</w:t></w:r><w:del><w:r><w:t>secret</w:t></w:r></w:del>' +
          '<w:r><w:instrText>secret</w:instrText></w:r>' +
          '<w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r>' +
          '<w:r><w:rPr><w:rStyle w:val="derived"/></w:rPr><w:t>secret</w:t></w:r>' +
          '<w:ins><w:r><w:t>新增</w:t></w:r></w:ins></w:p>' +
          '<w:tbl><w:tr><w:trPr><w:del/></w:trPr><w:tc>' +
          para('secret') +
          '</w:tc></w:tr>' +
          '<w:tr><w:tc><w:tcPr><w:cellDel/></w:tcPr>' +
          para('secret') +
          '</w:tc></w:tr></w:tbl>' +
          '<w:moveFrom>' +
          para('secret') +
          '</w:moveFrom><w:drawing>' +
          para('secret') +
          '</w:drawing>' +
          para('end'),
      ),
      'word/styles.xml':
        '<w:styles xmlns:w="urn:word"><w:style w:styleId="base"><w:rPr><w:vanish/></w:rPr></w:style>' +
        '<w:style w:styleId="derived"><w:basedOn w:val="base"/></w:style></w:styles>',
      'word/comments.xml': para('secret'),
      'word/header1.xml': para('secret'),
      'word/vbaProject.bin': 'never run',
    }),
    'notes.docx',
  )
  assert.equal(body(data), '公开\t文本新增\nend')
  assert.doesNotMatch(JSON.stringify(data), /secret/)
})

test('slides follow declared order and preserve original numbers while skipping hidden and unlinked content', async () => {
  const shape = (s, attr = '') =>
    '<p:sp><p:cNvPr ' + attr + '/><a:p><a:r><a:t>' + s + '</a:t></a:r></a:p></p:sp>'
  const slide = (shapes, attr = '') =>
    '<p:sld xmlns:p="urn:slides" xmlns:a="urn:a" ' + attr + '><p:spTree>' + shapes + '</p:spTree></p:sld>'
  const data = await readDocument(
    archive({
      'ppt/presentation.xml':
        '<p:presentation xmlns:p="urn:slides" xmlns:r="' +
        rel +
        '"><p:sldIdLst>' +
        '<p:sldId id="257" r:id="b"/><p:sldId id="258" r:id="c"/><p:sldId id="256" r:id="a"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': relationships(
        ['a', 'slide', 'slides/slide1.xml'],
        ['b', 'slide', '/ppt/slides/slide2.xml'],
        ['c', 'slide', 'slides/slide3.xml'],
      ),
      'ppt/slides/slide1.xml': slide(shape('last')),
      'ppt/slides/slide2.xml': slide(shape('第一页') + shape('secret', 'hidden="true"')),
      'ppt/slides/slide3.xml': slide(shape('secret'), 'show="0"'),
      'ppt/slides/slide4.xml': slide(shape('secret')),
      'ppt/notesSlides/notesSlide1.xml': slide(shape('secret')),
    }),
    'slides.pptx',
  )
  assert.deepEqual(data.units, [
    { label: '第 1 页', text: '第一页' },
    { label: '第 3 页', text: 'last' },
  ])
  assert.match(data.warnings.join(''), /隐藏/)
})

const xlsx = (sheet, strings) =>
  archive({
    'xl/workbook.xml':
      '<workbook xmlns:r="' +
      rel +
      '"><sheets><sheet r:id="a" name="A"/>' +
      '<sheet r:id="b" name="secret" state="veryHidden"/><sheet r:id="c" name="remote"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': relationships(
      ['a', 'worksheet', 'worksheets/sheet1.xml'],
      ['b', 'worksheet', 'worksheets/sheet2.xml'],
      ['c', 'worksheet', 'https://example.invalid/secret', true],
    ),
    'xl/sharedStrings.xml': strings,
    'xl/worksheets/sheet1.xml': sheet,
    'xl/worksheets/sheet2.xml':
      '<worksheet><sheetData><row><c><v>secret</v></c></row></sheetData></worksheet>',
  })

test('visible worksheet data only, preserving original row positions', async () => {
  const data = await readDocument(
    xlsx(
      '<worksheet><cols><col min="2" max="4" hidden="1"/><col min="6" max="6" width="0"/></cols><sheetData>' +
        '<row r="4"><c r="A4" t="s"><v>0</v></c><c r="D4"><v>secret</v></c><c r="E4"><v>007</v></c>' +
        '<c r="F4"><v>secret</v></c><c r="G4"><f>secret</f><v>secret</v></c></row>' +
        '<row r="5" hidden="1"><c><v>secret</v></c></row><row r="6" ht="0"><c><v>secret</v></c></row>' +
        '<row r="7"><c t="inlineStr"><is><t>visible</t></is></c></row></sheetData></worksheet>',
      '<sst><si><r><t>中</t></r><r><t>文</t></r><rPh><t>secret</t></rPh></si><si><t>secret</t></si></sst>',
    ),
    'a.xlsx',
  )
  assert.equal(body(data), '中文\t007\nvisible')
  assert.match(data.units[0].label, /工作表 1 · 第 4–7 行/)
  assert.doesNotMatch(JSON.stringify(data), /secret/)
  assert.match(data.warnings.join(''), /公式/)
  assert.match(data.warnings.join(''), /外部/)
})

test('reject corrupt, oversized, deeply nested or entity-bearing documents without disclosing text', async () => {
  const read = (xml) => readDocument(archive({ 'word/document.xml': xml }), 'a.docx')
  await assert.rejects(readDocument(encode('bad'), 'a.docx'), /无法安全/)
  await assert.rejects(read(word(para('x'.repeat(2_000_000)))), /上限|无法安全/)
  await assert.rejects(
    read('<!DOCTYPE test [<!ENTITY a SYSTEM "file:///secret">]>' + word(para('&a;'))),
    /无法安全/,
  )
  await assert.rejects(
    read(word('<secret>')),
    (e) => !e.message.includes('secret') && /无法安全/.test(e.message),
  )
  await assert.rejects(read(word('<a>'.repeat(81) + '</a>'.repeat(81))), /上限/)
  const strings = '<sst><si><t>' + 'x'.repeat(1000) + '</t></si></sst>'
  const sheet =
    '<worksheet><sheetData><row>' + '<c t="s"><v>0</v></c>'.repeat(2001) + '</row></sheetData></worksheet>'
  await assert.rejects(readDocument(xlsx(sheet, strings), 'a.xlsx'), /上限/)
})
