/** XLSX·XLS 의 보이지 않는 글 알림: 숨긴 시트·행·열, 흰 바탕의 흰 글자, 3pt 미만 글자, 값을 그리지 않는 표시 형식. 글과 마크다운은 그대로 둔다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import type { InvisibleText, ParseSuccess } from "../src/types.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"
import { label, makeXls, mergeCells, number, rec } from "./review51-xls.js"

const NS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`
type Sheets = Parameters<typeof makeXlsx>[0]
type Opts = NonNullable<Parameters<typeof makeXlsx>[1]>

const read = async (sheets: Sheets, opts: Opts = {}): Promise<ParseSuccess> => {
  const r = await parse(await makeXlsx(sheets, opts))
  assert.ok(r.success)
  return r
}
const marks = (r: ParseSuccess): InvisibleText[] => r.blocks.flatMap(b => b.invisibleText ?? [])
const told = (r: ParseSuccess): string[] => (r.warnings ?? []).filter(w => w.code === "INVISIBLE_TEXT").map(w => w.message)

/** 글꼴·채움을 차례로 늘어놓은 styles.xml. xfs 는 [글꼴, 채움, 표시 형식] 번호 */
const styles = (o: { fonts?: string[]; fills?: string[]; xfs?: Array<[number, number, number?]>; formats?: Record<number, string>; dxfs?: string; colors?: string }): Opts["files"] => ({
  "xl/styles.xml": `<styleSheet ${NS}><numFmts>${Object.entries(o.formats ?? {}).map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${code}"/>`).join("")}</numFmts>`
    + `<fonts><font><sz val="11"/></font>${(o.fonts ?? []).map(f => `<font>${f}</font>`).join("")}</fonts>`
    + `<fills><fill><patternFill patternType="none"/></fill>${(o.fills ?? []).map(f => `<fill>${f}</fill>`).join("")}</fills>`
    + `<cellXfs><xf fontId="0" fillId="0" numFmtId="0"/>${(o.xfs ?? []).map(([font, fill, fmt]) => `<xf fontId="${font}" fillId="${fill}" numFmtId="${fmt ?? 0}"/>`).join("")}</cellXfs>`
    + `${o.dxfs ?? ""}${o.colors ?? ""}</styleSheet>`,
})
const cell = (ref: string, text: string, s = 0): string => `<c r="${ref}" s="${s}" t="inlineStr"><is><t>${text}</t></is></c>`
const row = (r: number, cells: string, attrs = ""): string => `<row r="${r}"${attrs}>${cells}</row>`
const solid = (color: string): string => `<patternFill patternType="solid"><fgColor ${color}/></patternFill>`
const WHITE = `<sz val="11"/><color rgb="FFFFFFFF"/>`

/** 명부 세 줄: A 열 이름, B 열 연락처 */
const roster = (attrs: Record<number, string> = {}): string => [["성명", "연락처"], ["김가온", "02-000-1234"], ["이나래", "02-000-5678"], ["박하늘", "02-000-9012"]]
  .map(([a, b], i) => row(i + 1, inlineCell(`A${i + 1}`, a) + inlineCell(`B${i + 1}`, b), attrs[i + 1] ?? "")).join("")

describe("XLSX 숨긴 시트·행·열", () => {
  it("숨긴 시트는 시트마다 한 곳으로 알리고 글은 그대로 낸다", async () => {
    const sheets = [{ name: "공개", rows: row(1, inlineCell("A1", "접수 현황")) }, { name: "원본", rows: roster() }, { name: "코드", rows: row(1, inlineCell("A1", "부서 코드 목록")) }]
    const plain = await read(sheets)
    const hidden = await read(sheets.map((s, i) => ({ ...s, ...(i ? { state: i === 1 ? "hidden" : "veryHidden" } : {}) })))
    assert.equal(hidden.markdown, plain.markdown)
    assert.deepEqual(marks(plain), [])
    assert.deepEqual(marks(hidden).map(m => [m.reason, m.cells, m.chars]), [["hidden", undefined, 47], ["hidden", undefined, 6]])
    assert.match(marks(hidden)[0].text, /^성명 연락처 김가온 02-000-1234/)
    assert.deepEqual(told(hidden), ["보이지 않는 글 1/2곳(숨긴 시트, 47자): 성명 연락처 김가온 02-000-1234 이나래 02-000-5678 박", "보이지 않는 글 2/2곳(숨긴 시트, 6자): 부서 코드 목록"])
    assert.deepEqual(hidden.warnings?.map(w => w.page), [2, 3])
  })

  it("숨긴 행과 열은 주소를 함께 낸다", async () => {
    const rows = await read([{ name: "명부", rows: roster({ 2: ` hidden="1"`, 4: ` hidden="true"` }) }])
    assert.deepEqual(marks(rows).map(m => [m.reason, m.cells, m.text]), [["hidden", "2:2,4:4", "김가온 02-000-1234 박하늘 02-000-9012"]])
    const cols = await read([{ name: "명부", rows: roster(), tail: `<cols><col min="1" max="1" width="9"/><col min="2" max="16384" hidden="1"/></cols>` }])
    assert.deepEqual(marks(cols).map(m => [m.cells, m.text.slice(0, 15)]), [["B:B", "연락처 02-000-1234"]])
    assert.deepEqual(told(cols), ["보이지 않는 글 1/1곳(숨긴 열 B:B, 36자): 연락처 02-000-1234 02-000-5678 02-000-9012"])
    assert.equal(cols.blocks.find(b => b.invisibleText)?.type, "table")
  })

  it("sheetData 앞에 적힌 숨긴 열도 읽고, 숨긴 행이 여럿이면 다섯 범위까지 적는다", async () => {
    const odd = Array.from({ length: 14 }, (_, i) => row(i + 1, inlineCell(`A${i + 1}`, `항목 ${i + 1}`), i % 2 ? ` hidden="1"` : "")).join("")
    const r = await read([{ name: "S", rows: "" }], { files: { "xl/worksheets/sheet1.xml": `<worksheet ${NS}><cols><col min="2" max="3" hidden="1"/></cols><sheetData>${odd}${row(20, inlineCell("C20", "보이지 않는 열"))}</sheetData></worksheet>` } })
    assert.deepEqual(marks(r).map(m => m.cells), ["2:2,4:4,6:6,8:8,10:10 외 2곳", "C:C"])
  })

  it("병합한 칸은 보이는 행과 열이 남아 있으면 보이는 글이다", async () => {
    const body = row(1, inlineCell("A1", "두 줄에 걸친 제목"), ` hidden="1"`) + row(2, inlineCell("B2", "본문"))
    assert.deepEqual(marks(await read([{ name: "S", rows: body, tail: `<mergeCells><mergeCell ref="A1:B2"/></mergeCells>` }])), [])
    assert.deepEqual(marks(await read([{ name: "S", rows: body, tail: `<mergeCells><mergeCell ref="A1:B1"/></mergeCells>` }])).map(m => m.cells), ["1:1"])
    const cols = `<cols><col min="1" max="2" hidden="1"/></cols>`, wide = row(1, inlineCell("A1", "두 열에 걸친 제목")) + row(2, inlineCell("D2", "본문"))
    assert.deepEqual(marks(await read([{ name: "S", rows: wide, tail: `${cols}<mergeCells><mergeCell ref="A1:B1"/></mergeCells>` }])).map(m => m.cells), ["A:A"])
    assert.deepEqual(marks(await read([{ name: "S", rows: wide, tail: `${cols}<mergeCells><mergeCell ref="A1:C1"/></mergeCells>` }])), [])
  })

  it("시트 이름과 같은 글이 숨어 있어도 제목이 아니라 표에 표시한다", async () => {
    const r = await read([{ name: "김가온", rows: row(1, inlineCell("A1", "접수 현황")) + row(2, inlineCell("A2", "김가온"), ` hidden="1"`) }])
    assert.deepEqual(r.blocks.map(b => [b.type, b.invisibleText?.map(m => m.cells)]), [["heading", undefined], ["table", ["2:2"]]])
  })

  it("숨긴 시트에 띄운 글상자의 글도 알린다", async () => {
    const drawing = `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:sp><xdr:txBody><a:p><a:r><a:t>검토 의견 초안</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor></xdr:wsDr>`
    const files = {
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="d1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>`,
      "xl/drawings/drawing1.xml": drawing,
    }
    const sheet = { name: "S", rows: row(1, inlineCell("A1", "표")), tail: `<drawing r:id="d1"/>` }
    assert.deepEqual(marks(await read([sheet], { files })), [])
    const r = await read([{ ...sheet, state: "hidden" }], { files })
    assert.deepEqual(r.blocks.map(b => [b.type, b.invisibleText?.map(m => m.text)]), [["heading", undefined], ["table", ["표"]], ["paragraph", ["검토 의견 초안"]]])
  })
})

