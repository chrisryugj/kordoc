/**
 * 인용문 패치: 마크다운 줄머리 "> " 는 표지인데 글로 읽어, 요약 상자나 인용 문단을 고치면 문서에 ">" 가 찍혔다(보고서·계획서·개조식·업무보고·
 * 서울방침 요약 상자 포함). 상자의 줄을 더하고 뺀 편집은 앞줄 끝에 이어 붙었고, 새 인용 줄에도 ">" 가 들어갔다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { patchHwpx } from "../src/roundtrip/patcher.js"
import { HwpxSession } from "../src/roundtrip/session.js"
import { docOf, edit } from "./fixtures/patch-doc.js"

const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const make = async (md: string, preset?: string): Promise<Uint8Array> =>
  new Uint8Array(await markdownToHwpx(md, preset ? { gongmun: { preset, toc: false } as never } : {}))
const read = async (b: Uint8Array) => (await parseHwpxDocument(ab(b), { layoutTables: "keep" })).markdown
const sectionXml = async (b: Uint8Array) => (await JSZip.loadAsync(b)).file("Contents/section0.xml")!.async("string")

/** 편집한 마크다운과 다시 읽은 마크다운이 꼭 같고 알림이 없어야 한다 */
async function exact(b: Uint8Array, edit: (md: string) => string): Promise<Uint8Array> {
  const before = await read(b), ed = edit(before)
  assert.notEqual(ed, before, "편집이 원본과 같음")
  const r = await patchHwpx(b, ed)
  assert.equal(r.success, true, r.error)
  assert.deepEqual(r.skipped, [])
  assert.deepEqual(r.verification!.diffs, [])
  assert.equal(await read(r.data!), ed)
  return r.data!
}

const REPORT = "# 산책로 정비 계획\n\n> 산책로를 정비하고자 함\n\n## 추진 배경\n\n□ 민원 32건\n"
const TWO = "# 주요 업무 보고\n\n> 첫째 성과 10건\n> 둘째 성과 20건\n\n## 추진 배경\n\n□ 본문\n"
const PLAIN = "# 점검 안내\n\n본문 첫 줄입니다.\n\n> 첫째 인용 글입니다\n\n> 둘째 인용 글입니다\n\n본문 끝 줄입니다.\n"

