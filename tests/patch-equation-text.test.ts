/**
 * 글을 그리는 개체(수식·겹친 글자·덧말·선택 상자)가 든 문단과 칸의 글 patch. 마크다운에는 수식이 `$…$` 로 나오지만 원문에서는 글이 아니라 개체다
 * (HWPX hp:equation, HWP 5.x 는 컨트롤 문자 + EQEDIT). 개체 앞뒤 글을 고친 편집은 그 글만 바꾸고 개체를 그대로 두며, 개체의 글을 고치거나 지운 편집은 이유를 알리고 건너뛴다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, openHwpxDocument, parse, patchHwp, patchHwpx } from "../src/index.js"
import { readRecords, type HwpRecord } from "../src/hwp5/record.js"
import { DRAWN_ALIGN_SKIP, MATH_EDIT_SKIP } from "../src/roundtrip/markdown-units.js"
import { charShape, ctrlHeader, ctrlIdBytes, listHeader, paraHeader, paraText, rec, tableRec, type TextPart } from "./fixtures/hwp5-records.js"
import { CFB, packHwp5 } from "./review48-hwp5.js"

const markdown = async (doc: Uint8Array): Promise<string> => {
  const r = await parse(Buffer.from(doc), { layoutTables: "keep" })
  assert.ok(r.success)
  return r.markdown
}
type Patch = (doc: Uint8Array, md: string) => ReturnType<typeof patchHwpx>

/** 편집이 모두 적용되고, 다시 읽은 글이 편집본과 같은가 */
async function applies(patch: Patch, doc: Uint8Array, edits: Array<[string, string]>, applied = 1): Promise<Uint8Array> {
  const edited = edits.reduce((m, [from, to]) => { assert.ok(m.includes(from), `${from} 없음: ${m}`); return m.replace(from, () => to) }, await markdown(doc))
  const r = await patch(doc, edited)
  assert.deepEqual(r.skipped, [])
  assert.equal(r.applied, applied)
  assert.equal(await markdown(r.data!), edited)
  return r.data!
}
/** 편집을 이유와 함께 건너뛰고, 다시 읽은 글이 원본과 같은가 */
async function refuses(patch: Patch, doc: Uint8Array, from: string, to: string, reason: RegExp | string): Promise<void> {
  const base = await markdown(doc)
  assert.ok(base.includes(from), `${from} 없음: ${base}`)
  const r = await patch(doc, base.replace(from, () => to))
  assert.equal(r.applied, 0)
  assert.equal(r.skipped.length, 1, JSON.stringify(r.skipped))
  if (typeof reason === "string") assert.equal(r.skipped[0].reason, reason)
  else assert.match(r.skipped[0].reason, reason)
  assert.equal(await markdown(r.data!), base)
}

