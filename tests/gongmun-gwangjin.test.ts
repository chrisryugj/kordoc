/**
 * 광진구 보고서 프리셋(gwangjin): 머리 표(제목·날짜·담당), 바탕 없는 요지 상자, Ⅰ 장 제목 밑줄, ⇒ 결론 상자, ※ 참고 상자,
 * 표 머리 #F0F0F0·"우리 구" 줄 강조, 두 글자 □ 제목 띄움, ○ 아래 - 단계. 원고는 합성.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { buildOutline } from "../src/hwpx/outline.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"

const MD = `# ○○ 업무 자동화 시스템 구축 계획

2026\\. 10. 28.(수)

○○과장: ○○○☎000-0000 담당: ○○○☎0000

> 반복 집계 업무를 자동화하여 처리 시간을 줄이고자 함

## 추진 개요

□ 현황
○ 월별 집계 업무에 월 20시간 소요
- 최근 6개월 재작업 14건

⇒ 집계 업무 자동화로 처리 시간 단축 필요

> ※ 참고 사례 ○○구 도입 후 처리 시간 60% 단축

| 구 분 | 자체 개발 | 외부 구매 |
| --- | --- | --- |
| 비 용 | 비예산 | 3억원 |
| 우리 구 적합성 | 높음 | 보통 |
`

const files = async (buf: ArrayBuffer | Uint8Array) => {
  const zip = await JSZip.loadAsync(buf)
  return { sec: await zip.file("Contents/section0.xml")!.async("string"), header: await zip.file("Contents/header.xml")!.async("string") }
}

describe("광진구 보고서 프리셋 (gwangjin)", () => {
  it("머리 표·요지 상자·장 제목·결론·참고 상자·표 강조", async () => {
    const buf = await markdownToHwpx(MD, { gongmun: { preset: "광진구" } })
    const { sec, header } = await files(buf)
    for (const name of ["__kordoc_h1", "__kordoc_summary", "__kordoc_h2", "__kordoc_conclusion", "__kordoc_refbox"]) assert.ok(sec.includes(`name="${name}"`), name)
    // 날짜·담당은 머리 표 둘째 줄(본문 문단이 아님)
    // 날짜 안 빈칸은 붙는 빈칸(nbSpace)으로 나간다
    const dateAt = sec.search(/2026\.(?:<hp:nbSpace\/>| )10\.(?:<hp:nbSpace\/>| )28\.\(수\)/)
    assert.ok(dateAt > 0 && dateAt < sec.indexOf('name="__kordoc_summary"'))
    // 두 글자 □ 제목 띄움, 참고 상자는 ※ 로 시작
    assert.match(sec, /현 {4}황/)
    assert.match(sec, /<hp:t>※ 참고 사례/)
    // 표 머리 #F0F0F0, 우리 구 줄 #FFFAEB, 결론 상자 #FFFAEB, 참고 상자 #F2F2F2, 점선
    for (const c of ["#F0F0F0", "#FFFAEB", "#F2F2F2"]) assert.ok(header.includes(`faceColor="${c}"`), c)
    assert.match(header, /type="DOT" width="0.2 mm"/)
    // 여백 좌우 18mm(5102)·위아래 15mm(4252)
    assert.match(sec, /<hp:margin [^>]*left="5102"[^>]*right="5102"[^>]*top="4252"[^>]*bottom="4252"/)
    // 다시 읽기: - 는 ○ 아래 단계, 결론·참고 글이 남는다
    const r = await parse(buf as ArrayBuffer)
    assert.ok(r.success)
    assert.match(r.markdown, /⇒ 집계 업무 자동화로 처리 시간 단축 필요/)
    assert.match(r.markdown, /- 최근 6개월 재작업 14건/)
  })

  it("요지 상자는 바탕 없이 0.12mm 테두리, summary_fill 로 다른 프리셋도 바탕을 고른다", async () => {
    const summaryBf = async (opts: Record<string, unknown>) => {
      const { sec, header } = await files(await markdownToHwpx("# 제목\n\n> ○○를 추진하고자 함\n\n□ 개요\nㅇ 항목\n", { gongmun: opts as never }))
      const id = /<hp:tc name="__kordoc_summary"[^>]*borderFillIDRef="(\d+)"/.exec(sec.replace(/name="__kordoc_summary" header="0" hasMargin="0" protect="0" editable="1" dirty="0" /, 'name="__kordoc_summary" '))?.[1]
      return new RegExp(`<hh:borderFill id="${id}"[\\s\\S]*?</hh:borderFill>`).exec(header)![0]
    }
    const gj = await summaryBf({ preset: "광진구" })
    assert.ok(!/faceColor/.test(gj), gj)
    assert.match(gj, /width="0.12 mm"/)
    assert.match(await summaryBf({ preset: "보고서" }), /faceColor="#DFE6F7"/)
    assert.ok(!/faceColor/.test(await summaryBf({ preset: "보고서", summaryFill: "none" })))
    assert.match(await summaryBf({ preset: "보고서", summaryFill: "#fff7cc" }), /faceColor="#FFF7CC"/)
  })

  it("결론·참고 상자는 광진구 프리셋에서만: 다른 프리셋의 ⇒ 줄과 본문 인용은 그대로", () => {
    const blocks = parseMarkdownToBlocks("# 제목\n\n□ 개요\nㅇ 항목\n\n⇒ 결론 한 줄\n\n> ※ 참고 문구\n")
    const off = buildOutline(blocks, { gaejosik: true, consumeTitle: true, summaryFromQuote: true })
    assert.ok(!off.nodes.some((n) => n.kind === "callout"))
    const on = buildOutline(blocks, { gaejosik: true, consumeTitle: true, summaryFromQuote: true, callouts: true })
    assert.deepEqual(on.nodes.filter((n) => n.kind === "callout").map((n) => (n as { box: string }).box), ["conclusion", "ref"])
  })
})
