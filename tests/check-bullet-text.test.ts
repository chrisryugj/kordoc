/**
 * 체크형 글머리표(정의의 checkable)를 글로 읽는다. 한/글은 문단 모양이 켜져(checked) 있으면 켜진 글자를, 꺼져 있으면 보통 글자를 찍고 글이 없는
 * 문단에도 찍는다(render-check-bullet.test.ts 의 한컴 2024 인쇄 결과와 같은 규칙). "해당 여부" 칸처럼 상자만 있는 칸이 빈칸으로 나와 무엇을
 * 골랐는지 알 수 없었고, 글이 있는 문단은 켜져 있어도 꺼진 글자로 나왔다. HWPX·HWP 5.x 가 같은 글을 낸다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, type ParseOptions } from "../src/index.js"
import { patchHwpx } from "../src/roundtrip/patcher.js"
import { openHwpxDocument } from "../src/roundtrip/session.js"
import { patchHwp } from "../src/roundtrip/hwp5-patch.js"
import { buildHwp, rec, utf16 } from "./fixtures/hwp5-patch-fixture.js"

// 글머리표 정의: 1 체크형, 2 같은 글자의 보통 글머리표, 3 켜진 글자가 없는 체크형, 4 보통 글머리표
const BULLETS = [{ on: "☑", checkable: 1 }, { on: "☑", checkable: 0 }, { on: "", checkable: 1 }, { char: "■", on: "", checkable: 0 }].map(b => ({ char: "☐", ...b }))
/** 문단: 글과 글머리표 정의(없으면 0), 켜짐 */
type P = { t?: string; b?: number; on?: boolean }
const box = (on: boolean, t = "", b = 1): P => ({ t, b, on })
const para = (t: string): P => ({ t })
/** 문단 모양 번호: 정의마다 꺼짐·켜짐 */
const shapeOf = (p: P): number => (p.b ?? 0) * 2 + (p.on ? 1 : 0)
const SHAPES = Array.from({ length: (BULLETS.length + 1) * 2 }, (_, i) => ({ b: i >> 1, on: i % 2 }))
type Body = Array<P | P[][][]>

const NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"'
const HEAD = `<?xml version="1.0"?><hh:head ${NS} version="1.4" secCnt="1"><hh:refList><hh:charProperties itemCnt="2"><hh:charPr id="0" height="1000"/><hh:charPr id="1" height="2400"/></hh:charProperties>` +
  `<hh:bullets>${BULLETS.map((b, i) => `<hh:bullet id="${i + 1}" char="${b.char}"${b.on && ` checkedChar="${b.on}"`} useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="${b.checkable}"/></hh:bullet>`).join("")}</hh:bullets>` +
  `<hh:paraProperties>${SHAPES.map((s, i) => `<hh:paraPr id="${i}" checked="${s.on}"><hh:heading type="${s.b ? "BULLET" : "NONE"}" idRef="${s.b}" level="0"/></hh:paraPr>`).join("")}</hh:paraProperties></hh:refList></hh:head>`
const px = (p: P, inner = "", char = 0): string => `<hp:p paraPrIDRef="${shapeOf(p)}"><hp:run charPrIDRef="${char}">${p.t ? `<hp:t>${p.t}</hp:t>` : ""}${inner}</hp:run></hp:p>`
const tableX = (rows: P[][][]): string => px({}, `<hp:tbl rowCnt="${rows.length}" colCnt="${rows[0].length}">${rows.map((r, y) => `<hp:tr>${r.map((c, x) =>
  `<hp:tc borderFillIDRef="0"><hp:subList>${c.map(p => px(p)).join("")}</hp:subList><hp:cellAddr colAddr="${x}" rowAddr="${y}"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`).join("")}</hp:tr>`).join("")}</hp:tbl>`)
async function zipX(section: string): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/header.xml", HEAD)
  zip.file("Contents/section0.xml", `<?xml version="1.0"?><hs:sec ${NS}>${section}</hs:sec>`)
  return zip.generateAsync({ type: "uint8array" })
}
const hwpx = (body: Body): Promise<Uint8Array> => zipX(body.map(b => (Array.isArray(b) ? tableX(b) : px(b))).join(""))