describe("XLSX 흰 글자와 작은 글자", () => {
  const three = (s: number): string => row(1, cell("A1", "항목") + cell("B1", "비고")) + [2, 3, 4].map(r => row(r, cell(`A${r}`, `줄 ${r}`) + cell(`B${r}`, `숨은 글 ${r}`, s))).join("")

  it("흰 글자가 이어진 칸은 한 곳이고, 칠한 칸의 흰 글자는 보이는 글이다", async () => {
    const files = styles({ fonts: [WHITE], fills: [solid(`rgb="FF1F3864"`), solid(`rgb="FFFFFFFF"`), `<gradientFill><stop position="0"><color rgb="FF1F3864"/></stop></gradientFill>`], xfs: [[1, 0], [1, 1], [1, 2], [1, 3]] })
    const r = await read([{ name: "S", rows: three(1) }], { files })
    assert.deepEqual(marks(r), [{ text: "숨은 글 2 숨은 글 3 숨은 글 4", chars: 12, reason: "color", cells: "B2:B4" }])
    assert.deepEqual(told(r), ["보이지 않는 글 1/1곳(흰 글자 B2:B4, 12자): 숨은 글 2 숨은 글 3 숨은 글 4"])
    assert.equal(r.markdown, (await read([{ name: "S", rows: three(0) }], { files })).markdown)
    const gap = row(1, cell("B1", "숨은 글 1", 1)) + row(2, cell("B2", " ", 1)) + row(3, cell("B3", "숨은 글 3", 1)) + row(4, cell("A4", "보이는 글")) + row(5, cell("B5", "숨은 글 5", 1))
    assert.deepEqual(marks(await read([{ name: "S", rows: gap }], { files })).map(m => m.cells), ["B1:B3", "B5"], "글 없는 줄은 곳을 나누지 않는다")
    assert.deepEqual(marks(await read([{ name: "S", rows: three(2) }], { files })), [], "남색 채움")
    assert.equal(marks(await read([{ name: "S", rows: three(3) }], { files })).length, 1, "흰 채움")
    assert.deepEqual(marks(await read([{ name: "S", rows: three(4) }], { files })), [], "그러데이션 채움")
  })

  it("흰색을 적는 꼴: 테마 바탕색, 색 번호, 바꾼 색판. 어둡게 한 바탕색과 자동 색은 아니다", async () => {
    const seen = async (color: string, colors = ""): Promise<number> =>
      marks(await read([{ name: "S", rows: three(1) }], { files: styles({ fonts: [`<sz val="11"/><color ${color}/>`], xfs: [[1, 0]], colors }) })).length
    for (const color of [`theme="0"`, `indexed="9"`, `indexed="1"`, `indexed="65"`, `rgb="FFFAFAFA"`, `rgb="FFFFFF"`]) assert.equal(await seen(color), 1, color)
    for (const color of [`theme="1"`, `theme="0" tint="-0.35"`, `indexed="8"`, `indexed="64"`, `rgb="FFF2F2F2"`, `auto="1"`]) assert.equal(await seen(color), 0, color)
    const palette = `<colors><indexedColors>${["FF000000", "FF112233"].map(c => `<rgbColor rgb="${c}"/>`).join("")}</indexedColors></colors>`
    assert.equal(await seen(`indexed="1"`, palette), 0, "색판에서 바꾼 1번")
  })

  it("3pt 미만 글자와 값을 그리지 않는 표시 형식", async () => {
    const files = styles({ fonts: [`<sz val="1"/>`], formats: { 170: ";;;", 171: ";;", 172: "0;-0;;@" }, xfs: [[1, 0], [0, 0, 170], [0, 0, 171], [0, 0, 172]] })
    const num = (ref: string, s: number): string => `<c r="${ref}" s="${s}"><v>123456</v></c>`
    const r = await read([{ name: "S", rows: row(1, cell("A1", "작은 글자로 적은 글", 1) + cell("C1", "그리지 않는 글", 2) + num("D1", 2) + cell("F1", "숫자만 숨기는 칸", 3) + num("G1", 3) + num("I1", 4)
      + `<c r="K1" s="2" t="b"><v>1</v></c><c r="L1" s="2" t="e"><v>#N/A</v></c>`) }], { files })
    assert.deepEqual(marks(r).map(m => [m.reason, m.cells, m.text]), [["size", "A1", "작은 글자로 적은 글"], ["mode", "C1:D1", "그리지 않는 글 123456"], ["mode", "G1", "123456"]])
  })

  it("칸 글의 일부만 안 보이면 그 조각만, 흰 글꼴 칸이라도 제 글꼴로 보이는 조각은 빼고 알린다", async () => {
    const run = (text: string, font = ""): string => `<r>${font ? `<rPr>${font}</rPr>` : ""}<t xml:space="preserve">${text}</t></r>`
    const dark = `<sz val="11"/><color rgb="FF000000"/>`
    const items = [run("보이는 앞글 ") + run("숨은 뒷글", WHITE), run("검은 조각", dark), run("흰 칸 글 ") + run("검은 글", dark), `<t>서식 없는 글</t>`]
    const files = styles({ fonts: [WHITE], fills: [solid(`rgb="FF1F3864"`)], formats: { 170: ";;;" }, xfs: [[1, 0], [0, 1], [0, 0, 170]] })
    const at = (n: number, s: number): string => ["A", "C", "E", "G"].map((c, i) => `<c r="${c}${n}" s="${s}" ${s < 0 ? "" : `t="s"><v>${i}</v>`}</c>`).join("")
    const shared = { files, sharedStrings: `<sst ${NS}>${items.map(i => `<si>${i}</si>`).join("")}</sst>` }
    const want = [["A1", "숨은 뒷글"], ["A3", "보이는 앞글 숨은 뒷글"], ["E3", "흰 칸 글"], ["G3", "서식 없는 글"]]
    const s = await read([{ name: "S", rows: row(1, at(1, 0)) + row(3, at(3, 1)) + row(5, at(5, 2)) }], shared)
    assert.deepEqual(marks(s).map(m => [m.cells, m.text]).sort(), want)
    const inline = (n: number, style: number): string => ["A", "C", "E", "G"].map((c, i) => `<c r="${c}${n}" s="${style}" t="inlineStr"><is>${items[i]}</is></c>`).join("")
    const i = await read([{ name: "S", rows: row(1, inline(1, 0)) + row(3, inline(3, 1)) + row(5, inline(5, 2)) }], { files })
    assert.deepEqual(marks(i).map(m => [m.cells, m.text]).sort(), want)
    assert.equal(i.markdown, s.markdown)
    const none = await read([{ name: "S", rows: row(1, `<c r="A1" s="3" t="inlineStr"><is>${items[0]}</is></c>`) }], { files })
    assert.deepEqual(marks(none).map(m => [m.reason, m.text]), [["mode", "보이는 앞글 숨은 뒷글"]], "값을 그리지 않는 칸은 조각 글꼴과 상관없다")
    const painted = `<conditionalFormatting sqref="A1"><cfRule type="colorScale"/></conditionalFormatting>`
    assert.deepEqual(marks(await read([{ name: "S", rows: row(1, `<c r="A1" t="inlineStr"><is>${items[0]}</is></c>`), tail: painted }], { files })), [], "칠하는 조건부 서식 위의 흰 조각")
  })

  it("조건부 서식·표 서식이 칠하는 칸과 배경 그림이 있는 시트의 흰 글자는 알리지 않는다", async () => {
    const rule = (attrs: string): string => `<conditionalFormatting sqref="D9 B2:B4"><cfRule ${attrs}/></conditionalFormatting>`
    const files = styles({ fonts: [WHITE], xfs: [[1, 0]], dxfs: `<dxfs><dxf><fill><patternFill><bgColor rgb="FFC00000"/></patternFill></fill></dxf><dxf><font><b/></font></dxf></dxfs>` })
    const seen = async (tail: string, more: Opts["files"] = {}): Promise<number> => marks(await read([{ name: "S", rows: three(1), tail }], { files: { ...files, ...more } })).length
    assert.equal(await seen(""), 1)
    assert.equal(await seen(rule(`type="expression" dxfId="0"`)), 0, "칠하는 조건부 서식")
    assert.equal(await seen(rule(`type="expression" dxfId="1"`)), 1, "굵게만 하는 조건부 서식")
    assert.equal(await seen(rule(`type="colorScale"`)), 0, "색조")
    assert.equal(await seen(`<picture r:id="p1"/>`), 0, "배경 그림")
    const table = (style: string, stripes: number): Opts["files"] => ({
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="t1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>`,
      "xl/tables/table1.xml": `<table ${NS} id="1" ref="A1:B4"><tableStyleInfo name="${style}" showRowStripes="${stripes}"/></table>`,
    })
    assert.equal(await seen("", table("TableStyleMedium2", 0)), 0, "칠하는 표 서식")
    assert.equal(await seen("", table("TableStyleLight1", 0)), 1, "줄무늬를 끈 밝은 표 서식")
  })

  it("흰 칸과 보이는 칸이 번갈아 든 큰 시트도 곳 수가 묶인다", async () => {
    const rows = Array.from({ length: 4000 }, (_, i) => row(i + 1, Array.from({ length: 6 }, (_, c) => cell(`${"ABCDEF"[c]}${i + 1}`, `글${i}칸${c}`, (i + c) % 2)).join(""))).join("")
    const r = await read([{ name: "S", rows }], { files: styles({ fonts: [WHITE], xfs: [[1, 0]] }) })
    assert.equal(marks(r).length, 200)
    assert.equal(told(r).length, 21)
    assert.match(told(r)[20], /^보이지 않는 글 10000곳 가운데 20곳만/)
  })
})

