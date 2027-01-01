/**
 * PPTX 파서 단위 테스트
 *
 * jszip으로 합성 PPTX 파일 생성 → 파싱 검증
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, parsePptx } from "../src/index.js"
import { parsePptxDocument } from "../src/pptx/parser.js"

const NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" `
  + `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" `
  + `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

/** 개체 틀(type) 도형 — type 이 null 이면 일반 글상자, "obj" 면 type 없는 개체 틀 */
function sp(type: string | null, paras: string): string {
  const ph = type === null ? "" : type === "obj" ? `<p:ph idx="1"/>` : `<p:ph type="${type}"/>`
  return `<p:sp><p:nvSpPr><p:cNvPr id="1" name="s"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr/>`
    + `<p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`
}

/** a:p — lvl·글머리표(buNone/buAutoNum/buChar) 지정 */
function para(text: string, opts?: { lvl?: number; bu?: "none" | "num" | "char" }): string {
  const bu = opts?.bu === "none" ? "<a:buNone/>" : opts?.bu === "num" ? `<a:buAutoNum type="arabicPeriod"/>` : opts?.bu === "char" ? `<a:buChar char="•"/>` : ""
  const lvl = opts?.lvl ? ` lvl="${opts.lvl}"` : ""
  return `<a:p><a:pPr${lvl}>${bu}</a:pPr><a:r><a:rPr lang="ko-KR"/><a:t>${text}</a:t></a:r></a:p>`
}