// HWP 5.x: 머리 정보 속성의 비트 5 가 체크형, 켜진 글자는 기록 끝 두 바이트, 문단 모양 속성2(@42)의 비트 7 이 켜짐
const DOC_INFO = Buffer.concat([
  ...BULLETS.map(b => {
    const d = Buffer.alloc(25)
    d.writeUInt32LE(b.checkable << 5, 0)
    d.writeUInt16LE(b.char.charCodeAt(0), 12)
    d.writeUInt16LE(b.on ? b.on.charCodeAt(0) : 0, 23)
    return rec(0x18, 0, d)
  }),
  ...SHAPES.map(s => {
    const d = Buffer.alloc(54)
    d.writeUInt32LE(s.b ? 3 << 23 : 0, 0)
    d.writeUInt16LE(s.b, 30)
    d.writeUInt32LE(s.on << 7, 42)
    return rec(0x19, 0, d)
  }),
])
/** 글이 없으면 한/글처럼 PARA_TEXT 를 적지 않는다. table 이면 표가 놓인 문단 */
function p5(p: P, level: number, table?: Buffer): Buffer {
  const ctrl = Buffer.alloc(table ? 16 : 0)
  if (table) { ctrl.writeUInt16LE(0x0b, 0); ctrl.write(" lbt", 2, "ascii"); ctrl.writeUInt16LE(0x0b, 14) }
  const text = Buffer.concat([ctrl, utf16(p.t ?? ""), Buffer.from([0x0d, 0])])
  const head = Buffer.alloc(24)
  head.writeUInt32LE(text.length / 2, 0)
  head.writeUInt32LE(table ? 1 << 11 : 0, 4)
  head.writeUInt16LE(shapeOf(p), 8)
  head.writeUInt16LE(1, 12); head.writeUInt16LE(1, 16)
  return Buffer.concat([rec(0x42, level, head), ...(text.length > 2 ? [rec(0x43, level + 1, text)] : []), rec(0x44, level + 1, Buffer.alloc(8)), rec(0x45, level + 1, Buffer.alloc(36)), table ?? Buffer.alloc(0)])
}
function table5(rows: P[][][]): Buffer {
  const data = Buffer.alloc(18 + rows.length * 2 + 4)
  data.writeUInt16LE(rows.length, 4); data.writeUInt16LE(rows[0].length, 6)
  rows.forEach((r, i) => data.writeUInt16LE(r.length, 18 + i * 2))
  const cell = (c: P[], row: number, col: number): Buffer => {
    const lh = Buffer.alloc(34)
    ;[[c.length, 0], [col, 8], [row, 10], [1, 12], [1, 14]].forEach(([v, at]) => lh.writeUInt16LE(v, at))
    return Buffer.concat([rec(0x48, 2, lh), ...c.map(p => p5(p, 2))])
  }
  return p5({}, 0, Buffer.concat([rec(0x47, 1, Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])), rec(0x4d, 2, data), ...rows.flatMap((r, y) => r.map((c, x) => cell(c, y, x)))]))
}
const hwp = async (body: Body): Promise<Uint8Array> => buildHwp(body.map(b => (Array.isArray(b) ? table5(b) : p5(b, 0))), 0, DOC_INFO)

async function md(file: Uint8Array, options?: ParseOptions): Promise<string> {
  const r = await parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, options)
  assert.ok(r.success, r.success ? "" : r.error)
  return r.markdown.trim()
}
const FORMATS = [["HWPX", hwpx, patchHwpx], ["HWP", hwp, patchHwp]] as const
const CHECKS: P[][][] = [["투자심사", "용역", "정보화"].map(t => [para(t)]), [[box(false)], [box(true)], [box(false)]], [[box(true)], [box(false)], [box(false)]]]
const CHECKS_MD = "| 투자심사 | 용역 | 정보화 |\n| --- | --- | --- |\n| ☐ | ☑ | ☐ |\n| ☑ | ☐ | ☐ |"