describe("patch hwpx: 수식 앞뒤 글", () => {
  const eq = (script: string): string => `<hp:equation id="1" zOrder="0" numberingType="EQUATION" textWrap="TOP_AND_BOTTOM" version="Equation Version 60" baseLine="85" textColor="#000000" baseUnit="1000" lineMode="CHAR" font="HYhwpEQ"><hp:sz width="1000" widthRelTo="ABSOLUTE" height="1000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:script>${script}</hp:script></hp:equation>`
  const load = async (md: string, edit: (xml: string) => string = x => x): Promise<Uint8Array> => {
    const zip = await JSZip.loadAsync(await markdownToHwpx(md))
    let xml = await zip.file("Contents/section0.xml")!.async("string")
    for (const [mark, script] of [["@1@", "a+b"], ["@2@", "x^2"], ["@3@", "y"]]) xml = xml.replaceAll(mark, `</hp:t>${eq(script)}<hp:t>`)
    zip.file("Contents/section0.xml", edit(xml))
    return zip.generateAsync({ type: "uint8array" })
  }
  const MD = "본문 @1@ 끝 글\n\n| 항목 | 값 |\n|---|---|\n| 두께 | 최대 @2@ 이하 |\n| 폭 | @3@ |\n\n끝"
  const equations = async (doc: Uint8Array): Promise<string[]> =>
    (await (await JSZip.loadAsync(doc)).file("Contents/section0.xml")!.async("string")).match(/<hp:equation\b[\s\S]*?<\/hp:equation>/g) ?? []

  it("문단과 칸에서 수식 앞뒤 글만 고치고 수식 요소는 그대로 둔다", async () => {
    const doc = await load(MD), before = await equations(doc)
    assert.equal(before.length, 3)
    for (const edit of [["본문 ", "이 본문 "], ["끝 글", "끝난 글"], ["최대", "최소"], ["이하", "미만"]] as Array<[string, string]>) {
      assert.deepEqual(await equations(await applies(patchHwpx, doc, [edit])), before)
    }
    assert.deepEqual(await equations(await applies(patchHwpx, doc, [["본문 ", "이 본문 "], ["끝 글", "끝난 글"]])), before)
  })

  it("수식만 든 칸에 앞글·뒷글을 넣는다", async () => {
    const doc = await load(MD), before = await equations(doc)
    for (const to of ["약 $y$", "$y$ 이상"]) assert.deepEqual(await equations(await applies(patchHwpx, doc, [["$y$", to]])), before)
  })

  it("수식을 고치거나 지운 편집은 이유를 알리고 건너뛴다", async () => {
    const doc = await load(MD)
    await refuses(patchHwpx, doc, "$y$", "$z$", MATH_EDIT_SKIP)
    await refuses(patchHwpx, doc, "$a+b$ ", "", MATH_EDIT_SKIP)
    await refuses(patchHwpx, doc, "최대 ", "최대 $q$ ", MATH_EDIT_SKIP)
  })

  it("강제 줄바꿈과 수식이 함께 든 문단", async () => {
    const doc = await load("앞줄 글@1@ 뒷줄 글", x => x.replace("앞줄 글</hp:t>", "앞줄 글<hp:lineBreak/></hp:t>"))
    await applies(patchHwpx, doc, [["뒷줄", "둘째 줄"]])
  })

  it("각주 글 사이의 수식: 한 문단, 여러 문단을 고친다", async () => {
    const doc = await load("본문이다.[^1]\n\n[^1]: 풀이 @1@ 이므로 답.", x => x.replace("</hp:p></hp:subList></hp:footNote>",
      () => `</hp:p><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>따라서 </hp:t>${eq("y")}<hp:t> 이다.</hp:t></hp:run></hp:p></hp:subList></hp:footNote>`))
    await applies(patchHwpx, doc, [["이므로", "이라서"]])
    await applies(patchHwpx, doc, [["이므로", "이라서"], ["이다.", "가 된다."]])
    await refuses(patchHwpx, doc, "$y$", "$z$", MATH_EDIT_SKIP)
  })

  it("openHwpxDocument: 수식이 든 블록도 앞뒤 글만 고친다", async () => {
    const s = await openHwpxDocument(await load(MD))
    const i = s.blocks.findIndex(b => b.text?.includes("본문"))
    const r = await s.patchBlocks([{ blockIndex: i, newText: s.blocks[i].text!.replace("끝 글", "끝난 글") }])
    assert.deepEqual(r.skipped, [])
    assert.match(await markdown(r.data!), /본문 {1,2}\$a\+b\$ {1,2}끝난 글/)
    const bad = await s.patchBlocks([{ blockIndex: i, newText: "본문 $c$ 끝 글" }])
    assert.equal(bad.applied, 0)
  })
})

