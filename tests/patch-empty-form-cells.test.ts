/**
 * 서식의 빈 자리를 마크다운으로 채워 patch 하기: 통째로 빈 1열 표(입력 상자)는 keepTrailingEmptyCols 추출에 표로 나와 그 안에
 * 쓸 수 있고, 빈 칸에 숨은 안내 색(회색·파랑)은 검은 이름표 옆이면 새 글에 남지 않는다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { patchHwpx } from "../src/roundtrip/patcher.js"
import { patchHwp } from "../src/roundtrip/hwp5-patch.js"
import { buildHwp, paragraph, rec } from "./fixtures/hwp5-patch-fixture.js"
import { budget } from "./time-budget.js"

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

/** 글을 담은 run 의 글자 색과 크기 */
async function look(u: Uint8Array, value: string): Promise<{ color?: string; height?: string }> {
  const id = new RegExp(`charPrIDRef="(\\d+)"><hp:t>${value}`).exec(await part(u, "section0"))?.[1]
  const pr = new RegExp(`<hh:charPr id="${id}"[^>]*>`).exec(await part(u, "header"))?.[0] ?? ""
  return { color: /textColor="([^"]*)"/.exec(pr)?.[1], height: /height="([^"]*)"/.exec(pr)?.[1] }
}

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