describe("요약 상자 패치", () => {
  for (const preset of ["보고서", "계획서", "개조식", "서울방침"]) {
    it(`${preset}: 줄을 고치고 더하고 뺀 상자가 편집본과 같다`, async () => {
      const two = await exact(await make(REPORT, preset), md => md.replace("> 산책로를 정비하고자 함", "> 안전 난간을 먼저 놓고자 함\n> 조명은 6월에 바꿈"))
      const box = /<hp:tc name="__kordoc_summary"[\s\S]*?<\/hp:tc>/.exec(await sectionXml(two))![0]
      assert.equal(box.match(/<hp:p /g)!.length, 2, "더한 줄은 상자 안 새 문단")
      await exact(two, md => md.replace("> 안전 난간을 먼저 놓고자 함\n", ""))
    })
  }

  it("업무보고: 줄 여럿인 상자를 줄마다 고치고 더하고 뺀다", async () => {
    const b = await make(TWO.replace("\n\n##", "\n> 셋째 성과 30건\n\n##"), "업무보고")
    assert.match(await read(b), /^> ▪ 첫째 성과 10건\n> ▪ 둘째 성과 20건\n> ▪ 셋째 성과 30건$/m)
    await exact(b, md => md.replace("20건", "25건"))
    await exact(b, md => md.replace("> ▪ 셋째 성과 30건", "> ▪ 셋째 성과 30건\n> ▪ 넷째 성과 40건"))
    await exact(b, md => md.replace("> ▪ 첫째 성과 10건\n", ""))
    await exact(b, md => md.replace("> ▪ 셋째 성과 30건", "> ▪ 셋째 성과 30건\n\n상자 바로 뒤에 넣은 글입니다."))
  })

  it("빈 인용 줄, <br>, 표지 없이 이어 쓴 줄도 상자 줄로 읽는다", async () => {
    const b = await make(REPORT, "보고서")
    for (const box of ["> 첫째 요약 줄\n>\n> 둘째 요약 줄", "> 첫째 요약 줄<br>둘째 요약 줄", "> 첫째 요약 줄\n둘째 요약 줄"]) {
      const r = await patchHwpx(b, (await read(b)).replace("> 산책로를 정비하고자 함", box))
      assert.deepEqual([r.skipped, r.verification!.diffs], [[], []])
      assert.match(await read(r.data!), /^> 첫째 요약 줄\n> 둘째 요약 줄$/m)
    }
  })

  it("상자를 지우면 그 표가 든 문단만 사라진다", async () => {
    for (const box of ["> 산책로를 정비하고자 함", "> 산책로를 정비하고자 함\n> 조명을 6월에 바꾸고자 함"]) {
      const out = await exact(await make(REPORT.replace("> 산책로를 정비하고자 함", box), "보고서"), md => md.replace(`${box}\n\n`, ""))
      assert.ok(!(await sectionXml(out)).includes("__kordoc_summary"))
    }
  })

  it("표지를 떼고 고치면 글만 넣고 알린다", async () => {
    const b = await make(REPORT, "보고서")
    const r = await patchHwpx(b, (await read(b)).replace("> 산책로를 정비하고자 함", "안전 난간을 놓고자 함"))
    assert.deepEqual(r.skipped.map(s => [s.reasonCode, s.partial]), [["STYLE_NOT_APPLIED", true]])
    assert.match(await read(r.data!), /^> 안전 난간을 놓고자 함$/m)
  })

  it("본뜰 인용 문단이 없으면 새 인용 줄을 본문 문단으로 넣고 알린다", async () => {
    const b = await make(REPORT, "보고서")
    const r = await patchHwpx(b, `${await read(b)}\n\n> 참고 첫째 줄\n> 참고 둘째 줄`)
    assert.deepEqual(r.skipped.map(s => [s.reasonCode, s.partial]), [["STYLE_NOT_APPLIED", true]])
    assert.match(await read(r.data!), /\n\n참고 첫째 줄\n\n참고 둘째 줄$/)
  })

  it("세션: 상자 글을 고친다", async () => {
    const s = await HwpxSession.open(await make(REPORT, "보고서"))
    const blockIndex = s.blocks.findIndex(b => b.quote)
    const r = await s.patchBlocks([{ blockIndex, newText: "안전 난간을 놓고자 함" }])
    assert.equal(r.applied, 1)
    assert.match(s.markdown, /^> 안전 난간을 놓고자 함$/m)
  })

  it("세션: 줄 여럿인 상자는 줄마다 고치고, 더한 줄을 합치면 알린다", async () => {
    const open = async () => HwpxSession.open(await make(TWO, "업무보고"))
    const s = await open(), blockIndex = s.blocks.findIndex(b => b.quote)
    assert.deepEqual([s.capability(blockIndex).capability, s.blocks[blockIndex].text], ["text", "▪ 첫째 성과 10건\n▪ 둘째 성과 20건"])
    const same = await s.patchBlocks([{ blockIndex, newText: "▪ 첫째 성과 10건\n▪ 둘째 성과 25건" }])
    assert.deepEqual([same.applied, same.skipped], [1, []])
    assert.match(s.markdown, /^> ▪ 첫째 성과 10건\n> ▪ 둘째 성과 25건$/m)
    const more = await (await open()).patchBlocks([{ blockIndex, newText: "▪ 첫째 성과 10건\n▪ 둘째 성과 20건\n▪ 셋째 성과 30건" }])
    assert.deepEqual(more.skipped.map(x => [x.reasonCode, x.partial]), [["CELL_LINE_MERGED", true]])
    const none = await (await open()).patchBlocks([{ blockIndex, newText: "" }])
    assert.deepEqual([none.applied, none.skipped.map(x => x.reasonCode)], [0, ["BLOCK_REMOVE_UNSUPPORTED"]])
  })

  it("세션이 받는 글은 평문이라 > 로 시작해도 글자다", async () => {
    const s = await HwpxSession.open(await make(PLAIN))
    await s.patchBlocks([{ blockIndex: s.blocks.findIndex(b => b.text === "본문 첫 줄입니다."), newText: "> 50% 이상이면 지급" }])
    assert.match(s.markdown, /^\\> 50% 이상이면 지급$/m)
  })
})