describe("patch hwpx: 겹친 글자·덧말·선택 상자 앞뒤 글", () => {
  const compose = (text: string, type = "CHAR"): string => `<hp:compose circleType="${type}" charSz="-3" composeType="SPREAD" charPrCnt="1" composeText="${text}"><hp:charPr prIDRef="0"/></hp:compose>`
  const OBJECTS: Record<string, string> = {
    "@원@": compose("&#xF0289;&#xF0298;"), "@도형@": compose("12", "SHAPE_CIRCLE"), "@짧은@": compose("가").replace(/><hp:charPr.*$/, "/>"),
    "@덧말@": `<hp:dutmal posType="TOP" szRatio="0" option="0" styleIDRef="0" align="CENTER"><hp:mainText>팀단위 훈련</hp:mainText><hp:subText>전술 &amp; 현지</hp:subText></hp:dutmal>`,
    "@상자@": `<hp:checkBtn caption="안전대책" value="UNCHECKED" name="CheckBox1"><hp:sz width="6519" height="1700"/></hp:checkBtn>`,
  }
  const load = async (md: string): Promise<Uint8Array> => {
    const zip = await JSZip.loadAsync(await markdownToHwpx(md))
    let xml = await zip.file("Contents/section0.xml")!.async("string")
    for (const [mark, el] of Object.entries(OBJECTS)) xml = xml.replaceAll(mark, `</hp:t>${el}<hp:t>`)
    zip.file("Contents/section0.xml", xml)
    return zip.generateAsync({ type: "uint8array" })
  }
  const MD = "잔존기간 @원@견고 @도형@비견고\n\n앞줄 @짧은@ 뒷줄\n\n| 항목 | 값 |\n|---|---|\n| @원@ 매수 | 최대 @도형@ 이하 |\n| @덧말@ 50% | @상자@ 비고 |\n\n끝"
  const objects = async (doc: Uint8Array): Promise<string[]> =>
    (await (await JSZip.loadAsync(doc)).file("Contents/section0.xml")!.async("string")).match(/<hp:(compose|dutmal|checkBtn)\b(?:[^>]*\/>|[\s\S]*?<\/hp:\1>)/g) ?? []

  it("문단과 칸에서 앞뒤 글만 고치고 개체는 그대로 둔다", async () => {
    const doc = await load(MD), before = await objects(doc), md = await markdown(doc)
    assert.equal(before.length, 7)
    assert.ok(md.includes("잔존기간 ⑯견고 ⑫비견고") && md.includes("팀단위 훈련 전술 & 현지 50%") && md.includes("☐ 안전대책"), md)
    for (const edit of [["견고 ", "튼튼 "], ["비견고", "안 튼튼"], ["앞줄 가", "윗줄 가"], ["매수", "매도"], ["이하", "미만"], ["50%", "60%"], ["비고", "참고"]] as Array<[string, string]>) {
      assert.deepEqual(await objects(await applies(patchHwpx, doc, [edit])), before, edit[0])
    }
    await applies(patchHwpx, doc, [["잔존기간", "남은 기간"], ["비견고", "안 튼튼"], ["매수", "매도"], ["비고", "참고"]], 3)
  })

  it("개체가 그리는 글을 고치거나 지운 편집은 이유를 알리고 건너뛴다", async () => {
    const doc = await load(MD)
    for (const [from, to] of [["⑯견고", "⑰견고"], ["⑫비견고", "비견고"], ["| ⑯ ", "| "], ["팀단위", "개인"], ["☐ 안전대책", "☑ 안전대책"]]) await refuses(patchHwpx, doc, from, to, DRAWN_ALIGN_SKIP)
  })

  it("openHwpxDocument: 겹친 글자가 든 블록과 칸", async () => {
    const s = await openHwpxDocument(await load(MD)), i = s.blocks.findIndex(b => b.text?.includes("잔존기간"))
    const r = await s.patchBlocks([{ blockIndex: i, newText: s.blocks[i].text!.replace("잔존기간", "남은 기간") }])
    assert.deepEqual(r.skipped, [])
    assert.ok((await markdown(r.data!)).includes("남은 기간 ⑯견고"))
  })

  it("openHwpxDocument: 한컴 사용자 영역 기호가 글자로 든 문단은 그 글자를 그대로 두고 고친다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("@기호@ 추진 배경\n\n끝"))
    zip.file("Contents/section0.xml", (await zip.file("Contents/section0.xml")!.async("string")).replace("@기호@", "\u{F08C}"))
    const s = await openHwpxDocument(await zip.generateAsync({ type: "uint8array" }))
    const r = await s.patchBlocks([{ blockIndex: 0, newText: s.blocks[0].text!.replace("배경", "근거") }])
    assert.deepEqual(r.skipped, [])
    assert.ok((await (await JSZip.loadAsync(r.data!)).file("Contents/section0.xml")!.async("string")).includes("\u{F08C} 추진 근거"))
  })
})