describe("빈 칸에 숨은 안내 글자 색", () => {
  const fill = async (cells: string[][], from: string, to: string) => {
    const doc = await hwpx(tbl(cells))
    const r = await patchHwpx(doc, (await md(doc)).replace(from, to))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    return r.data!
  }

  it("검은 이름표 오른쪽 회색 빈 칸에 쓴 글은 검정, 크기는 칸 그대로", async () => {
    for (const cell of [blank(1), text("", 1), text(" ", 1)]) {
      const out = await fill([[text("성명"), cell], [text("주소"), blank()]], "| 성명 |  |", "| 성명 | 김하늘 |")
      assert.deepEqual(await look(out, "김하늘"), { color: "#000000", height: "1100" })
    }
  })

  it("왼쪽이 비었으면 위 머리 칸을 본다", async () => {
    const out = await fill([[text("품명"), text("금액")], [blank(1), blank(1)]], "|  |  |", "|  | 5,000 |")
    assert.equal((await look(out, "5,000")).color, "#000000")
  })

  it("여러 줄이면 더한 문단도 같은 색이다", async () => {
    const out = await fill([[text("성명"), blank(1)], [text("주소"), blank()]], "| 성명 |  |", "| 성명 | 서울특별시 광진구<br>자양로 117 |")
    assert.equal((await look(out, "서울특별시 광진구")).color, "#000000")
    assert.equal((await look(out, "자양로 117")).color, "#000000")
  })

  it("글자를 띄운 값(다시 읽으면 빈칸이 빠지는 글)도 같은 색이다", async () => {
    const form = [[text("성명"), blank(1)], [text("주소"), blank()]]
    assert.equal((await look(await fill(form, "| 성명 |  |", "| 성명 | 홍 길 동 |"), "홍 길 동")).color, "#000000")
    const lines = await fill(form, "| 성명 |  |", "| 성명 | 한 줄<br>두 줄 |")
    assert.match(await part(lines, "section0"), /<hp:t>한 줄<\/hp:t>(?:(?!<\/hp:tc>)[\s\S])*<hp:t>두 줄<\/hp:t>/)
    for (const line of ["한 줄", "두 줄"]) assert.equal((await look(lines, line)).color, "#000000")
    const white = [[text("성명", 2), blank(2)], [text("주소"), blank()]]
    assert.equal((await look(await fill(white, "| 성명 |  |", "| 성명 | 홍 길 동 |"), "홍 길 동")).color, "#FFFFFF")
  })

  it("굵은 낱말이 섞인 값도 낱말마다 검정이다", async () => {
    for (const cell of [blank(1), text("", 1), text(" ", 1)]) {
      const out = await fill([[text("성명"), cell], [text("주소"), blank()]], "| 성명 |  |", "| 성명 | **김하늘** 주무관 |")
      assert.deepEqual([(await look(out, "김하늘")).color, (await look(out, " 주무관")).color], ["#000000", "#000000"])
      assert.match(await md(out), /\| 성명 \| \*\*김하늘\*\* 주무관 +\|/)
    }
  })

  it("이름표도 검정이 아니면 칸 색을 둔다 (어두운 바탕의 흰 글)", async () => {
    const out = await fill([[text("성명", 2), blank(2)], [text("주소"), blank()]], "| 성명 |  |", "| 성명 | 김하늘 |")
    assert.equal((await look(out, "김하늘")).color, "#FFFFFF")
    const gray = await fill([[text("성명", 2), blank(1)], [text("주소"), blank()]], "| 성명 |  |", "| 성명 | 김하늘 |")
    assert.equal((await look(gray, "김하늘")).color, "#999999")
  })

  it("병합된 이름표도 그 칸이 덮는 행의 이름표다", async () => {
    // 이름표가 두 행 두 열을 덮는다. 셋째 행 빈 칸의 이름표는 위 행에서 시작한 그 검은 칸이고, 둘째 열 위쪽의 흰 머리 글이 아니다
    const cell = (c: string, x: number, y: number, cs = 1, rs = 1): string =>
      `<hp:tc borderFillIDRef="0"><hp:subList id="">${c}</hp:subList><hp:cellAddr colAddr="${x}" rowAddr="${y}"/><hp:cellSpan colSpan="${cs}" rowSpan="${rs}"/><hp:cellSz width="2000" height="500"/></hp:tc>`
    const rows = [[cell(text("구분", 2), 0, 0), cell(text("항목", 2), 1, 0), cell(text("내용", 2), 2, 0)], [cell(text("성명"), 0, 1, 2, 2), cell(text("한글", 2), 2, 1)], [cell(blank(1), 2, 2)]]
    const doc = await hwpx(p(`<hp:run charPrIDRef="0"><hp:tbl rowCnt="3" colCnt="3">${rows.map(r => `<hp:tr>${r.join("")}</hp:tr>`).join("")}</hp:tbl></hp:run>`))
    const r = await patchHwpx(doc, (await md(doc)).replace("<td></td>", "<td>김하늘</td>"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.equal((await look(r.data!, "김하늘")).color, "#000000")
  })

  it("값 글에 적힌 charPrIDRef 는 바꾸지 않는다", async () => {
    const form = [[text("속성"), blank(1)], [text("주소"), blank()]]
    for (const value of [`charPrIDRef="1" 자리`, `띄 운 글 charPrIDRef="1"`]) {
      const out = await fill(form, "| 속성 |  |", `| 속성 | ${value} |`)
      assert.ok((await part(out, "section0")).includes(`<hp:t>${value}</hp:t>`), value)
      assert.equal((await look(out, value)).color, "#000000")
    }
  })

  it("회색 빈 칸 수천 개를 채워도 칸 수만큼만 걸린다", async () => {
    const n = 4000
    const doc = await hwpx(tbl([["가", "나", "다", "라"].map(t => text(t)), ...Array.from({ length: n }, () => [0, 1, 2, 3].map(() => blank(1)))]))
    let k = 0
    const edited = (await md(doc)).split("\n").map((l, i) => i >= 2 && l.startsWith("|") ? `| ${++k} | 나${k} | 다${k} | 라${k} |` : l).join("\n")
    const t = performance.now(), r = await patchHwpx(doc, edited), ms = performance.now() - t
    assert.equal(r.applied, n * 4, JSON.stringify(r.skipped.slice(0, 3)))
    assert.equal((await look(r.data!, "라4000")).color, "#000000")
    assert.ok(ms < budget(5000), `${Math.round(ms)}ms`)
  })

  it("글이 있던 칸을 고치면 그 글의 색을 둔다", async () => {
    const out = await fill([[text("성명"), text("예시", 1)], [text("주소"), blank()]], "예시", "김하늘")
    assert.equal((await look(out, "김하늘")).color, "#999999")
  })
})