for (const [name, make, patch] of FORMATS) describe(`${name} 체크형 글머리표`, () => {
  it("상자만 있는 칸은 켜짐과 꺼짐을 글로 낸다. 빈칸으로 나왔다", async () => {
    assert.equal(await md(await make([CHECKS])), CHECKS_MD)
  })

  it("글이 있는 문단은 켜져 있으면 켜진 글자를 앞에 둔다. 모두 꺼진 글자였다", async () => {
    assert.equal(await md(await make([box(true, "공고문 게시"), box(false, "계약서 확인"), para("본문")])), "☑ 공고문 게시\n\n☐ 계약서 확인\n\n본문")
    assert.equal(await md(await make([[[[para("점검")], [box(true, "예"), box(false, "아니오")]], [[para("비고")], [para("없음")]]]])), "| 점검 | ☑ 예<br>☐ 아니오 |\n| --- | --- |\n| 비고 | 없음 |")
  })

  it("켜진 글자가 없는 체크형은 켜지면 글만 낸다(한/글도 머리를 찍지 않는다)", async () => {
    assert.equal(await md(await make([box(true, "가", 3), box(false, "나", 3), box(true, "", 3), para("끝")])), "가\n\n☐ 나\n\n끝")
  })

  it("보통 글머리표는 그대로다: 켜짐을 보지 않고, 글이 없는 문단은 내지 않는다", async () => {
    assert.equal(await md(await make([box(true, "가", 2), box(true, "", 2), box(false, "", 4), box(true, "나", 4)])), "☐ 가\n\n■ 나")
  })

  it("빈 문단을 남기는 옵션에서도 상자는 한 번만 나온다", async () => {
    assert.equal(await md(await make([[[[para("구분")], [para("해당")]], [[para("용역")], [box(true)]]]]), { keepEmptyParagraphs: true }), "| 구분 | 해당 |\n| --- | --- |\n| 용역 | ☑ |")
  })

  it("상자 칸이 많은 표도 다른 칸을 고칠 수 있고 상자는 남는다", async () => {
    const doc = await make([CHECKS])
    const r = await patch(doc, CHECKS_MD.replace("용역", "학술용역"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.verification?.diffs, [])
    assert.equal(await md(r.data!), CHECKS_MD.replace("용역", "학술용역"))
  })

  it("상자 칸에 쓴 글은 상자 뒤에 들어간다", async () => {
    const doc = await make([CHECKS])
    const r = await patch(doc, CHECKS_MD.replace("| ☐ | ☑ | ☐ |", "| ☐ | ☑ 대상 | ☐ |"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.equal(await md(r.data!), CHECKS_MD.replace("| ☐ | ☑ | ☐ |", "| ☐ | ☑ 대상 | ☐ |"))
  })

  it("상자를 켜고 끄는 편집은 글로 덧쓰지 않고 건너뛴 까닭을 알린다", async () => {
    const doc = await make([CHECKS])
    const r = await patch(doc, CHECKS_MD.replace("| ☐ | ☑ | ☐ |", "| ☑ | ☑ | ☐ |"))
    assert.equal(r.applied, 0)
    assert.match(r.skipped.map(s => s.reason).join(), /켜거나 끄거나 지우지 않음/)
    assert.equal(await md(r.data ?? doc), CHECKS_MD)
    // 글이 있는 문단은 글만 고친다
    const list = await make([box(false, "공고문 게시"), para("본문")])
    const s = await patch(list, "☑ 공고문 확인\n\n본문")
    assert.match(s.skipped.map(x => x.reason).join(), /켜거나 끄지 않음/)
    assert.equal(await md(s.data!), "☐ 공고문 확인\n\n본문")
  })

  it("본문의 상자만 있는 문단을 고쳐도 글로 쓴 상자(☐)가 든 다른 문단은 그대로다", async () => {
    const doc = await make([para("가. 확인 사항"), box(false), para("☐"), para("☐ 끝")])
    assert.equal(await md(doc), "가. 확인 사항\n\n☐\n\n☐\n\n☐ 끝")
    const r = await patch(doc, "가. 확인 사항\n\n☑\n\n☐\n\n☐ 끝")
    assert.equal(r.applied, 0, JSON.stringify(r.skipped))
    assert.equal(r.skipped.length, 1)
    assert.equal(await md(r.data ?? doc), "가. 확인 사항\n\n☐\n\n☐\n\n☐ 끝")
    // 글로 쓴 상자는 전처럼 고친다
    const s = await patch(doc, "가. 확인 사항\n\n☐\n\n☑\n\n☐ 끝")
    assert.equal(s.applied, 1, JSON.stringify(s.skipped))
    assert.equal(await md(s.data!), "가. 확인 사항\n\n☐\n\n☑\n\n☐ 끝")
    // 상자만 있는 문단을 지운 편집은 글로 쓴 상자를 지우지 않는다
    const d = await patch(doc, "가. 확인 사항\n\n☐\n\n☐ 끝")
    assert.ok((await md(d.data ?? doc)).endsWith("☐\n\n☐ 끝"))
  })

  it("행을 더하면 본뜬 상자 칸에 상자가 한 번만 찍힌다", async () => {
    const doc = await make([[[[para("구분")], [para("해당")]], [[para("용역")], [box(false)]], [[para("공사")], [box(false)]]]])
    const r = await patch(doc, (await md(doc)) + "\n| 물품 | ☐ |\n| 기타 | ☐ 별도 협의 |")
    assert.equal(await md(r.data!), "| 구분 | 해당 |\n| --- | --- |\n| 용역 | ☐ |\n| 공사 | ☐ |\n| 물품 | ☐ |\n| 기타 | ☐ 별도 협의 |", JSON.stringify(r.skipped))
    assert.deepEqual(r.verification?.diffs, [])
  })
})

describe("HWPX 세션의 상자 칸", () => {
  it("빈칸처럼 채울 수 있고, 상자만 바꾼 편집은 알린다", async () => {
    const session = await openHwpxDocument(await hwpx([CHECKS]))
    const id = session.blocks.findIndex(b => b.type === "table")
    const edit = (text: string) => session.patchBlocks([{ blockIndex: id, cells: [{ row: 1, col: 1, text }] }])
    const off = await edit("☐")
    assert.equal(off.applied, 0)
    assert.match(off.skipped.map(s => s.reason).join(), /켜거나 끄거나 지우지 않음/)
    const on = await edit("☑ 대상")
    assert.equal(on.applied, 1, JSON.stringify(on.skipped))
    assert.equal(await md(on.data!), CHECKS_MD.replace("| ☐ | ☑ | ☐ |", "| ☐ | ☑ 대상 | ☐ |"))
  })
})

describe("HWPX 체크형 글머리표: 상자를 내지 않는 문단", () => {
  it("개체가 놓인 문단과 변경 추적으로 글을 지운 문단", async () => {
    const pic = '<hp:pic><hp:sz width="1000" height="1000"/></hp:pic>'
    const gone = '<hp:ctrl><hp:deleteBegin Id="1" TcId="1"/></hp:ctrl><hp:t>지운 글</hp:t><hp:ctrl><hp:deleteEnd Id="1" TcId="1" paraend="0"/></hp:ctrl>'
    assert.equal(await md(await zipX(px(para("앞")) + px(box(true), pic) + px(box(true), gone) + px(para("뒤")))), "앞\n\n뒤")
  })

  it("큰 글자 문단의 상자를 제목으로 올리지 않는다", async () => {
    assert.equal(await md(await zipX(px(para("보통 크기의 본문 글입니다")) + px(box(true), "<hp:t/>", 1))), "보통 크기의 본문 글입니다\n\n☑")
  })

  it("글상자 안 상자도 낸다", async () => {
    const rect = `<hp:rect><hp:drawText><hp:subList>${px(para("확인"))}${px(box(true))}</hp:subList></hp:drawText></hp:rect>`
    assert.match(await md(await zipX(px(para("앞")) + px({}, rect))), /확인\s+☑/)
  })
})
