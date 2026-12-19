/**
 * XLS 칸 글의 위·아래첨자: 공유 문자열(SST)의 서식 run([MS-XLS] 2.5.129 FormatRun = ich·ifnt)이 가리키는
 * Font 레코드(2.4.122)의 sss(1 위첨자, 2 아래첨자)를 <sup>·<sub> 로. FontIndex 4 는 없는 번호라 5 부터 하나 앞 Font.
 * XLSX 와 같은 규칙, scriptTags: false 면 태그만 걷는다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { decodeSSTRuns } from "../src/xls/sst.js"
import { makeXls, rec } from "./review51-xls.js"

const OP_FONT = 0x0031, OP_SST = 0x00fc, OP_LABELSST = 0x00fd, OP_CONTINUE = 0x003c

/** Font: dyHeight·flags·icv·bls·sss·uls·bFamily·bCharSet·unused·이름(ShortXLUnicodeString) */
function font(sss = 0): Buffer {
  const b = Buffer.alloc(14 + 5)
  b.writeUInt16LE(220, 0)
  b.writeUInt16LE(0x7fff, 4)
  b.writeUInt16LE(400, 6)
  b.writeUInt16LE(sss, 8)
  b.writeUInt8(5, 14) // cch
  b.writeUInt8(0, 15) // 압축 글자
  b.write("Arial".slice(0, 3), 16, "latin1")
  return rec(OP_FONT, b.subarray(0, 19))
}
/** 기본 Font 4개(0~3) + 5(위첨자, FontIndex 5) + 6(아래첨자, FontIndex 6) */
const FONTS = [font(), font(), font(), font(), font(1), font(2)]
const SUP = 5, SUB = 6

/** XLUnicodeRichExtendedString — runs 가 있으면 fRichSt */
function xstr(text: string, runs: Array<[number, number]> = []): Buffer {
  const head = Buffer.alloc(runs.length ? 5 : 3)
  head.writeUInt16LE(text.length, 0)
  head.writeUInt8(0x01 | (runs.length ? 0x08 : 0), 2)
  if (runs.length) head.writeUInt16LE(runs.length, 3)
  const rb = Buffer.alloc(4 * runs.length)
  runs.forEach(([ich, ifnt], k) => { rb.writeUInt16LE(ich, 4 * k); rb.writeUInt16LE(ifnt, 4 * k + 2) })
  return Buffer.concat([head, Buffer.from(text, "utf16le"), rb])
}

function sst(strings: Buffer[]): Buffer {
  const h = Buffer.alloc(8)
  h.writeUInt32LE(strings.length, 0)
  h.writeUInt32LE(strings.length, 4)
  return rec(OP_SST, Buffer.concat([h, ...strings]))
}

function labelSst(row: number, col: number, isst: number): Buffer {
  const b = Buffer.alloc(10)
  b.writeUInt16LE(row, 0)
  b.writeUInt16LE(col, 2)
  b.writeUInt32LE(isst, 6)
  return rec(OP_LABELSST, b)
}

async function cells(strings: Buffer[], opts?: Parameters<typeof parse>[1], fonts = FONTS) {
  const buf = makeXls([{ name: "S1", records: strings.map((_, i) => labelSst(i, 0, i)) }], [...fonts, sst(strings)])
  const r = await parse(buf, opts)
  assert.ok(r.success, r.success ? "" : r.error)
  const t = r.blocks.find(b => b.type === "table")?.table
  assert.ok(t)
  return { r, col: t.cells.map(row => row[0].text) }
}

describe("XLS 칸 첨자 (SST 서식 run 의 Font.sss)", () => {
  it("위·아래첨자 run 을 <sup>·<sub> 로, 첫 run 앞은 칸 글꼴(평문)", async () => {
    const { r, col } = await cells([
      xstr("면적(m2)", [[4, SUP], [5, 0]]),
      xstr("H2O", [[1, SUB], [2, 0]]),
      xstr("10-3 mol", [[2, SUP], [4, 0]]),
    ])
    assert.deepEqual(col, ["면적(m<sup>2</sup>)", "H<sub>2</sub>O", "10<sup>-3</sup> mol"])
    assert.ok(r.success && r.markdown.includes("m<sup>2</sup>"))
  })

  it("FontIndex 4 는 없는 번호: 5 는 다섯째 Font(인덱스 4) 를 본다", async () => {
    // Font 5 개뿐: 다섯째가 위첨자 → FontIndex 5 가 위첨자, FontIndex 4 는 무시
    const { col } = await cells([xstr("ab", [[0, 4], [1, 5]])], undefined, [font(), font(), font(), font(), font(1)])
    assert.deepEqual(col, ["a<sup>b</sup>"])
  })

  it("첨자 Font 가 없으면 종전과 같다 (run 은 읽지 않음)", async () => {
    const { col } = await cells([xstr("m2", [[1, 1]])], undefined, [font(), font()])
    assert.deepEqual(col, ["m2"])
  })

  it("공백은 태그 밖, ich 가 어긋난 차례여도 글자는 그대로", async () => {
    const { col } = await cells([xstr("x10 y", [[3, 0], [1, SUP]])])
    assert.deepEqual(col, ["x<sup>10</sup> y"])
  })

  it("원문 글자 <sup>·$ 는 이스케이프되어 표지와 섞이지 않는다", async () => {
    const { col } = await cells([xstr("$<sup>2", [[6, SUP]])])
    assert.deepEqual(col, ["\\$\\<sup><sup>2</sup>"])
  })

  it("scriptTags: false 면 태그만 걷고, plain 은 ^ 표기", async () => {
    const off = await cells([xstr("m2", [[1, SUP]])], { scriptTags: false })
    assert.deepEqual(off.col, ["m2"])
    assert.ok(off.r.success && !off.r.markdown.includes("<sup>"))
    const plain = await cells([xstr("m2", [[1, SUP]])], { plain: true })
    assert.ok(plain.r.success && plain.r.markdown.includes("m^2"))
  })

  it("run 이 CONTINUE 레코드로 넘어가도 읽는다 (run 앞에는 새 flags 바이트가 없다)", () => {
    const s = xstr("m2", [[1, SUP]])
    const h = Buffer.alloc(8)
    h.writeUInt32LE(1, 0)
    h.writeUInt32LE(1, 4)
    const body = Buffer.concat([h, s])
    const cut = body.length - 3 // run 4바이트 가운데에서 가름
    const records = [
      { opcode: OP_SST, offset: 0, data: body.subarray(0, cut) },
      { opcode: OP_CONTINUE, offset: 0, data: body.subarray(cut) },
    ]
    const out = decodeSSTRuns(records as never, i => (i === SUP ? "sup" : null))
    assert.deepEqual(out.strings, ["m2"])
    assert.deepEqual(out.runs.get(0), [[1, "sup"]])
  })

  it("잘린 run 목록은 run 없이 글만", () => {
    const s = xstr("m2", [[1, SUP]])
    const h = Buffer.alloc(8)
    h.writeUInt32LE(1, 0)
    h.writeUInt32LE(1, 4)
    const body = Buffer.concat([h, s]).subarray(0, 8 + s.length - 2)
    const out = decodeSSTRuns([{ opcode: OP_SST, offset: 0, data: body }] as never, () => "sup")
    assert.deepEqual(out.strings, ["m2"])
    assert.equal(out.runs.size, 0)
  })
})