describe("인용 문단 패치", () => {
  it("글을 고치고 줄을 더하고 뺀다", async () => {
    const b = await make(PLAIN)
    await exact(b, md => md.replace("> 첫째 인용 글입니다", "> 첫째 인용 **고친** 글입니다"))
    await exact(b, md => md.replace("> 둘째 인용 글입니다", "> 둘째 인용 글입니다\n\n> 셋째 인용 글입니다"))
    await exact(b, md => md.replace("> 첫째 인용 글입니다\n\n", ""))
  })

  it("새 인용 문단은 원본 인용 문단을, 새 본문 문단은 본문 문단을 본뜬다", async () => {
    const out = await exact(await make(PLAIN), md => md.replace("> 둘째 인용 글입니다", "> 둘째 인용 글입니다\n\n새 본문 글입니다.").replace("본문 첫 줄입니다.", "본문 첫 줄입니다.\n\n> 맨 앞 인용 글입니다"))
    const xml = await sectionXml(out)
    const prOf = (text: string) => /paraPrIDRef="(\d+)"/.exec(xml.slice(xml.lastIndexOf("<hp:p ", xml.indexOf(text))))![1]
    assert.equal(prOf("맨 앞 인용 글입니다"), prOf("둘째 인용 글입니다"))
    assert.equal(prOf("새 본문 글입니다."), prOf("본문 끝 줄입니다."))
  })

  it("같은 머리 기호를 단 견본이 없어도 새 인용 문단은 인용 문단에서 고른다", async () => {
    const out = await exact(await make(PLAIN), md => md.replace("본문 첫 줄입니다.", "본문 첫 줄입니다.\n\n> □ 기호를 단 인용 글입니다"))
    const xml = await sectionXml(out)
    const prOf = (text: string) => /paraPrIDRef="(\d+)"/.exec(xml.slice(xml.lastIndexOf("<hp:p ", xml.indexOf(text))))![1]
    assert.equal(prOf("□ 기호를 단 인용 글입니다"), prOf("첫째 인용 글입니다"))
  })

  it("겹쳐 쓴 표지도 모두 뗀다", async () => {
    const b = await make(PLAIN)
    const r = await patchHwpx(b, (await read(b)).replace("> 첫째 인용 글입니다", "> > 겹쳐 쓴 인용 글입니다"))
    assert.deepEqual([r.skipped, r.verification!.diffs], [[], []])
    assert.match(await read(r.data!), /^> 겹쳐 쓴 인용 글입니다$/m)
  })

  it("빈 줄 없이 붙여 쓴 인용 줄도 줄마다 문단이다", async () => {
    const b = await make(PLAIN)
    const r = await patchHwpx(b, (await read(b)).replace("> 첫째 인용 글입니다\n\n> 둘째 인용 글입니다", "> 첫째 인용 글입니다\n> 사이에 넣은 글입니다\n> 둘째 인용 글입니다"))
    assert.deepEqual([r.applied, r.skipped, r.verification!.diffs], [1, [], []])
    assert.match(await read(r.data!), /> 첫째 인용 글입니다\n\n> 사이에 넣은 글입니다\n\n> 둘째 인용 글입니다/)
  })

  it("표지를 달거나 떼면 그 모양의 문단으로 바뀐다", async () => {
    await exact(await make(PLAIN), md => md.replace("> 둘째 인용 글입니다", "둘째 글입니다").replace("본문 끝 줄입니다.", "> 본문 끝 줄입니다."))
  })

  it("인용 문단이 없는 문서에서 표지를 달면 글만 넣고 알린다", async () => {
    const b = await make("첫 문단입니다.\n\n둘째 문단입니다.\n")
    const r = await patchHwpx(b, (await read(b)).replace("둘째 문단입니다.", "> 둘째 문단을 고쳤습니다."))
    assert.deepEqual(r.skipped.map(s => [s.reasonCode, s.partial]), [["STYLE_NOT_APPLIED", true]])
    assert.equal(await read(r.data!), "첫 문단입니다.\n\n둘째 문단을 고쳤습니다.")
  })

  it("원문 글자 > 는 그대로 남는다", async () => {
    const b = await make("\\> 50% 이상이면 지급\n\n> 인용 안 \\> 부등호 글\n\n끝 문단입니다.\n")
    const md = await read(b)
    assert.ok(md.startsWith("\\> 50% 이상이면 지급"))
    await exact(b, m => m.replace("50%", "60%").replace("부등호 글", "부등호를 쓴 글"))
    // 옛 판이 저장한 편집본은 글자 > 를 이스케이프하지 않았다
    const r = await patchHwpx(b, md.replace("\\> 50% 이상이면", "> 70% 이상이면"))
    assert.deepEqual(r.skipped, [])
    assert.match(await sectionXml(r.data!), /&gt; 70% 이상이면 지급/)
    // ">=" 는 표지가 아니다
    const ge = await patchHwpx(b, md.replace("끝 문단입니다.", ">= 80% 이면 전액 지급"))
    assert.deepEqual(ge.skipped, [])
    assert.match(await sectionXml(ge.data!), /&gt;= 80% 이면 전액 지급/)
  })

  it("HWP: 표지를 달고 고치면 글만 넣고 알린다", async () => {
    const r = await edit("hwp", await docOf("hwp", "첫 문단입니다.\n\n둘째 문단입니다.\n"), md => md.replace("둘째 문단입니다.", "> 둘째 문단을 고쳤습니다."))
    assert.deepEqual([r.applied, r.back], [1, "첫 문단입니다.\n\n둘째 문단을 고쳤습니다."])
    assert.match(r.notes.join(), /인용 표지/)
  })
})
