/** XLS HYPERLINK("주소", 글) 수식 칸: 주소는 FORMULA 레코드의 수식 토큰(Rgce)에만 있다 → XLSX 와 같은 "[글](주소)" */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { hyperlinkRgce } from "../src/xls/hlink.js"
import { makeXlsx } from "./review46-ooxml.js"
import { label, makeXls, number, rec } from "./review51-xls.js"

/** PtgStr: 0x17 cch fHighByte 글 (라틴 글은 1바이트로) */
const str = (s: string): Buffer => {
  const wide = /[^\x00-\xff]/.test(s)
  return Buffer.concat([Buffer.from([0x17, s.length, wide ? 1 : 0]), Buffer.from(s, wide ? "utf16le" : "latin1")])
}
/** PtgRef(값 종류) A{row+1} */
const refA = (row: number): Buffer => Buffer.from([0x44, row & 0xff, row >> 8, 0, 0xc0])
/** PtgFuncVar(값 종류): 인자 수와 함수 번호 */
const func = (args: number, tab = 0x0167): Buffer => Buffer.from([0x42, args, tab & 0xff, tab >> 8])
const CONCAT = Buffer.from([0x08])

/** FORMULA(0x0006) + 결과 STRING(0x0207). value 가 undefined 면 결과가 빈 글(계산한 적 없는 칸) */
function formula(row: number, col: number, rgce: Buffer[], value?: string): Buffer[] {
  const tokens = Buffer.concat(rgce)
  const d = Buffer.alloc(22)
  d.writeUInt16LE(row, 0)
  d.writeUInt16LE(col, 2)
  d[6] = value === undefined ? 3 : 0
  d.writeUInt16LE(0xffff, 12)
  d.writeUInt16LE(tokens.length, 20)
  const out = [rec(0x0006, Buffer.concat([d, tokens]))]
  if (value !== undefined) {
    const s = Buffer.alloc(3)
    s.writeUInt16LE(value.length, 0)
    s[2] = 1
    out.push(rec(0x0207, Buffer.concat([s, Buffer.from(value, "utf16le")])))
  }
  return out
}

async function column(rows: Array<(row: number) => Buffer[]>, tail: Buffer[] = []): Promise<string[]> {
  const records = [label(0, 0, "구분"), label(0, 1, "링크"), ...rows.flatMap((f, i) => [label(i + 1, 0, "가"), ...f(i + 1)]), ...tail]
  const r = await parse(makeXls([{ name: "S", records }]))
  assert.ok(r.success, r.success ? "" : r.error)
  const table = r.success ? r.blocks.find(b => b.type === "table")?.table : undefined
  assert.ok(table)
  return table.cells.slice(1).map(row => row[1].text)
}
const at = (rgce: Buffer[], value?: string) => (row: number) => formula(row, 1, rgce, value)

describe("XLS HYPERLINK 수식", () => {
  it("저장된 결과 글에 수식의 주소를 입힌다", async () => {
    assert.deepEqual(await column([
      at([str("https://example.com/a?x=1&y=2"), str("누리집"), func(2)], "누리집"),
      at([str("https://example.com/b"), func(1)], "https://example.com/b"),
      at([str("mailto:kim@example.com"), refA(3), str("님"), CONCAT, func(2)], "가님"),
      at([str("https://example.com/자료"), Buffer.from([0x19, 0x40, 0, 1]), str("[1] $5"), func(2)], "[1] $5"),
    ]), [
      "[누리집](https://example.com/a?x=1&y=2)",
      "[https://example.com/b](https://example.com/b)",
      "[가님](mailto:kim@example.com)",
      "[&#91;1&#93; \\$5](https://example.com/자료)",
    ])
  })

  it("결과가 빈 채로 저장된 칸도 보이는 글이 상수면 링크로", async () => {
    assert.deepEqual(await column([
      at([str("https://example.com/a"), str("자료 $1"), func(2)]),
      at([str("https://example.com/b"), func(1)]),
      at([str("https://example.com/c"), refA(3), func(2)]),
      at([str("https://example.com/d"), str(""), func(2)]),
    ]), ["[자료 \\$1](https://example.com/a)", "[https://example.com/b](https://example.com/b)", "", ""])
  })

  it("주소를 모르거나 허용하지 않는 주소·이 문서 안 위치·더 큰 식이면 글만", async () => {
    assert.deepEqual(await column([
      at([refA(1), str("셀 참조"), func(2)], "셀 참조"),
      at([str("https://example.com/"), refA(2), CONCAT, str("이어 붙인 주소"), func(2)], "이어 붙인 주소"),
      at([str("javascript:alert(1)"), str("나쁜 주소"), func(2)], "나쁜 주소"),
      at([str("#S!A1"), str("안쪽"), func(2)], "안쪽"),
      at([str("https://example.com/a"), str("가"), func(2), str("나"), CONCAT], "가나"),
      at([str("https://example.com/a"), str("가"), func(2, 0x0150)], "다른 함수"),
    ]), ["셀 참조", "이어 붙인 주소", "나쁜 주소", "안쪽", "가나", "다른 함수"])
  })

  it("같은 표를 XLSX 로 저장한 것과 마크다운이 같다", async () => {
    const link = (i: number) => [`https://example.com/d/${i}?a=1`, `자료 ${i}호`] as const
    const n = 50
    const xls = await parse(makeXls([{ name: "S", records: Array.from({ length: n }, (_, i) => [number(i, 0, i), ...formula(i, 1, [str(link(i)[0]), str(link(i)[1]), func(2)], link(i)[1])]).flat() }]))
    const xlsx = await parse(await makeXlsx([{ name: "S", rows: Array.from({ length: n }, (_, i) =>
      `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c><c r="B${i + 1}" t="str"><f>HYPERLINK("${link(i)[0]}","${link(i)[1]}")</f><v>${link(i)[1]}</v></c></row>`).join("") }]))
    assert.ok(xls.success && xlsx.success)
    assert.equal(xls.markdown, xlsx.markdown)
    assert.equal(xls.markdown.match(/\]\(https:/g)?.length, n)
  })

  it("잘리거나 깨진 토큰은 던지지 않고 링크를 내지 않는다", () => {
    const whole = Buffer.concat([str("https://example.com/자료"), refA(1), str("님"), CONCAT, func(2)])
    assert.deepEqual(hyperlinkRgce(whole), { target: "https://example.com/자료" })
    for (let n = 0; n < whole.length; n++) assert.equal(hyperlinkRgce(whole.subarray(0, n)), null)
    for (let i = 0; i < whole.length; i++) for (const v of [0x00, 0x08, 0x12, 0x19, 0x22, 0x42, 0xff]) {
      const d = Buffer.from(whole)
      d[i] = v
      hyperlinkRgce(d)
    }
    assert.equal(hyperlinkRgce(Buffer.concat([str("https://example.com/"), func(0)])), null)
    assert.equal(hyperlinkRgce(Buffer.concat([str("https://example.com/"), str("가"), str("나"), func(3)])), null)
  })
})