describe("patch hwp: 수식·겹친 글자 앞뒤 글, 범위 태그", () => {
  const EQED: TextPart = { ctrl: "eqed" }
  const equation = (level: number, script: string): HwpRecord[] => {
    const d = Buffer.alloc(6 + script.length * 2)
    d.writeUInt16LE(script.length, 4)
    d.write(script, 6, "utf16le")
    return [ctrlHeader(level, "eqed", { tac: true }), rec(0x58, level + 1, d)]
  }
  const para = (level: number, parts: TextPart[], kids: HwpRecord[] = [], ranges: Array<[number, number, number]> = []): HwpRecord[] => {
    const head = paraHeader(level, 0, 0), text = paraText(level + 1, parts), tags = Buffer.alloc(ranges.length * 12)
    ranges.forEach((r, i) => r.forEach((v, k) => tags.writeUInt32LE(v >>> 0, i * 12 + k * 4)))
    head.data.writeUInt32LE(text.data.length / 2, 0)
    head.data.writeUInt16LE(1, 12)
    head.data.writeUInt16LE(ranges.length, 14)
    return [head, text, charShape(level + 1, [[0, 0]]), ...(ranges.length ? [rec(0x46, level + 1, tags)] : []), ...kids]
  }
  const pack = (...paras: HwpRecord[][]): Uint8Array => new Uint8Array(packHwp5([[...para(0, ["첫 문단"]), ...paras.flat(), ...para(0, ["끝 문단"])]]))
  const records = (doc: Uint8Array): HwpRecord[] =>
    readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(doc)), "/BodyText/Section0").content))

  it("문단에서 수식 앞뒤 글만 고치고 컨트롤은 그대로 둔다", async () => {
    const doc = pack(para(0, ["함수 ", EQED, "의 값은 ", EQED, "이다"], [...equation(1, "f(x)"), ...equation(1, "2")]))
    assert.match(await markdown(doc), /함수 \$f\(x\)\$의 값은 \$2\$이다/)
    for (const edits of [[["함수", "이 함수"]], [["의 값은", "의 최댓값은"]], [["이다", "이었다"]], [["이다", "였음"]], [["함수", "이 함수"], ["이다", "이었다"]]] as Array<Array<[string, string]>>) {
      const out = await applies(patchHwp, doc, edits), kinds = (d: Uint8Array) => records(d).filter(r => r.tagId === 0x47 || r.tagId === 0x58).map(r => r.data.toString("hex"))
      assert.deepEqual(kinds(out), kinds(doc))
      const at = records(out).findIndex(r => r.tagId === 0x43 && r.data.length > 40)
      assert.equal(records(out)[at - 1].data.readUInt32LE(0) & 0x7fffffff, records(out)[at].data.length / 2, "글자 수")
    }
  })

  it("줄바꿈 바로 뒤 수식과 맞닿은 수식 둘", async () => {
    await applies(patchHwp, pack(para(0, ["극대이고,\n", EQED, "에서 극소"], equation(1, "x=b"))), [["극대", "최대"], ["극소", "최소"]])
    await applies(patchHwp, pack(para(0, ["따라서 ", EQED, EQED, "이므로"], [...equation(1, "3^a"), ...equation(1, "=9")])), [["이므로", "이라서"]])
  })

  it("수식을 고치거나 지운 편집, 수식을 새로 쓴 편집은 건너뛴다", async () => {
    const doc = pack(para(0, ["함수 ", EQED, "이다"], equation(1, "f(x)")))
    await refuses(patchHwp, doc, "$f(x)$", "$g(x)$", MATH_EDIT_SKIP)
    await refuses(patchHwp, doc, "$f(x)$", "", MATH_EDIT_SKIP)
    await refuses(patchHwp, doc, "끝 문단", "끝 $f(x)$ 문단", MATH_EDIT_SKIP)
  })

  it("표 칸: 수식이 든 줄만 고치고, 수식을 고친 칸은 그 칸만 건너뛴다", async () => {
    const cell = (row: number, col: number, ...body: HwpRecord[][]): HwpRecord[] => {
      const head = listHeader(2, { row, col, w: 10000, h: 1000 })
      head.data.writeUInt16LE(body.length, 0)
      return [head, ...body.flat()]
    }
    const doc = pack(para(0, [{ ctrl: "tbl " }], [ctrlHeader(1, "tbl ", { tac: true, w: 20000, h: 2000 }), tableRec(2, 2, 2),
      ...cell(0, 0, para(2, ["항목"])), ...cell(0, 1, para(2, ["조건"])),
      ...cell(1, 0, para(2, ["두께 ", EQED], equation(3, "t"))), ...cell(1, 1, para(2, ["최대 ", EQED, " 이하"], equation(3, "x^2")), para(2, ["둘째 줄"]))]))
    await applies(patchHwp, doc, [["이하", "미만"]])
    await applies(patchHwp, doc, [["둘째 줄", "다음 줄"], ["두께", "너비"]], 2)
    const base = await markdown(doc), r = await patchHwp(doc, base.replace("$t$", "$s$").replace("이하", "미만"))
    assert.equal(r.applied, 1)
    assert.deepEqual(r.skipped.map(s => s.reason), [MATH_EDIT_SKIP])
    assert.ok(r.skipped[0].after!.includes("$s$"), "건너뜀 보고에는 수식 글이 그대로")
    assert.equal(await markdown(r.data!), base.replace("이하", "미만"))
  })

  it("겹친 글자가 든 문단의 글을 고친다", async () => {
    const tcps = rec(0x47, 1, Buffer.concat([ctrlIdBytes("tcps"), Buffer.from([2, 0]), Buffer.from("12", "utf16le"), Buffer.from([1, 0xfc, 1, 0])]))
    const doc = pack(para(0, ["잔존기간 ", { ctrl: "tcps", ch: 0x17 }, "견고"], [tcps]))
    await applies(patchHwp, doc, [["잔존기간", "남은 기간"], ["견고", "튼튼"]])
    await refuses(patchHwp, doc, "⑫", "⑬", /겹친 글자/)
  })

  it("형광펜 범위는 고친 글만큼 옮기고, 범위의 글을 다 지우면 뺀다", async () => {
    const HIGHLIGHT = (2 << 24) | 0xffff
    const doc = pack(para(0, ["앞글 중요 뒷글"], [], [[3, 5, HIGHLIGHT]]))
    const ranges = (d: Uint8Array): number[][] => records(d).filter(r => r.tagId === 0x46).map(r => [r.data.readUInt32LE(0), r.data.readUInt32LE(4), r.data.readUInt32LE(8)])
    assert.deepEqual(ranges(await applies(patchHwp, doc, [["앞글", "앞에 있는 글"]])), [[8, 10, HIGHLIGHT]])
    assert.deepEqual(ranges(await applies(patchHwp, doc, [["중요", "아주 중요"], ["뒷글", "뒤"]])), [[6, 8, HIGHLIGHT]])
    assert.deepEqual(ranges(await applies(patchHwp, doc, [["중요", "핵심어"]])), [[3, 6, HIGHLIGHT]])
    const gone = await applies(patchHwp, doc, [["앞글 중요 뒷글", "앞글 뒷글"]])
    assert.deepEqual(ranges(gone), [])
    assert.ok(records(gone).filter(r => r.tagId === 0x42).every(r => r.data.readUInt16LE(14) === 0), "범위 수도 0")
  })
})