function slide(shapes: string, attrs = ""): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<p:sld ${NS}${attrs}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`
    + `${shapes}</p:spTree></p:cSld></p:sld>`
}

interface SlideSpec {
  xml: string
  notes?: string
  /** 노트 본문 개체 틀의 a:p 들(여러 문단·글머리) — notes 대신 */
  notesXml?: string
  /** 슬라이드 rels 에 추가할 <Relationship> */
  rels?: string
  /** 노트 슬라이드 rels 에 추가할 <Relationship> */
  notesRels?: string
}

/** 최소 PPTX 생성 — slides 는 발표 순서. 파일 번호는 order 로 뒤섞을 수 있다 */
async function createPptx(slides: SlideSpec[], opts?: {
  /** 발표 순서 i 번째 슬라이드가 저장될 파일 번호 (기본 i+1) */
  fileNumbers?: number[]
  core?: string
  files?: Record<string, string | Uint8Array>
  /** presentation.xml 의 sldIdLst 뒤에 넣을 XML (구역 p:extLst 등) */
  presExtra?: string
}): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
</Types>`)
  const nums = opts?.fileNumbers ?? slides.map((_, i) => i + 1)
  const ids = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 10}"/>`).join("")
  zip.file("ppt/presentation.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldIdLst>${ids}</p:sldIdLst>${opts?.presExtra ?? ""}</p:presentation>`)
  zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${slides.map((_, i) => `<Relationship Id="rId${i + 10}" Type="${REL}/slide" Target="slides/slide${nums[i]}.xml"/>`).join("\n")}
</Relationships>`)
  slides.forEach((s, i) => {
    const n = nums[i]
    zip.file(`ppt/slides/slide${n}.xml`, s.xml)
    let rels = s.rels ?? ""
    if (s.notes !== undefined || s.notesXml !== undefined) {
      rels += `<Relationship Id="rIdN" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>`
      zip.file(`ppt/notesSlides/notesSlide${n}.xml`, slide(sp("sldImg", "") + sp("body", s.notesXml ?? para(s.notes!))))
      if (s.notesRels !== undefined) {
        zip.file(`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${s.notesRels}</Relationships>`)
      }
    }
    zip.file(`ppt/slides/_rels/slide${n}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`)
  })
  if (opts?.core) zip.file("docProps/core.xml", opts.core)
  for (const [path, data] of Object.entries(opts?.files ?? {})) zip.file(path, data)
  return await zip.generateAsync({ type: "arraybuffer" })
}

describe("PPTX 파서", () => {
  it("parse()가 PPTX를 감지해 슬라이드를 쪽으로 파싱한다", async () => {
    const buffer = await createPptx([
      { xml: slide(sp("ctrTitle", para("분기 사업 보고")) + sp("subTitle", para("기획조정실"))) },
      { xml: slide(sp("title", para("추진 현황")) + sp("body", para("예산 집행"))) },
    ])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.fileType, "pptx")
    assert.equal(result.pageCount, 2)
    assert.equal(result.metadata?.pageMode, "layout")
    assert.ok(result.markdown.includes("# 분기 사업 보고"))
    assert.ok(result.markdown.includes("## 추진 현황"))
    assert.ok(result.markdown.includes("- 예산 집행"))
    assert.deepEqual(result.pages?.map(p => p.pageNumber), [1, 2])
    assert.ok(result.pages?.[0].markdown.includes("분기 사업 보고"))
    assert.ok(result.pages?.[1].markdown.includes("추진 현황"))
    assert.deepEqual(result.outline, [
      { level: 1, text: "분기 사업 보고", pageNumber: 1 },
      { level: 2, text: "추진 현황", pageNumber: 2 },
    ])
  })

  it("슬라이드 순서는 파일 번호가 아니라 presentation.xml 의 sldIdLst 를 따른다", async () => {
    const buffer = await createPptx(
      [{ xml: slide(sp("title", para("첫째 장"))) }, { xml: slide(sp("title", para("둘째 장"))) }],
      { fileNumbers: [2, 1] },
    )
    const result = await parsePptx(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.indexOf("첫째 장") < result.markdown.indexOf("둘째 장"))
    assert.equal(result.blocks.find(b => b.text === "첫째 장")?.pageNumber, 1)
  })

  it("본문 개체 틀은 목록(수준 1 이상은 하위 항목), buNone 은 문단, buAutoNum 은 번호 목록", async () => {
    const buffer = await createPptx([{ xml: slide(sp("body",
      para("장비 점검") + para("담당 부서 확인", { lvl: 1 }) + para("안내 문구", { bu: "none" }) + para("1단계 착수", { bu: "num" }),
    ) + sp("obj", para("기본 개체 틀"))) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const list = result.blocks.find(b => b.text === "장비 점검")
    assert.equal(list?.type, "list")
    assert.equal(list?.children?.[0].text, "담당 부서 확인")
    assert.equal(result.blocks.find(b => b.text === "안내 문구")?.type, "paragraph")
    assert.equal(result.blocks.find(b => b.text === "1단계 착수")?.listType, "ordered")
    assert.equal(result.blocks.find(b => b.text === "기본 개체 틀")?.type, "list")
    assert.ok(result.markdown.includes("- 장비 점검\n  - 담당 부서 확인"))
  })

  it("수준 2 이상은 바로 위 수준 항목의 하위 목록: 3단·4단 글머리도 단을 지킨다", async () => {
    const buffer = await createPptx([{ xml: slide(sp("body",
      para("장비 점검") + para("1단 항목", { lvl: 1 }) + para("2단 항목", { lvl: 2 }) + para("3단 항목", { lvl: 3 })
      + para("다시 1단", { lvl: 1 }) + para("다시 2단", { lvl: 2 }) + para("둘째 항목") + para("바로 2단", { lvl: 2 }),
    )) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes(
      "- 장비 점검\n  - 1단 항목\n    - 2단 항목\n      - 3단 항목\n  - 다시 1단\n    - 다시 2단\n- 둘째 항목\n  - 바로 2단",
    ), result.markdown)
    const top = result.blocks.find(b => b.text === "장비 점검")
    assert.deepEqual(top?.children?.map(c => c.text), ["1단 항목", "다시 1단"])
    assert.equal(top?.children?.[0].children?.[0].children?.[0].text, "3단 항목")
  })

  it("번호 항목 아래 3단 글머리·번호도 단을 지킨다", async () => {
    const num = (text: string, type: string, lvl = 0) =>
      `<a:p><a:pPr${lvl ? ` lvl="${lvl}"` : ""}><a:buAutoNum type="${type}"/></a:pPr><a:r><a:rPr lang="ko-KR"/><a:t>${text}</a:t></a:r></a:p>`
    const buffer = await createPptx([{ xml: slide(sp("body",
      num("준비", "arabicPeriod") + para("재료", { lvl: 1 }) + num("밀가루", "alphaLcParenR", 2) + num("설탕", "alphaLcParenR", 2) + num("굽기", "arabicPeriod"),
    )) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    // "a)" 목록 앞 빈 줄은 렌더러의 CommonMark §5.2 규칙(1 이 아닌 번호로 시작하는 목록은 빈 줄로 띄운다)
    assert.ok(result.markdown.includes("1. 준비\n   - 재료\n\n     a) 밀가루\n     b) 설탕\n2. 굽기"), result.markdown)
  })

  it("buAutoNum 의 번호 체계·꾸밈·시작 번호를 라벨로 살리고 같은 수준에서 번호를 잇는다", async () => {
    const num = (text: string, type: string, extra = "", lvl = 0) =>
      `<a:p><a:pPr${lvl ? ` lvl="${lvl}"` : ""}><a:buAutoNum type="${type}"${extra}/></a:pPr><a:r><a:rPr lang="ko-KR"/><a:t>${text}</a:t></a:r></a:p>`
    const buffer = await createPptx([{ xml: slide(sp("body",
      num("가방", "alphaLcParenR") + num("공책", "alphaLcParenR")
      + para("중간 안내", { bu: "none" })
      + num("첫째", "romanUcPeriod") + num("세부", "arabicParenBoth", "", 1) + num("둘째", "romanUcPeriod")
      + para("다음 묶음", { bu: "none" })
      + num("셋째 단계", "arabicPeriod", ` startAt="3"`) + num("넷째 단계", "arabicPeriod", ` startAt="3"`),
    )) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const marker = (text: string) => result.blocks.flatMap(b => [b, ...(b.children ?? [])]).find(b => b.text === text)?.listMarker
    assert.deepEqual(
      ["가방", "공책", "첫째", "세부", "둘째", "셋째 단계", "넷째 단계"].map(marker),
      ["a)", "b)", "I.", "(1)", "II.", "3.", "4."],
    )
    assert.ok(result.markdown.includes("a) 가방\nb) 공책"), result.markdown)
    assert.ok(result.markdown.includes("3. 셋째 단계\n4. 넷째 단계"), result.markdown)
  })

  it("글상자는 문단이고, 명시한 글머리표만 목록이 된다", async () => {
    const buffer = await createPptx([{ xml: slide(sp(null, para("자유 글상자") + para("글머리 항목", { bu: "char" }))) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.blocks.find(b => b.text === "자유 글상자")?.type, "paragraph")
    assert.equal(result.blocks.find(b => b.text === "글머리 항목")?.type, "list")
  })

  it("쪽 번호·날짜·바닥글 개체 틀은 버린다", async () => {
    const buffer = await createPptx([{ xml: slide(
      sp("title", para("본문 제목")) + sp("sldNum", para("7")) + sp("dt", para("2026-01-01")) + sp("ftr", para("바닥글 문구")),
    ) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("본문 제목"))
    assert.ok(!result.markdown.includes("바닥글 문구"))
    assert.ok(!result.markdown.includes("2026-01-01"))
    assert.ok(!/(^|\n)7(\n|$)/.test(result.markdown))
  })

  it("그룹 도형 안의 글도 그리는 순서대로 읽는다", async () => {
    const buffer = await createPptx([{ xml: slide(
      sp(null, para("그룹 앞"))
      + `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp(null, para("그룹 안"))}</p:grpSp>`
      + sp(null, para("그룹 뒤")),
    ) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const md = result.markdown
    assert.ok(md.indexOf("그룹 앞") < md.indexOf("그룹 안") && md.indexOf("그룹 안") < md.indexOf("그룹 뒤"))
  })

  it("쪽 범위(pages)를 슬라이드에 적용한다", async () => {
    const buffer = await createPptx([1, 2, 3].map(n => ({ xml: slide(sp(null, para(`슬라이드 ${n} 본문`))) })))
    const r = await parse(buffer, { pages: "2" })
    assert.ok(r.success)
    assert.deepEqual(r.blocks.map(b => b.text), ["슬라이드 2 본문"])
    assert.deepEqual(r.blocks.map(b => b.pageNumber), [2])
  })

  it("위·아래첨자(a:rPr baseline)를 <sup>·<sub> 로 감싼다 — scriptTags:false 면 걷는다", async () => {
    const runs = `<a:p><a:r><a:rPr lang="ko-KR"/><a:t>10</a:t></a:r><a:r><a:rPr lang="ko-KR" baseline="30000"/><a:t>4</a:t></a:r>`
      + `<a:r><a:rPr lang="ko-KR"/><a:t> m, H</a:t></a:r><a:r><a:rPr lang="ko-KR" baseline="-25000"/><a:t>2</a:t></a:r><a:r><a:rPr lang="ko-KR"/><a:t>O</a:t></a:r></a:p>`
    const buffer = await createPptx([{ xml: slide(sp(null, runs)) }])
    const on = await parse(buffer)
    assert.ok(on.success)
    assert.equal(on.markdown.trim(), "10<sup>4</sup> m, H<sub>2</sub>O")
    const off = await parse(buffer, { scriptTags: false })
    assert.ok(off.success)
    assert.equal(off.markdown.trim(), "104 m, H2O")
  })

  it("글의 리터럴 $ 와 태그 꼴 글자는 IR 규약대로 이스케이프한다 — 수식·첨자로 읽히지 않는다", async () => {
    const result = await parse(await createPptx([{ xml: slide(sp(null, para("가격 $10 ~ $20, 닫는 태그 &lt;/sup&gt;"))) }]))
    assert.ok(result.success)
    assert.match(result.markdown, /가격 \\\$10 \\~ \\\$20, 닫는 태그 \\<\/sup>/)
  })

  it("표의 가로·세로 병합(gridSpan·rowSpan, hMerge·vMerge 연속 칸)을 원점 칸으로 합친다", async () => {
    const tc = (text: string, attrs = "") => `<a:tc${attrs}><a:txBody><a:bodyPr/>${text ? para(text) : "<a:p/>"}</a:txBody></a:tc>`
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1"/><a:gridCol w="1"/><a:gridCol w="1"/></a:tblGrid>`
      + `<a:tr h="1">${tc("구분", ` rowSpan="2"`)}${tc("일정", ` gridSpan="2"`)}${tc("", ` hMerge="1"`)}</a:tr>`
      + `<a:tr h="1">${tc("", ` vMerge="1"`)}${tc("시작")}${tc("종료")}</a:tr>`
      + `<a:tr h="1">${tc("준비")}${tc("3월")}${tc("4월")}</a:tr>`
      + `</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    const buffer = await createPptx([{ xml: slide(table) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const t = result.blocks.find(b => b.type === "table")?.table
    assert.ok(t)
    assert.equal(t.rows, 3)
    assert.equal(t.cols, 3)
    assert.equal(t.cells[0][0].text, "구분")
    assert.equal(t.cells[0][0].rowSpan, 2)
    assert.equal(t.cells[0][1].text, "일정")
    assert.equal(t.cells[0][1].colSpan, 2)
    assert.equal(t.cells[2][2].text, "4월")
    assert.equal(result.blocks.find(b => b.type === "table")?.pageNumber, 1)
  })

  it("병합 연속 칸을 hMerge·vMerge=\"true\" 로 적어도 가려진 칸 글을 내지 않는다", async () => {
    const tc = (text: string, attrs = "") => `<a:tc${attrs}><a:txBody><a:bodyPr/>${para(text)}</a:txBody></a:tc>`
    const table = (on: string, off: string) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1"/><a:gridCol w="1"/><a:gridCol w="1"/></a:tblGrid>`
      + `<a:tr h="1">${tc("부서", ` rowSpan="2"`)}${tc("1분기", ` gridSpan="2"`)}${tc("1분기", ` hMerge="${on}"`)}</a:tr>`
      + `<a:tr h="1">${tc("부서", ` vMerge="${on}"`)}${tc("계획", ` hMerge="${off}"`)}${tc("실적", ` vMerge="${off}"`)}</a:tr>`
      + `</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    for (const [on, off] of [["1", "0"], ["true", "false"]]) {
      const result = await parse(await createPptx([{ xml: slide(table(on, off)) }]))
      assert.ok(result.success)
      const t = result.blocks.find(b => b.type === "table")?.table
      assert.ok(t)
      assert.deepEqual(t.cells.map(row => row.map(c => c.text)), [["부서", "1분기", ""], ["", "계획", "실적"]], on)
      assert.deepEqual([t.cells[0][0].rowSpan, t.cells[0][1].colSpan], [2, 2], on)
    }
  })

  it("발표자 노트는 그 쪽 끝의 인용 문단이 된다", async () => {
    const buffer = await createPptx([{ xml: slide(sp("title", para("일정 안내"))), notes: "질의응답 시간을 10분 확보" }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const note = result.blocks.find(b => b.quote)
    assert.equal(note?.text, "발표자 노트: 질의응답 시간을 10분 확보")
    assert.equal(note?.pageNumber, 1)
    assert.ok(result.markdown.includes("> 발표자 노트: 질의응답 시간을 10분 확보"))
  })

  it("발표자 노트 여러 문단은 한 인용 안에서 문단을 나눈다", async () => {
    const buffer = await createPptx([{ xml: slide(sp("title", para("1강 세포막"))), notesXml: para("시험에 나옴.") + para("그림 꼭 외우기.") }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const notes = result.blocks.filter(b => b.quote)
    assert.equal(notes.length, 1)
    assert.equal(notes[0].text, "발표자 노트: 시험에 나옴.\n\n그림 꼭 외우기.")
    assert.match(result.markdown, /> 발표자 노트: 시험에 나옴\.\n> ?\n> 그림 꼭 외우기\./)
  })

  it("발표자 노트의 글머리·번호 문단은 인용 안 목록이 된다", async () => {
    const notesXml = para("꼭 볼 것", { bu: "none" })
      + para("인지질 이중층", { bu: "char" }) + para("친수성 머리", { bu: "char", lvl: 1 }) + para("막단백질", { bu: "char" })
      + para("순서", { bu: "none" })
      + para("확산", { bu: "num" }) + para("삼투", { bu: "num" })
    const buffer = await createPptx([{ xml: slide(sp("title", para("1강"))), notesXml }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes(
      "> 발표자 노트: 꼭 볼 것\n> \n> - 인지질 이중층\n>   - 친수성 머리\n> - 막단백질\n> \n> 순서\n> \n> 1. 확산\n> 2. 삼투"),
      result.markdown)
  })

  it("발표자 노트가 목록으로 시작하면 머리말은 따로 한 줄", async () => {
    const buffer = await createPptx([{ xml: slide(sp("title", para("1강"))), notesXml: para("가", { bu: "char" }) + para("나", { bu: "char" }) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.blocks.find(b => b.quote)?.text, "발표자 노트:\n\n- 가\n- 나")
  })

  it("발표자 노트의 외부 하이퍼링크를 [글](주소)로 보존하고 위험 스킴은 평문으로 둔다", async () => {
    const linked = `<a:p><a:r><a:t>출처: </a:t></a:r>`
      + `<a:r><a:rPr><a:hlinkClick r:id="rId1"/></a:rPr><a:t>참고 </a:t></a:r>`
      + `<a:r><a:rPr><a:hlinkClick r:id="rId1"/></a:rPr><a:t>자료</a:t></a:r>`
      + `<a:r><a:t> 및 </a:t></a:r>`
      + `<a:r><a:rPr><a:hlinkClick r:id="rId2"/></a:rPr><a:t>차단</a:t></a:r></a:p>`
    const notesRels = `<Relationship Id="rId1" Type="${REL}/hyperlink" Target="https://example.com/spec" TargetMode="External"/>`
      + `<Relationship Id="rId2" Type="${REL}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>`
    const buffer = await createPptx([{ xml: slide(sp("title", para("개요"))), notesXml: linked, notesRels }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.blocks.find(b => b.quote)?.text, "발표자 노트: 출처: [참고 자료](https://example.com/spec) 및 차단")
    assert.ok(result.markdown.includes("> 발표자 노트: 출처: [참고 자료](https://example.com/spec) 및 차단"))
  })

  it("노트나 슬라이드의 관계 파일이 비었거나 XML 이 아니어도 글은 내고 경고한다. 발표 순서를 정하는 관계는 실패로 알린다", async () => {
    const linked = `<a:p><a:r><a:rPr><a:hlinkClick r:id="rId1"/></a:rPr><a:t>자료</a:t></a:r></a:p>`
    const buffer = await createPptx([{ xml: slide(sp("title", para("개요"))), notesXml: linked, notesRels: "" }])
    const broken = async (path: string, body: string) => {
      const zip = await JSZip.loadAsync(buffer)
      assert.ok(zip.file(path), path)
      zip.file(path, body)
      return parse(await zip.generateAsync({ type: "arraybuffer" }))
    }
    for (const body of ["", "\u0001zz"]) {
      const notes = await broken("ppt/notesSlides/_rels/notesSlide1.xml.rels", body)
      assert.ok(notes.success && notes.markdown.includes("> 발표자 노트: 자료"), JSON.stringify(notes))
      assert.ok(notes.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("notesSlide1.xml.rels")))
      const slideRels = await broken("ppt/slides/_rels/slide1.xml.rels", body)
      assert.ok(slideRels.success && slideRels.markdown.includes("개요"), JSON.stringify(slideRels))
      assert.ok(slideRels.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("slide1.xml.rels")))
      assert.equal((await broken("ppt/_rels/presentation.xml.rels", body)).success, false)
    }
  })

  it('show="false"인 슬라이드의 제목과 노트는 제외하고 원래 쪽 번호는 유지한다', async () => {
    const result = await parse(await createPptx([
      { xml: slide(sp("title", para("첫 장")), ' show="true"') },
      { xml: slide(sp("title", para("숨긴 장")), ' show="false"'), notesXml: para("숨긴 노트") },
      { xml: slide(sp("title", para("끝 장")), ' show="1"') },
    ]))
    assert.ok(result.success)
    assert.doesNotMatch(result.markdown, /숨긴/)
    assert.deepEqual(result.outline?.map(h => [h.text, h.pageNumber]), [["첫 장", 1], ["끝 장", 3]])
    assert.equal(result.pageCount, 3)
    assert.deepEqual(result.warnings?.filter(w => w.code === "HIDDEN_TEXT_FILTERED").map(w => w.page), [2])
  })

  it("숨긴 슬라이드는 쪽 번호를 지키며 건너뛰고 경고한다", async () => {
    const buffer = await createPptx([
      { xml: slide(sp("title", para("공개 장"))) },
      { xml: slide(sp("title", para("숨긴 장")), ` show="0"`) },
      { xml: slide(sp("title", para("마지막 장"))) },
    ])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(!result.markdown.includes("숨긴 장"))
    assert.equal(result.blocks.find(b => b.text === "마지막 장")?.pageNumber, 3)
    assert.equal(result.pageCount, 3)
    assert.ok(result.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED" && w.page === 2))
  })

  it("그림은 이미지 블록과 추출 이미지로, images:false 면 바이트 없이 자리 표시만", async () => {
    const pic = `<p:pic><p:nvPicPr><p:cNvPr id="3" name="p"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill><p:spPr/></p:pic>`
    const spec = { xml: slide(pic), rels: `<Relationship Id="rIdImg" Type="${REL}/image" Target="../media/image1.png"/>` }
    const buffer = await createPptx([spec, { ...spec }], { files: { "ppt/media/image1.png": PNG } })
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.images?.length, 1) // 두 장이 같은 그림을 써도 한 번만
    assert.equal(result.images?.[0].mimeType, "image/png")
    assert.deepEqual(result.blocks.filter(b => b.type === "image").map(b => [b.text, b.pageNumber]), [["image_001.png", 1], ["image_001.png", 2]])
    assert.ok(result.markdown.includes("![image](image_001.png)"))

    const noBytes = await parse(buffer, { images: false })
    assert.equal(noBytes.success, true)
    if (!noBytes.success) return
    assert.equal(noBytes.images, undefined)
    assert.ok(noBytes.markdown.includes("![image](image_001.png)"))
  })

  it("SVG 그림: a:blip 에 r:embed 가 없으면 확장의 asvg:svgBlip r:embed 로 읽고, 대신 그림(PNG)이 있으면 종전처럼 그것", async () => {
    const SVG_EXT = `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rIdSvg"/></a:ext></a:extLst>`
    const pic = (blip: string) => `<p:pic><p:nvPicPr><p:cNvPr id="3" name="p"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${blip}</p:blipFill><p:spPr/></p:pic>`
    const rels = `<Relationship Id="rIdSvg" Type="${REL}/image" Target="../media/image1.svg"/><Relationship Id="rIdImg" Type="${REL}/image" Target="../media/image2.png"/>`
    const buffer = await createPptx([
      { xml: slide(pic(`<a:blip>${SVG_EXT}</a:blip>`)), rels },
      { xml: slide(pic(`<a:blip r:embed="rIdImg">${SVG_EXT}</a:blip>`)), rels },
    ], { files: { "ppt/media/image1.svg": new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>`), "ppt/media/image2.png": PNG } })
    const result = await parse(buffer, { images: false })
    assert.equal(result.success, true)
    if (!result.success) return
    assert.deepEqual(result.blocks.filter(b => b.type === "image").map(b => [b.text, b.pageNumber]), [["image_001.svg", 1], ["image_002.png", 2]])
  })

  it("svgBlip 만 있는 그림도 스크립트·이벤트 속성이 든 SVG 는 image/svg+xml 로 내지 않는다(HWPX 와 같다)", async () => {
    const ext = (id: string) => `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${id}"/></a:ext></a:extLst>`
    const pic = (id: string) => `<p:pic><p:nvPicPr><p:cNvPr id="3" name="p"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip>${ext(id)}</a:blip></p:blipFill><p:spPr/></p:pic>`
    const rels = `<Relationship Id="rIdA" Type="${REL}/image" Target="../media/a.svg"/><Relationship Id="rIdB" Type="${REL}/image" Target="../media/b.svg"/>`
    const buffer = await createPptx([{ xml: slide(pic("rIdA") + pic("rIdB") + pic("rIdA")), rels }], { files: {
      "ppt/media/a.svg": `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
      "ppt/media/b.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>`,
    } })
    const r = await parsePptxDocument(buffer)
    assert.deepEqual(r.blocks.filter(b => b.type === "image").map(b => b.text), ["image_001.bin", "image_002.svg", "image_001.bin"])
    assert.deepEqual(r.images?.map(i => [i.filename, i.mimeType]), [["image_001.bin", "application/octet-stream"], ["image_002.svg", "image/svg+xml"]])
  })

  it("파트 이름의 확장자가 그림 형식이 아니면 .bin 으로 낸다(그림 폴더에 .html·.sh 파일이 생겼다). 그림 형식은 그대로", async () => {
    const parts = ["a.html", "b.SH", "c.exe", "d", "e.jfif", "f.EMZ", "g.jpeg", "h.webp"]
    const pics = parts.map((_, i) => `<p:pic><p:nvPicPr><p:cNvPr id="${i + 3}" name="p"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdP${i}"/></p:blipFill><p:spPr/></p:pic>`).join("")
    const rels = parts.map((n, i) => `<Relationship Id="rIdP${i}" Type="${REL}/image" Target="../media/${n}"/>`).join("")
    const buffer = await createPptx([{ xml: slide(pics), rels }], { files: Object.fromEntries(parts.map(n => [`ppt/media/${n}`, "<script>alert(1)</script>"])) })
    const names = ["image_001.bin", "image_002.bin", "image_003.bin", "image_004.bin", "image_005.jfif", "image_006.emz", "image_007.jpeg", "image_008.webp"]
    const r = await parsePptxDocument(buffer)
    assert.deepEqual(r.images?.map(i => i.filename), names)
    assert.deepEqual([...r.markdown.matchAll(/!\[image\]\(([^)]*)\)/g)].map(m => m[1]), names)
    assert.deepEqual((await parsePptxDocument(buffer, { images: false })).blocks.filter(b => b.type === "image").map(b => b.text), names)
  })

  it("차트·SmartArt 는 글을 읽지 않고 경고한다", async () => {
    const chart = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="c"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="x" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>`
    const buffer = await createPptx([{ xml: slide(chart) }])
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.warnings?.some(w => w.code === "UNSUPPORTED_ELEMENT" && w.page === 1 && w.message.includes("차트")))
  })

  it("docProps/core.xml 메타데이터", async () => {
    const buffer = await createPptx([{ xml: slide(sp("title", para("표지"))) }], {
      core: `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">`
        + `<dc:title>합성 발표 자료</dc:title><dc:creator>작성자</dc:creator><dcterms:created>2026-01-02T03:04:05Z</dcterms:created></cp:coreProperties>`,
    })
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.metadata?.title, "합성 발표 자료")
    assert.equal(result.metadata?.author, "작성자")
    assert.equal(result.metadata?.createdAt, "2026-01-02T03:04:05Z")
    assert.equal(result.metadata?.pageCount, 1)
  })

  it("DTD 엔티티 선언은 펼치지 않는다 (XXE·Billion Laughs)", async () => {
    const evil = `<?xml version="1.0"?><!DOCTYPE p:sld [<!ENTITY lol "LOLLOLLOL"><!ENTITY big "&lol;&lol;&lol;&lol;">]>`
      + slide(sp("title", para("&big;"))).replace(/^<\?xml[^>]*\?>/, "")
    const buffer = await createPptx([{ xml: evil }])
    const result = await parse(buffer)
    if (result.success) assert.ok(!result.markdown.includes("LOLLOL"))
  })

  it("ZIP 비압축 크기 상한을 넘으면 거부한다", async () => {
    const zip = new JSZip()
    zip.file("ppt/presentation.xml", `<p:presentation ${NS}/>`)
    zip.file("ppt/slides/slide1.xml", "a".repeat(101 * 1024 * 1024), { compression: "DEFLATE" })
    const buffer = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
    const result = await parse(buffer)
    assert.equal(result.success, false)
    if (result.success) return
    assert.equal(result.fileType, "pptx")
    assert.match(result.error, /ZIP 비압축 크기 초과/)
  })

  it("presentation.xml 이 비어 있으면 파일 번호 순으로 슬라이드를 읽는다", async () => {
    const zip = new JSZip()
    zip.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst/></p:presentation>`)
    zip.file("ppt/slides/slide10.xml", slide(sp("title", para("열 번째"))))
    zip.file("ppt/slides/slide2.xml", slide(sp("title", para("두 번째"))))
    const result = await parse(await zip.generateAsync({ type: "arraybuffer" }))
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.indexOf("두 번째") < result.markdown.indexOf("열 번째"))
  })
})

describe("PPTX 수식(a14:m → OMML)", () => {
  // PowerPoint 2010 이상은 수식 글상자를 mc:AlternateContent 로 감싸 Choice(a14) 에 OMML, Fallback 에 수식 그림을 둔다
  const MC = `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"`
  const M = `xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`
  const mr = (t: string) => `<m:r><a:rPr lang="en-US" i="1"><a:latin typeface="Cambria Math"/></a:rPr><m:t>${t}</m:t></m:r>`
  // J = -D dC/dx (분수)
  const FICK = `<m:oMath>${mr("J=−D")}<m:f><m:num>${mr("dC")}</m:num><m:den>${mr("dx")}</m:den></m:f></m:oMath>`
  const mathSp = (paras: string) => `<mc:AlternateContent ${MC}><mc:Choice Requires="a14">${sp(null, paras)}</mc:Choice>`
    + `<mc:Fallback><p:sp><p:nvSpPr><p:cNvPr id="9" name="f"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:blipFill><a:blip r:embed="rId9"/></a:blipFill></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>그림 대체</a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback></mc:AlternateContent>`

  it("수식 단락(m:oMathPara)은 $$…$$ 문단이 되고, Fallback 그림 쪽은 읽지 않는다", async () => {
    const buf = await createPptx([{ xml: slide(sp("title", para("확산")) + mathSp(`<a:p><a14:m ${M}><m:oMathPara>${FICK}</m:oMathPara></a14:m></a:p>`)) }])
    const result = await parsePptx(buf)
    assert.match(result.markdown, /\$\$J=−D\\frac\{dC\}\{dx\}\$\$/)
    assert.ok(!result.markdown.includes("그림 대체"))
  })

  it("글 사이 수식(m:oMath)은 제자리에 $…$ 로, 둘레 글의 리터럴 $ 는 그대로 이스케이프한다", async () => {
    const p = `<a:p><a:r><a:t>Fick 법칙 </a:t></a:r><a14:m ${M}>${FICK}</a14:m><a:r><a:t> (단위 $/s)</a:t></a:r></a:p>`
    const result = await parsePptx(await createPptx([{ xml: slide(mathSp(p)) }]))
    assert.ok(result.markdown.includes("Fick 법칙 $J=−D\\frac{dC}{dx}$ (단위 \\$/s)"), result.markdown)
  })

  it("표 칸의 수식도 읽는다", async () => {
    const tbl = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1"/><a:gridCol w="1"/></a:tblGrid>`
      + `<a:tr h="1"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>식</a:t></a:r></a:p></a:txBody></a:tc>`
      + `<a:tc><a:txBody><a:bodyPr/><a:p><a14:m ${M}>${FICK}</a14:m></a:p></a:txBody></a:tc></a:tr>`
      + `<a:tr h="1"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>값</a:t></a:r></a:p></a:txBody></a:tc>`
      + `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>1</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    const result = await parsePptx(await createPptx([{ xml: slide(`<mc:AlternateContent ${MC}><mc:Choice Requires="a14">${tbl}</mc:Choice></mc:AlternateContent>`) }]))
    assert.ok(result.markdown.includes("$J=−D\\frac{dC}{dx}$"), result.markdown)
  })
})

/** 구역 목록(p14:sectionLst) — 슬라이드 id 는 createPptx 가 매기는 256 + 발표 순서 */
function sections(list: Array<{ name: string; ids: number[] }>): string {
  const body = list.map((s, i) => `<p14:section name="${s.name}" id="{00000000-0000-0000-0000-00000000000${i}}"><p14:sldIdLst>`
    + s.ids.map(id => `<p14:sldId id="${id}"/>`).join("") + `</p14:sldIdLst></p14:section>`).join("")
  return `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}">`
    + `<p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">${body}</p14:sectionLst></p:ext></p:extLst>`
}

describe("PPTX 구역(섹션)", () => {
  const three = [
    { xml: slide(sp("ctrTitle", para("세포생물학"))) },
    { xml: slide(sp("title", para("1강 세포막"))) },
    { xml: slide(sp("title", para("2강 세포골격"))) },
  ]
  /** 슬라이드 사이는 빈 줄이 둘이라 줄바꿈을 하나로 모아 비교한다 */
  const lines = (md: string) => md.replace(/\n+/g, "\n")

  it("구역 이름을 그 구역 첫 슬라이드 앞에 1단 제목으로 낸다", async () => {
    const buffer = await createPptx(three, { presExtra: sections([{ name: "표지", ids: [256] }, { name: "1부 세포", ids: [257, 258] }]) })
    const result = await parsePptx(buffer)
    assert.ok(lines(result.markdown).includes("# 표지\n# 세포생물학\n# 1부 세포\n## 1강 세포막\n## 2강 세포골격"), result.markdown)
    assert.deepEqual(result.outline, [
      { level: 1, text: "표지", pageNumber: 1 },
      { level: 1, text: "세포생물학", pageNumber: 1 },
      { level: 1, text: "1부 세포", pageNumber: 2 },
      { level: 2, text: "1강 세포막", pageNumber: 2 },
      { level: 2, text: "2강 세포골격", pageNumber: 3 },
    ])
  })

  it("구역 첫 슬라이드가 쪽 범위 밖이거나 숨겨졌으면 그 구역에서 처음 나오는 슬라이드 앞에 낸다", async () => {
    const extra = sections([{ name: "1부 세포", ids: [256, 257] }, { name: "2부 조직", ids: [258, 259] }])
    const four = [...three.slice(0, 2), { xml: slide(sp("title", para("숨긴 장")), ` show="0"`) }, { xml: slide(sp("title", para("3강 상피"))) }]
    const result = await parsePptx(await createPptx(four, { presExtra: extra }), { pages: "2-4" })
    assert.ok(lines(result.markdown).includes("# 1부 세포\n## 1강 세포막\n# 2부 조직\n## 3강 상피"), result.markdown)
    assert.ok(!result.markdown.includes("세포생물학"))
  })

  it("슬라이드 없는 구역·이름 없는 구역·없는 슬라이드 id 는 건너뛰고, 구역 이름의 $ 는 글자로 둔다", async () => {
    const extra = sections([
      { name: "빈 구역", ids: [] },
      { name: "", ids: [256] },
      { name: "예산 $10", ids: [999, 257] },
      { name: "2부", ids: [258] },
    ])
    const result = await parsePptx(await createPptx(three, { presExtra: extra }))
    assert.ok(!result.markdown.includes("빈 구역"))
    assert.ok(lines(result.markdown).startsWith("# 세포생물학\n# 예산 \\$10\n## 1강 세포막\n# 2부\n## 2강 세포골격"), result.markdown)
  })

  it("슬라이드가 든 구역이 하나뿐이면 구역이 없는 파일과 같다 — 구역을 처음 더할 때 붙는 기본 구역 하나는 슬라이드를 나누지 않는다", async () => {
    const plain = (await parsePptx(await createPptx(three))).markdown
    const one = sections([{ name: "기본 구역", ids: [256, 257, 258] }])
    assert.equal((await parsePptx(await createPptx(three, { presExtra: one }))).markdown, plain)
    // 빈 구역·없는 슬라이드만 적힌 구역은 세지 않는다
    const withEmpty = sections([{ name: "기본 구역", ids: [256, 257, 258] }, { name: "빈 구역", ids: [] }, { name: "유령", ids: [999] }])
    assert.equal((await parsePptx(await createPptx(three, { presExtra: withEmpty }))).markdown, plain)
  })

  it("구역이 없으면 종전과 같다", async () => {
    const result = await parsePptx(await createPptx(three))
    assert.ok(lines(result.markdown).startsWith("# 세포생물학\n## 1강 세포막"), result.markdown)
  })
})

describe("PPTX 그림 대체 텍스트(imageAlt)", () => {
  /** 설명(p:cNvPr@descr)을 단 그림 한 장짜리 슬라이드 */
  const picSlide = (descr: string | null): SlideSpec => ({
    xml: slide(`<p:pic><p:nvPicPr><p:cNvPr id="3" name="p"${descr === null ? "" : ` descr="${descr}"`}/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>`
      + `<p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill><p:spPr/></p:pic>`),
    rels: `<Relationship Id="rIdImg" Type="${REL}/image" Target="../media/image1.png"/>`,
  })
  const deck = (...descrs: Array<string | null>) => createPptx(descrs.map(picSlide), { files: { "ppt/media/image1.png": PNG } })
  const altsOf = (blocks: { type: string; alt?: string }[]) => blocks.filter(b => b.type === "image").map(b => b.alt)

  it("기본(끔)은 설명을 읽지 않아 출력이 종전과 같다", async () => {
    const result = await parsePptx(await deck("인지질 이중층 그림"))
    assert.deepEqual(altsOf(result.blocks), [undefined])
    assert.ok(!result.markdown.includes("인지질"), result.markdown)
  })

  it("imageAlt 를 켜면 그림 블록 alt 와, 그림 다음 줄 *그림: 설명* 으로 낸다 — images:false 여도", async () => {
    const result = await parsePptx(await deck("인지질&#10;이중층   그림"), { imageAlt: true })
    assert.deepEqual(altsOf(result.blocks), ["인지질 이중층 그림"])
    assert.ok(result.markdown.includes("![image](image_001.png)\n*그림: 인지질 이중층 그림*"), result.markdown)
    const noBytes = await parsePptx(await deck("인지질 이중층 그림"), { imageAlt: true, images: false })
    assert.ok(noBytes.markdown.includes("![image](image_001.png)\n*그림: 인지질 이중층 그림*"), noBytes.markdown)
  })

  it("자동 생성 설명·경로·그림 파일 이름·프로그램이 매긴 개체 이름·사본 이름·홑자모·숫자만·문장 부호만 있는 설명은 켜도 내지 않는다", async () => {
    const result = await parsePptx(await deck(
      "실내, 사람이(가) 표시된 사진&#10;&#10;자동 생성된 설명",
      "A picture containing text&#10;&#10;Description automatically generated",
      "C:\\Users\\kim\\Desktop\\자료\\008 (4).png",
      "\\\\Server\\share\\표지배경(제조).jpg",
      "/Users/kim/Pictures/cover",
      "33.png",
      "Untitled-1 copy.PNG",
      "101",
      "   ",
      null,
      "EMB00001e6801ec",
      "DRW00000874bab0",
      "그림1",
      "Picture 2",
      "Untitled-4",
      "2총력 copy",
      "Untitled-2 copy2",
      "ㅁㄴ",
      "&quot;&quot;",
      "- · …",
    ), { imageAlt: true })
    assert.deepEqual(altsOf(result.blocks), Array(20).fill(undefined))
    assert.ok(!result.markdown.includes("*그림:"), result.markdown)
  })

  it("사람이 쓴 짧은 설명은 기본 이름·사본 이름과 비슷해도 낸다", async () => {
    const result = await parsePptx(await deck("그림 그리는 학생", "Copyright 2024", "광진구청 전경"), { imageAlt: true })
    assert.deepEqual(altsOf(result.blocks), ["그림 그리는 학생", "Copyright 2024", "광진구청 전경"])
  })

  it("기호로 쓴 설명(별점·화살표·이모지·저작권 표시)은 문장 부호만이 아니라 낸다", async () => {
    const result = await parsePptx(await deck("★★★☆☆", "→", "😀", "©"), { imageAlt: true })
    assert.deepEqual(altsOf(result.blocks), ["★★★☆☆", "→", "😀", "©"])
  })

  it("설명 안 마크다운 표지·$ 는 글자로 둔다", async () => {
    const result = await parsePptx(await deck("농도 *2배* $5"), { imageAlt: true })
    assert.deepEqual(altsOf(result.blocks), ["농도 *2배* \\$5"])
    assert.ok(result.markdown.includes("*그림: 농도 \\*2배\\* \\$5*"), result.markdown)
  })
})


describe("PPTX 읽는 순서(pptxOrder: \"position\", 슬라이드 위 위치)", () => {
  const U = 100000 // 칸 하나 = 0.1인치 남짓(EMU)
  const xfrm = ([x, y, w, h]: number[]) => `<a:xfrm><a:off x="${x * U}" y="${y * U}"/><a:ext cx="${w * U}" cy="${h * U}"/></a:xfrm>`
  /** 위치(xfrm)를 가진 도형 — type 은 sp() 와 같고, at 이 없으면 위치 없음 */
  const box = (text: string, at?: number[], type: string | null = null) => {
    const ph = type === null ? "" : type === "obj" ? `<p:ph idx="1"/>` : `<p:ph type="${type}"/>`
    return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${at ? xfrm(at) : ""}</p:spPr>`
      + `<p:txBody><a:bodyPr/>${para(text, { bu: "none" })}</p:txBody></p:sp>`
  }
  /** 읽은 블록 글 — 따로 주지 않으면 pptxOrder "position" 으로 읽는다 */
  const texts = async (buffer: ArrayBuffer, opts?: Record<string, unknown>) => {
    const r = await parse(buffer, { pptxOrder: "position", ...opts })
    assert.ok(r.success)
    if (!r.success) throw new Error("parse 실패")
    return r.blocks.map(b => b.type === "image" ? `[${b.text}]` : b.type === "table" ? "[표]" : b.text)
  }
  const one = (shapes: string, extra?: Partial<SlideSpec>, opts?: Parameters<typeof createPptx>[1]) => createPptx([{ xml: slide(shapes), ...extra }], opts)

  it("기본값(pptxOrder 생략)과 \"xml\" 은 슬라이드 XML 저장 순서 그대로", async () => {
    const buf = await one(box("아래", [10, 40, 80, 10]) + box("부서명", [5, 1, 30, 5]) + box("슬라이드 제목", [5, 8, 80, 10], "title") + box("위", [10, 20, 80, 10]))
    const stored = ["아래", "부서명", "슬라이드 제목", "위"]
    assert.deepEqual(await texts(buf, { pptxOrder: undefined }), stored)
    assert.deepEqual(await texts(buf, { pptxOrder: "xml" }), stored)
    assert.deepEqual(await texts(buf), ["슬라이드 제목", "부서명", "위", "아래"])
  })

  it("저장 순서가 아니라 위→아래로 — 아래 상자를 먼저 만들었어도 위 상자부터", async () => {
    const buf = await one(box("③ 아래쪽 상자", [10, 40, 80, 10]) + box("① 위쪽 상자", [10, 10, 80, 10]))
    assert.deepEqual(await texts(buf), ["① 위쪽 상자", "③ 아래쪽 상자"])
  })

  it("같은 줄은 왼→오른쪽, 한쪽이 길게 내려간 두 단은 단마다 위→아래", async () => {
    const row = await one(box("오른쪽", [50, 10, 40, 10]) + box("왼쪽", [5, 11, 40, 10]))
    assert.deepEqual(await texts(row), ["왼쪽", "오른쪽"])
    // 오른쪽 단 상자가 왼쪽 두 상자의 높이를 다 덮어 가로로 자를 수 없다 → 세로로 잘라 왼쪽 단부터
    const cols = await one(box("오른쪽 단", [50, 10, 40, 50]) + box("왼쪽 둘째", [5, 40, 40, 20]) + box("왼쪽 첫째", [5, 10, 40, 20]))
    assert.deepEqual(await texts(cols), ["왼쪽 첫째", "왼쪽 둘째", "오른쪽 단"])
  })

  it("줄·단이 다 맞는 격자는 만든 차례를 따른다 — 카드 세 장은 카드마다, 이름표·내용 줄은 줄마다", async () => {
    // 카드 세 장(번호·제목·설명이 줄마다 맞음)을 카드 하나씩 만들었다 → 카드마다 읽는다(줄마다 섞지 않는다)
    const cards = [0, 1, 2].flatMap(c => [
      box(`0${c + 1}`, [5 + c * 30, 20, 25, 5]), box(`카드${c + 1} 제목`, [5 + c * 30, 27, 25, 5]), box(`카드${c + 1} 설명`, [5 + c * 30, 34, 25, 15]),
    ])
    const cardBuf = await one(box("머리글", [5, 2, 90, 10]) + cards.join(""))
    assert.deepEqual(await texts(cardBuf), ["머리글", "01", "카드1 제목", "카드1 설명", "02", "카드2 제목", "카드2 설명", "03", "카드3 제목", "카드3 설명"])
    // 이름표·내용 줄을 줄마다 만들었다 → 줄마다 읽는다(이름표만 몰아 읽지 않는다)
    const rows = ["목적", "기간", "예산"].flatMap((k, r) => [box(k, [5, 10 + r * 15, 15, 10]), box(`${k} 내용`, [30, 10 + r * 15, 60, 10])])
    assert.deepEqual(await texts(await one(rows.join(""))), ["목적", "목적 내용", "기간", "기간 내용", "예산", "예산 내용"])
    // 같은 카드 격자라도 둘째 카드를 먼저 만들었으면 위치대로(왼쪽 카드부터) — 카드 안 순서는 지킨다
    const swapped = await one(box("머리글", [5, 2, 90, 10]) + [...cards.slice(3, 6), ...cards.slice(0, 3), ...cards.slice(6)].join(""))
    assert.deepEqual(await texts(swapped), ["머리글", "01", "카드1 제목", "카드1 설명", "02", "카드2 제목", "카드2 설명", "03", "카드3 제목", "카드3 설명"])
  })

  it("제목 개체 틀은 위치와 상관없이 맨 앞", async () => {
    const buf = await one(box("부서명", [5, 1, 30, 5]) + box("본문", [5, 30, 80, 20], "body") + box("슬라이드 제목", [5, 8, 80, 10], "title"))
    assert.deepEqual(await texts(buf), ["슬라이드 제목", "부서명", "본문"])
  })

  it("위치가 없는 개체 틀은 레이아웃(idx·형식)에서, 레이아웃에도 없으면 마스터에서 물려받는다", async () => {
    const S = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}"`
    const tree = (shapes: string) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`
    const phAt = (ph: string, at: number[]) => `<p:sp><p:nvSpPr><p:cNvPr id="3" name="ph"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${xfrm(at)}</p:spPr></p:sp>`
    const rels = (x: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${x}</Relationships>`
    const files = {
      // 레이아웃: idx 1 개체 틀은 위쪽(y 20). idx 2 는 없다
      "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout ${S}>${tree(phAt(`<p:ph type="body" idx="1"/>`, [5, 20, 80, 10]))}</p:sldLayout>`,
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels(`<Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/>`),
      // 마스터: 본문 개체 틀은 아래쪽(y 60)
      "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster ${S}>${tree(phAt(`<p:ph type="title"/>`, [5, 2, 80, 8]) + phAt(`<p:ph type="body" idx="1"/>`, [5, 60, 80, 20]))}</p:sldMaster>`,
    }
    const ph = (idx: number, text: string) => `<p:sp><p:nvSpPr><p:cNvPr id="4" name="ph"/><p:cNvSpPr/><p:nvPr><p:ph idx="${idx}"/></p:nvPr></p:nvSpPr><p:spPr/>`
      + `<p:txBody><a:bodyPr/>${para(text, { bu: "none" })}</p:txBody></p:sp>`
    const buf = await one(
      ph(2, "마스터 본문 자리(y 60)") + box("글상자(y 40)", [5, 40, 80, 10]) + ph(1, "레이아웃 자리(y 20)"),
      { rels: `<Relationship Id="rIdL" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` },
      { files },
    )
    assert.deepEqual(await texts(buf), ["레이아웃 자리(y 20)", "글상자(y 40)", "마스터 본문 자리(y 60)"])
  })

  it("그룹은 한 덩어리로 자리를 정하고, 안은 그룹 좌표로 다시 정한다 — 밖의 도형이 그룹 사이에 끼지 않는다", async () => {
    const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
      + `<p:grpSpPr><a:xfrm><a:off x="${5 * U}" y="${10 * U}"/><a:ext cx="${40 * U}" cy="${50 * U}"/><a:chOff x="0" y="0"/><a:chExt cx="${40 * U}" cy="${50 * U}"/></a:xfrm></p:grpSpPr>`
      + box("그룹 아래", [0, 40, 40, 10]) + box("그룹 위", [0, 0, 40, 10]) + `</p:grpSp>`
    const buf = await one(box("오른쪽 가운데", [50, 30, 40, 10]) + group)
    assert.deepEqual(await texts(buf), ["그룹 위", "그룹 아래", "오른쪽 가운데"])
  })

  it("표·그림도 위치로 놓고, 그림 파일 번호는 읽는 순서를 따른다", async () => {
    const pic = (id: string, at: number[]) => `<p:pic><p:nvPicPr><p:cNvPr id="3" name="p"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/></p:blipFill><p:spPr>${xfrm(at)}</p:spPr></p:pic>`
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>`
      + `<p:xfrm><a:off x="${5 * U}" y="${60 * U}"/><a:ext cx="${80 * U}" cy="${10 * U}"/></p:xfrm>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1"/></a:tblGrid>`
      + `<a:tr h="1"><a:tc><a:txBody><a:bodyPr/>${para("칸")}</a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    const buf = await one(
      table + pic("rIdB", [5, 40, 30, 10]) + pic("rIdA", [5, 25, 30, 10]) + box("글", [5, 10, 80, 10]),
      { rels: `<Relationship Id="rIdA" Type="${REL}/image" Target="../media/a.png"/><Relationship Id="rIdB" Type="${REL}/image" Target="../media/b.png"/>` },
      { files: { "ppt/media/a.png": PNG, "ppt/media/b.png": PNG } },
    )
    assert.deepEqual(await texts(buf), ["글", "[image_001.png]", "[image_002.png]", "[표]"])
    const r = await parse(buf, { pptxOrder: "position" })
    assert.ok(r.success && r.images?.[0].source?.endsWith("a.png"), "위쪽 그림(a.png)이 image_001")
  })

  it("글 없는 도형(배경 사각형·선)은 순서를 정할 때 빼서 자르기를 막지 않는다", async () => {
    const bg = `<p:sp><p:nvSpPr><p:cNvPr id="6" name="bg"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm([0, 0, 100, 75])}</p:spPr></p:sp>`
    const buf = await one(bg + box("아래", [10, 40, 80, 10]) + box("위", [10, 10, 80, 10]))
    assert.deepEqual(await texts(buf), ["위", "아래"])
  })

  it("가로로도 세로로도 자를 수 없게 겹치면 그 도형들은 저장 순서", async () => {
    // 둘이 가로·세로 모두 절반씩 겹친다 — 위치만으로 앞뒤를 정하지 않는다
    const buf = await one(box("나중 자리", [30, 30, 40, 40]) + box("앞 자리", [10, 10, 40, 40]))
    assert.deepEqual(await texts(buf), ["나중 자리", "앞 자리"])
  })

  it("위치를 모르는 도형이 하나라도 있으면 그 겹(슬라이드·그룹)은 저장 순서", async () => {
    const buf = await one(box("아래", [10, 40, 80, 10]) + box("위치 없음") + box("위", [10, 10, 80, 10]))
    assert.deepEqual(await texts(buf), ["아래", "위치 없음", "위"])
  })

  it("layoutTables: \"keep\"(원본 표 구조)이면 저장 순서", async () => {
    const buf = await one(box("아래", [10, 40, 80, 10]) + box("위", [10, 10, 80, 10]))
    assert.deepEqual(await texts(buf, { layoutTables: "keep" }), ["아래", "위"])
  })

  it("문서의 자르기 예산을 다 쓰면 남은 묶음은 저장 순서: 도형 400개 그룹을 겹겹이 둔 파일이 자르기로 시간을 끌지 않는다", async () => {
    // 저장 순서와 거꾸로 놓인 계단은 한 번에 하나씩만 잘려 비용이 도형 수의 세제곱이다
    const N = 400, G = 12
    const group = (g: number) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${100 + g}" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
      + `<p:grpSpPr>${xfrm([0, g * 2, 1, 1])}</p:grpSpPr>`
      + Array.from({ length: N }, (_, i) => box(`g${g}-${i}`, [N - i, N - i, 1, 1])).join("") + `</p:grpSp>`
    const got = await texts(await one(Array.from({ length: G }, (_, g) => group(g)).join("")))
    const stored = (g: number) => Array.from({ length: N }, (_, i) => `g${g}-${i}`)
    assert.equal(got.length, N * G)
    assert.deepEqual(got.slice(0, N), stored(0).reverse(), "첫 그룹은 위치대로")
    assert.deepEqual(got.slice(-N), stored(G - 1), "예산이 다한 뒤 그룹은 저장 순서")
  })
})

describe("PPTX 글머리표 물려받기(도형 a:lstStyle → 레이아웃 → 마스터 개체 틀 → 마스터 p:bodyStyle)", () => {
  const S = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}"`
  const tree = (shapes: string) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`
  const rels = (x: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${x}</Relationships>`
  /** 수준별 글머리: "none" | "char" | 번호 체계 이름(arabicPeriod 등) */
  const bu = (b: string) => b === "none" ? "<a:buNone/>" : b === "char" ? `<a:buChar char="•"/>` : `<a:buAutoNum type="${b}"/>`
  const levels = (tag: string, list: string[]) => `<${tag}>${list.map((b, i) => `<a:lvl${i + 1}pPr>${bu(b)}</a:lvl${i + 1}pPr>`).join("")}</${tag}>`
  /** 개체 틀 도형: lst 가 있으면 txBody 에 a:lstStyle */
  const phShape = (ph: string, paras = "", lst?: string[]) => `<p:sp><p:nvSpPr><p:cNvPr id="3" name="ph"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr/>`
    + `<p:txBody><a:bodyPr/>${lst ? levels("a:lstStyle", lst) : ""}${paras}</p:txBody></p:sp>`
  /** 글머리를 적지 않은 문단(a:pPr 에 lvl 만) */
  const plain = (text: string, lvl = 0) => para(text, { lvl })
  /** 레이아웃 1개·마스터 1개를 쓰는 슬라이드 */
  const deck = (shapes: string, o: { layout?: string; master?: string; bodyStyle?: string[] }) => createPptx(
    [{ xml: slide(shapes), rels: `<Relationship Id="rIdL" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` }],
    { files: {
      "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout ${S}>${tree(o.layout ?? "")}</p:sldLayout>`,
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels(`<Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/>`),
      "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster ${S}>${tree(o.master ?? "")}`
        + `<p:txStyles><p:titleStyle><a:lvl1pPr><a:buNone/></a:lvl1pPr></p:titleStyle>${o.bodyStyle ? levels("p:bodyStyle", o.bodyStyle) : ""}<p:otherStyle/></p:txStyles></p:sldMaster>`,
    } },
  )
  const read = async (buf: ArrayBuffer) => {
    const r = await parse(buf)
    assert.ok(r.success)
    if (!r.success) throw new Error("parse 실패")
    const all = r.blocks.flatMap(b => [b, ...(b.children ?? [])])
    const kind = (text: string) => {
      const b = all.find(x => x.text === text)
      return !b ? "없음" : b.type === "list" ? (b.listType === "ordered" ? `번호 ${b.listMarker ?? ""}`.trim() : "글머리") : b.type
    }
    return { r, kind }
  }

  it("마스터 p:bodyStyle 이 1수준 buNone 이면 본문 개체 틀 문단은 목록이 아니라 문단, 2수준 buChar 는 목록", async () => {
    const { kind, r } = await read(await deck(
      phShape(`<p:ph type="body" idx="1"/>`, plain("개요 문장") + plain("세부 항목", 1)),
      { bodyStyle: ["none", "char"] },
    ))
    assert.equal(kind("개요 문장"), "paragraph", r.markdown)
    assert.equal(kind("세부 항목"), "글머리", r.markdown)
  })

  it("레이아웃 개체 틀(idx 로 찾음)의 a:lstStyle 이 마스터 p:bodyStyle 을 덮는다: 번호 체계까지", async () => {
    const { kind, r } = await read(await deck(
      phShape(`<p:ph idx="1"/>`, plain("첫째 안건") + plain("둘째 안건")),
      { layout: phShape(`<p:ph type="body" idx="1"/>`, "", ["alphaLcParenR"]), bodyStyle: ["none"] },
    ))
    assert.equal(kind("첫째 안건"), "번호 a)", r.markdown)
    assert.equal(kind("둘째 안건"), "번호 b)", r.markdown)
  })

  it("마스터 개체 틀의 a:lstStyle 은 레이아웃에 없을 때 쓰고, 도형 자신의 a:lstStyle 이 그 모두를 덮는다", async () => {
    const master = phShape(`<p:ph type="body" idx="1"/>`, "", ["none"])
    const fromMaster = await read(await deck(phShape(`<p:ph type="body" idx="1"/>`, plain("마스터 따름")), { master, bodyStyle: ["char"] }))
    assert.equal(fromMaster.kind("마스터 따름"), "paragraph", fromMaster.r.markdown)
    const own = await read(await deck(phShape(`<p:ph type="body" idx="1"/>`, plain("도형 따름"), ["char"]), { master, bodyStyle: ["none"] }))
    assert.equal(own.kind("도형 따름"), "글머리", own.r.markdown)
  })

  it("문단에 직접 적은 글머리표가 언제나 먼저다", async () => {
    const { kind, r } = await read(await deck(
      phShape(`<p:ph type="body" idx="1"/>`, para("직접 끔", { bu: "none" }) + para("직접 켬", { bu: "char" }), ["arabicPeriod"]),
      { bodyStyle: ["none"] },
    ))
    assert.equal(kind("직접 끔"), "paragraph", r.markdown)
    assert.equal(kind("직접 켬"), "글머리", r.markdown)
  })

  it("부제 개체 틀도 같은 사슬을 따른다: 레이아웃이 buNone 이면 문단, 레이아웃이 비워 두면 마스터 본문 글머리", async () => {
    const off = await read(await deck(phShape(`<p:ph type="subTitle" idx="1"/>`, plain("부제 문장")),
      { layout: phShape(`<p:ph type="subTitle" idx="1"/>`, "", ["none"]), bodyStyle: ["char"] }))
    assert.equal(off.kind("부제 문장"), "paragraph", off.r.markdown)
    const on = await read(await deck(phShape(`<p:ph type="subTitle" idx="1"/>`, plain("부제 문장")), { bodyStyle: ["char"] }))
    assert.equal(on.kind("부제 문장"), "글머리", on.r.markdown)
  })

  it("글상자는 자기 a:lstStyle 에 적은 글머리만 따르고 마스터 본문 글머리는 물려받지 않는다", async () => {
    const box = (text: string, lst?: string[]) => `<p:sp><p:nvSpPr><p:cNvPr id="5" name="t"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr/>`
      + `<p:txBody><a:bodyPr/>${lst ? levels("a:lstStyle", lst) : ""}${plain(text)}</p:txBody></p:sp>`
    const { kind, r } = await read(await deck(box("그냥 글상자") + box("글머리 글상자", ["char"]), { bodyStyle: ["char"] }))
    assert.equal(kind("그냥 글상자"), "paragraph", r.markdown)
    assert.equal(kind("글머리 글상자"), "글머리", r.markdown)
  })

  it("레이아웃·마스터에 글머리 정보가 없으면 종전과 같다: 본문 개체 틀은 글머리, 부제는 문단", async () => {
    const { kind, r } = await read(await deck(
      phShape(`<p:ph type="body" idx="1"/>`, plain("본문 문장")) + phShape(`<p:ph type="subTitle" idx="2"/>`, plain("부제 문장")),
      {},
    ))
    assert.equal(kind("본문 문장"), "글머리", r.markdown)
    assert.equal(kind("부제 문장"), "paragraph", r.markdown)
  })
})