describe("XLS 보이지 않는 글", () => {
  /** 고정 크기 레코드: [바이트 자리, 값] 목록을 u16 으로 적는다 */
  const fixed = (op: number, size: number, values: Array<[number, number]>): Buffer => {
    const d = Buffer.alloc(size)
    for (const [at, v] of values) d.writeUInt16LE(v, at)
    return rec(op, d)
  }
  const font = (height: number, icv: number): Buffer => fixed(0x0031, 16, [[0, height], [4, icv]])
  /** XF: 글꼴 번호, 표시 형식 번호, 채움 무늬(1 = 단색), 무늬 색 번호 */
  const xf = (ifnt: number, ifmt = 0, fill = 0, fore = 0): Buffer => fixed(0x00e0, 20, [[0, ifnt], [2, ifmt], [16, fill << 10], [18, fore]])
  const format = (id: number, code: string): Buffer => {
    const d = Buffer.alloc(5)
    d.writeUInt16LE(id, 0)
    d.writeUInt16LE(code.length, 2)
    return rec(0x041e, Buffer.concat([d, Buffer.from(code, "latin1")]))
  }
  const styled = (cell: Buffer, ixfe: number): Buffer => { cell.writeUInt16LE(ixfe, 8); return cell }
  const hiddenRow = (r: number): Buffer => fixed(0x0208, 16, [[0, r], [12, 0x20]])
  const hiddenCols = (from: number, to: number): Buffer => fixed(0x007d, 12, [[0, from], [2, to], [8, 1]])
  const BLACK = 0x7fff, WHITE_ICV = 9
  /** 글꼴 0~3 은 보통 글꼴(FontIndex 4 는 없는 번호라 다섯째 레코드가 5번) */
  const plain = [font(220, BLACK), font(220, BLACK), font(220, BLACK), font(220, BLACK)]
  const readXls = async (sheets: Parameters<typeof makeXls>[0], globals: Buffer[] = []): Promise<ParseSuccess> => {
    const r = await parse(makeXls(sheets, globals))
    assert.ok(r.success)
    return r
  }

  it("숨긴 시트·행·열. 병합한 칸은 보이는 행이 남아 있으면 보인다", async () => {
    const cells = [["성명", "연락처"], ["김가온", "02-000-1234"], ["이나래", "02-000-5678"]].flatMap((r, i) => r.map((t, c) => label(i, c, t)))
    const sheets = [{ name: "공개", records: [label(0, 0, "접수 현황")] }, { name: "원본", records: cells, state: 1 }, { name: "코드", records: [label(0, 0, "부서 코드 목록")], state: 2 }]
    const r = await readXls(sheets)
    assert.deepEqual(marks(r).map(m => [m.reason, m.cells, m.chars]), [["hidden", undefined, 33], ["hidden", undefined, 6]])
    assert.equal(r.markdown, (await readXls(sheets.map(({ name, records }) => ({ name, records })))).markdown)
    assert.deepEqual(marks(await readXls([{ name: "S", records: [hiddenRow(1), ...cells] }])).map(m => [m.cells, m.text]), [["2:2", "김가온 02-000-1234"]])
    assert.deepEqual(marks(await readXls([{ name: "S", records: [hiddenCols(1, 255), ...cells] }])).map(m => [m.cells, m.text]), [["B:B", "연락처 02-000-1234 02-000-5678"]])
    assert.deepEqual(marks(await readXls([{ name: "S", records: [hiddenRow(1), ...cells, ...mergeCells([[1, 2, 0, 0], [1, 1, 1, 1]])] }])).map(m => m.text), ["02-000-1234"])
  })

  it("흰 글자·작은 글자·그리지 않는 표시 형식. 칠한 칸과 조건부 서식·배경 그림 위의 흰 글자는 뺀다", async () => {
    const globals = [...plain, font(220, WHITE_ICV), font(40, BLACK), format(170, ";;;"),
      xf(0), xf(5), xf(5, 0, 1, 18), xf(5, 0, 1, WHITE_ICV), xf(6), xf(0, 170)]
    const cells = (): Buffer[] => [1, 2, 3, 4, 5].map(k => styled(label(k * 2, 1, `서식 ${k}번 칸`), k)).concat(styled(number(10, 2, 1234), 5))
    const found = async (...more: Buffer[]): Promise<string[][]> => marks(await readXls([{ name: "S", records: [...cells(), ...more] }], globals)).map(m => [m.reason, m.cells ?? "", m.text])
    const rest = [["size", "B9", "서식 4번 칸"], ["mode", "B11:C11", "서식 5번 칸 1234"]]
    assert.deepEqual(await found(), [["color", "B3", "서식 1번 칸"], ["color", "B7", "서식 3번 칸"], ...rest])
    assert.deepEqual(await found(fixed(0x01b0, 14, [[0, 1], [4, 0], [6, 4], [8, 0], [10, 3]])), [["color", "B7", "서식 3번 칸"], ...rest], "조건부 서식 A1:D5")
    assert.deepEqual(await found(fixed(0x0879, 26, [[0, 0x0879], [12, 1], [16, 5], [18, 9], [20, 0], [22, 3]])), [["color", "B3", "서식 1번 칸"], ...rest], "조건부 서식(2007) A6:D10")
    assert.deepEqual(await found(rec(0x00e9, Buffer.alloc(8))), rest, "배경 그림")
    // 색판에서 9번을 진한 남색으로 바꾼 문서
    const palette = Buffer.alloc(2 + 56 * 4)
    palette.writeUInt16LE(56, 0)
    palette.set([0x1f, 0x38, 0x64], 2 + 4)
    assert.deepEqual(marks(await readXls([{ name: "S", records: cells() }], [rec(0x0092, palette), ...globals])).map(m => m.reason), ["size", "mode"])
  })

  it("공유 문자열의 서식 조각: 안 보이는 조각만, 흰 글꼴 칸이면 제 글꼴로 보이는 조각을 뺀다", async () => {
    const sst = (items: Array<{ text: string; runs: Array<[number, number]> }>): Buffer => {
      const head = Buffer.alloc(8)
      head.writeUInt32LE(items.length, 0)
      head.writeUInt32LE(items.length, 4)
      return rec(0x00fc, Buffer.concat([head, ...items.flatMap(({ text, runs }) => {
        const h = Buffer.alloc(5)
        h.writeUInt16LE(text.length, 0)
        h[2] = 0x01 | 0x08
        h.writeUInt16LE(runs.length, 3)
        const r = Buffer.alloc(4 * runs.length)
        runs.forEach(([ich, ifnt], k) => { r.writeUInt16LE(ich, 4 * k); r.writeUInt16LE(ifnt, 4 * k + 2) })
        return [h, Buffer.from(text, "utf16le"), r]
      })]))
    }
    const shared = (row: number, isst: number, ixfe: number): Buffer => {
      const d = Buffer.alloc(10)
      d.writeUInt16LE(row, 0)
      d.writeUInt16LE(ixfe, 4)
      d.writeUInt32LE(isst, 6)
      return rec(0x00fd, d)
    }
    const items = [{ text: "보이는 앞글 숨은 뒷글", runs: [[7, 5]] as Array<[number, number]> }, { text: "흰 칸 글 검은 글", runs: [[6, 0]] as Array<[number, number]> }]
    const globals = [...plain, font(220, WHITE_ICV), xf(0), xf(5), sst(items)]
    const r = await readXls([{ name: "S", records: [shared(0, 0, 0), shared(2, 1, 0), shared(4, 0, 1), shared(6, 1, 1)] }], globals)
    assert.deepEqual(marks(r).map(m => [m.cells, m.text]), [["A1", "숨은 뒷글"], ["A5", "보이는 앞글 숨은 뒷글"], ["A7", "흰 칸 글"]])
  })
})
