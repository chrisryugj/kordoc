/**
 * 서식의 빈 자리를 마크다운으로 채워 patch 하기: 통째로 빈 1열 표(입력 상자)는 keepTrailingEmptyCols 추출에 표로 나와 그 안에
 * 쓸 수 있다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { patchHwpx } from "../src/roundtrip/patcher.js"
import { patchHwp } from "../src/roundtrip/hwp5-patch.js"
import { buildHwp, paragraph, rec } from "./fixtures/hwp5-patch-fixture.js"

const NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const COLORS = ["#000000", "#999999", "#FFFFFF"]
const HEADER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"><hh:refList><hh:charProperties itemCnt="3">${COLORS.map((c, i) =>
  `<hh:charPr id="${i}" height="${1000 + i * 100}" textColor="${c}" shadeColor="none"><hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/></hh:charPr>`).join("")}</hh:charProperties></hh:refList></hh:head>`

const p = (run: string): string => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${run}</hp:p>`
const text = (t: string, pr = 0): string => p(`<hp:run charPrIDRef="${pr}"><hp:t>${t}</hp:t></hp:run>`)
const blank = (pr = 0): string => p(`<hp:run charPrIDRef="${pr}"/>`)
const tbl = (rows: string[][]): string => p(`<hp:run charPrIDRef="0"><hp:tbl rowCnt="${rows.length}" colCnt="${rows[0].length}">${rows.map((r, y) => `<hp:tr>${r.map((c, x) =>
  `<hp:tc borderFillIDRef="0"><hp:subList id="">${c}</hp:subList><hp:cellAddr colAddr="${x}" rowAddr="${y}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="2000" height="500"/></hp:tc>`).join("")}</hp:tr>`).join("")}</hp:tbl></hp:run>`)

async function hwpx(...body: string[]): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/header.xml", HEADER)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${NS}>${body.join("")}</hs:sec>`)
  return zip.generateAsync({ type: "uint8array" })
}
const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const FORM = { layoutTables: "keep", keepTrailingEmptyCols: true } as const
const md = async (u: Uint8Array, wide = true): Promise<string> => (await parseHwpxDocument(ab(u), wide ? FORM : { layoutTables: "keep" })).markdown
const part = async (u: Uint8Array, name: string): Promise<string> => (await JSZip.loadAsync(u)).file(`Contents/${name}.xml`)!.async("text")
const BOX = "<table>\n<tr><th></th></tr>\n</table>"

describe("빈 입력 상자(통째로 빈 1열 표)", () => {
  const form = () => hwpx(text("필요성"), tbl([[blank()]]), text("목표"))

  it("keepTrailingEmptyCols 추출에만 표로 나온다", async () => {
    const doc = await form()
    assert.equal(await md(doc), `필요성\n\n${BOX}\n\n목표`)
    assert.equal(await md(doc, false), "필요성\n\n목표")
  })

  it("상자 안에 쓴 여러 줄은 그 칸의 문단들이 된다", async () => {
    const doc = await form()
    const r = await patchHwpx(doc, (await md(doc)).replace("<th></th>", "<th>첫째 줄<br>둘째 줄</th>"))
    assert.deepEqual(r.skipped, [])
    assert.equal(r.applied, 1)
    assert.deepEqual(r.verification?.diffs, [], "다시 읽은 글과 편집본이 같다")
    const cell = /<hp:tc[\s\S]*<\/hp:tc>/.exec(await part(r.data!, "section0"))![0]
    assert.deepEqual([...cell.matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map(m => m[1]), ["첫째 줄", "둘째 줄"])
    assert.equal((cell.match(/<hp:p /g) ?? []).length, 2)
  })

  it("같은 모양 상자가 여럿이면 고친 상자에만 들어간다", async () => {
    const doc = await hwpx(text("가"), tbl([[blank()]]), text("나"), tbl([[blank()]]))
    const r = await patchHwpx(doc, (await md(doc)).replace(/<th><\/th>(?![\s\S]*<th>)/, "<th>나의 글</th>"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.equal(await md(r.data!), `가\n\n${BOX}\n\n나\n\n나의 글`)
  })

  it("기본 추출에도 같은 모양 표(중첩표 든 1×1)가 있으면 개수로 상자를 가린다", async () => {
    const nested = tbl([[text("바깥") + tbl([[text("안")]])]])
    const doc = await hwpx(nested, text("필요성"), tbl([[blank()]]))
    const r = await patchHwpx(doc, (await md(doc)).replace("<th></th>", "<th>상자 글</th>"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.match(await part(r.data!, "section0"), /<hp:tc(?:(?!<\/hp:tc>)[\s\S])*상자 글/)
  })

  it("고치지 않은 추출은 원본 그대로다", async () => {
    const doc = await form()
    const r = await patchHwpx(doc, await md(doc))
    assert.equal(r.applied, 0)
    assert.deepEqual(r.skipped, [])
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(doc))
  })

  it("편집본에 상자가 없어도 원본 상자를 지우지 않고 알린다", async () => {
    const doc = await hwpx(text("필요성"), tbl([[blank()]]), tbl([[text("성명"), blank()], [text("주소"), blank()]]))
    const r = await patchHwpx(doc, (await md(doc)).replace(`${BOX}\n\n`, "").replace("| 성명 |  |", "| 성명 | 김하늘 |"))
    assert.equal(r.applied, 1)
    assert.match(r.skipped.map(s => s.reason).join(), /빈 입력 상자/)
    assert.ok((await md(r.data!)).includes(BOX))
  })

  it("상자가 없는 기본 추출을 고치면 상자 이야기 없이 그 글만 바뀐다", async () => {
    const doc = await form()
    const r = await patchHwpx(doc, (await md(doc, false)).replace("목표", "목표 수준"))
    assert.equal(r.applied, 1)
    assert.deepEqual(r.skipped, [])
    assert.equal(await md(r.data!), `필요성\n\n${BOX}\n\n목표 수준`)
  })

  it("HWP 5.x 도 같다", async () => {
    const anchor = Buffer.alloc(24), ctrl = Buffer.alloc(18), size = Buffer.alloc(8), cell = Buffer.alloc(34)
    ctrl.writeUInt16LE(0x0b, 0); ctrl.write(" lbt", 2, "ascii"); ctrl.writeUInt16LE(0x0b, 14); ctrl.writeUInt16LE(0x0d, 16)
    anchor.writeUInt32LE(9, 0); anchor.writeUInt32LE(1 << 11, 4); anchor.writeUInt16LE(1, 12); anchor.writeUInt16LE(1, 16)
    size.writeUInt16LE(1, 4); size.writeUInt16LE(1, 6)
    cell.writeUInt16LE(1, 0); cell.writeUInt16LE(1, 12); cell.writeUInt16LE(1, 14)
    const box = Buffer.concat([rec(0x42, 0, anchor), rec(0x43, 1, ctrl), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, Buffer.alloc(36)),
      rec(0x47, 1, Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])), rec(0x4d, 2, size), rec(0x48, 2, cell), paragraph("", 2)])
    const hwp = buildHwp([paragraph("필요성"), box, paragraph("목표")])
    const read = (b: Uint8Array, o: object = FORM) => parseHwp5Document(Buffer.from(b), o).markdown
    assert.equal(read(hwp), `필요성\n\n${BOX}\n\n목표`)
    assert.equal(read(hwp, { layoutTables: "keep" }), "필요성\n\n목표")
    const r = await patchHwp(hwp, read(hwp).replace("<th></th>", "<th>상자 글</th>"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.verification?.diffs, [])
    assert.equal(read(r.data!), "필요성\n\n상자 글\n\n목표")
  })
})
