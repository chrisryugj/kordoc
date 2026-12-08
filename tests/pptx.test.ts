/**
 * PPTX 파서 단위 테스트
 *
 * jszip으로 합성 PPTX 파일 생성 → 파싱 검증
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, parsePptx } from "../src/index.js"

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

  it("자동 생성 설명·경로·그림 파일 이름·프로그램이 매긴 개체 이름·사본 이름·홑자모·숫자만 있는 설명은 켜도 내지 않는다", async () => {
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
    ), { imageAlt: true })
    assert.deepEqual(altsOf(result.blocks), Array(18).fill(undefined))
    assert.ok(!result.markdown.includes("*그림:"), result.markdown)
  })

  it("사람이 쓴 짧은 설명은 기본 이름·사본 이름과 비슷해도 낸다", async () => {
    const result = await parsePptx(await deck("그림 그리는 학생", "Copyright 2024", "광진구청 전경"), { imageAlt: true })
    assert.deepEqual(altsOf(result.blocks), ["그림 그리는 학생", "Copyright 2024", "광진구청 전경"])
  })

  it("설명 안 마크다운 표지·$ 는 글자로 둔다", async () => {
    const result = await parsePptx(await deck("농도 *2배* $5"), { imageAlt: true })
    assert.deepEqual(altsOf(result.blocks), ["농도 *2배* \\$5"])
    assert.ok(result.markdown.includes("*그림: 농도 \\*2배\\* \\$5*"), result.markdown)
  })
})

