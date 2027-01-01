/**
 * DOCX 파서 단위 테스트
 *
 * jszip으로 합성 DOCX 파일 생성 → 파싱 검증
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, detectZipFormat } from "../src/index.js"
import { parseDocxDocument } from "../src/docx/parser.js"

/** 최소 DOCX 파일 생성 */
async function createDocx(bodyXml: string, opts?: {
  styles?: string
  numbering?: string
  footnotes?: string
  /** word/_rels/document.xml.rels 안에 넣을 <Relationship> 항목들 */
  relationships?: string
  /** ZIP에 추가할 부가 파일 (예: word/media/image1.png) */
  files?: Record<string, string | Uint8Array>
}): Promise<ArrayBuffer> {
  const zip = new JSZip()

  // [Content_Types].xml
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`)

  // _rels/.rels
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`)

  // word/document.xml
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>${bodyXml}</w:body>
</w:document>`)

  // word/_rels/document.xml.rels
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${opts?.relationships ?? ""}
</Relationships>`)

  if (opts?.styles) zip.file("word/styles.xml", opts.styles)
  if (opts?.numbering) zip.file("word/numbering.xml", opts.numbering)
  if (opts?.footnotes) zip.file("word/footnotes.xml", opts.footnotes)
  if (opts?.files) {
    for (const [path, data] of Object.entries(opts.files)) zip.file(path, data)
  }

  return await zip.generateAsync({ type: "arraybuffer" })
}

describe("DOCX 파서", () => {
  it("기본 단락 파싱", async () => {
    const buffer = await createDocx(`
      <w:p><w:r><w:t>안녕하세요 DOCX 테스트입니다.</w:t></w:r></w:p>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.fileType, "docx")
    assert.ok(result.markdown.includes("안녕하세요 DOCX 테스트입니다."))
  })

  it("여러 단락 파싱", async () => {
    const buffer = await createDocx(`
      <w:p><w:r><w:t>첫 번째 문단</w:t></w:r></w:p>
      <w:p><w:r><w:t>두 번째 문단</w:t></w:r></w:p>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("첫 번째 문단"))
    assert.ok(result.markdown.includes("두 번째 문단"))
  })

  it("헤딩 스타일 감지 (outlineLvl)", async () => {
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:pPr><w:outlineLvl w:val="1"/></w:pPr>
  </w:style>
</w:styles>`

    const buffer = await createDocx(`
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>제1장 총칙</w:t></w:r></w:p>
      <w:p><w:r><w:t>본문 텍스트</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>제1절 목적</w:t></w:r></w:p>
    `, { styles })

    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("# 제1장 총칙"))
    assert.ok(result.markdown.includes("## 제1절 목적"))
    assert.ok(result.outline && result.outline.length >= 2)
  })

  it("문단에 직접 건 개요 수준(outlineLvl): 스타일 수준이 없는 문단은 제목, 본문 수준(9)은 제목 스타일이어도 본문", async () => {
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
  </w:style>
</w:styles>`

    const buffer = await createDocx(`
      <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>1. 추진 배경</w:t></w:r></w:p>
      <w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>가. 현황</w:t></w:r></w:p>
      <w:p><w:r><w:t>본문 텍스트</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/><w:outlineLvl w:val="9"/></w:pPr><w:r><w:t>제목 모양 본문</w:t></w:r></w:p>
    `, { styles })

    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("# 1. 추진 배경"), result.markdown)
    assert.ok(result.markdown.includes("## 가. 현황"), result.markdown)
    assert.ok(!result.markdown.includes("# 제목 모양 본문"), result.markdown)
    assert.deepEqual(result.outline?.map(o => o.text), ["1. 추진 배경", "가. 현황"])
  })

  it("스타일이 제목 수준을 주는 문단은 직접 개요 수준 0 이 걸려도 스타일 수준을 지킨다 (위계 보존)", async () => {
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="A1"><w:name w:val="annex 1"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="A11"><w:name w:val="annex 1.1"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
</w:styles>`
    const buffer = await createDocx(`
      <w:p><w:pPr><w:pStyle w:val="A1"/><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>A.5 약정적 정의</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="A11"/><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>A.5.1 약정적 정의 사용</w:t></w:r></w:p>
    `, { styles })
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("## A.5 약정적 정의"), result.markdown)
    assert.ok(result.markdown.includes("### A.5.1 약정적 정의 사용"), result.markdown)
  })

  it("변경 추적 이동의 새 자리(w:moveTo)와 사용자 XML(w:customXml) 안의 글을 낸다 — 옛 자리(w:moveFrom)는 내지 않는다", async () => {
    const buffer = await createDocx(`
      <w:p><w:r><w:t>앞 </w:t></w:r><w:customXml w:element="name"><w:r><w:t>홍길동</w:t></w:r></w:customXml><w:r><w:t> 뒤</w:t></w:r></w:p>
      <w:customXml w:element="section"><w:p><w:r><w:t>사용자 XML 문단</w:t></w:r></w:p></w:customXml>
      <w:p><w:moveFrom w:id="1" w:author="a"><w:r><w:t>옮기기 전 자리</w:t></w:r></w:moveFrom><w:r><w:t>남는 글</w:t></w:r></w:p>
      <w:p><w:moveTo w:id="2" w:author="a"><w:r><w:t>옮긴 자리</w:t></w:r></w:moveTo><w:r><w:t> 다음</w:t></w:r></w:p>
      <w:tbl><w:customXml w:element="row"><w:tr><w:tc><w:p><w:r><w:t>사용자 XML 행</w:t></w:r></w:p></w:tc></w:tr></w:customXml></w:tbl>
    `)

    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("앞 홍길동 뒤"), result.markdown)
    assert.ok(result.markdown.includes("사용자 XML 문단"), result.markdown)
    assert.ok(result.markdown.includes("옮긴 자리 다음"), result.markdown)
    assert.ok(result.markdown.includes("사용자 XML 행"), result.markdown)
    assert.ok(result.markdown.includes("남는 글"), result.markdown)
    assert.ok(!result.markdown.includes("옮기기 전 자리"), result.markdown)
  })

  it("하이퍼링크·단순 필드 안의 옮기기 전 자리(w:moveFrom)·윗주 글(w:rt)은 링크 글에 섞지 않는다", async () => {
    const buffer = await createDocx(`
      <w:p><w:hyperlink r:id="rIdLink"><w:moveFrom w:id="1" w:author="a"><w:r><w:t>옮기기 전 자리</w:t></w:r></w:moveFrom><w:moveTo w:id="2" w:author="a"><w:r><w:t>옮긴 자리</w:t></w:r></w:moveTo><w:r><w:t> 링크</w:t></w:r></w:hyperlink></w:p>
      <w:p><w:fldSimple w:instr=" REF bm1 \\h "><w:moveFrom w:id="4" w:author="a"><w:r><w:t>옛 참조</w:t></w:r></w:moveFrom><w:r><w:t>참조 글</w:t></w:r></w:fldSimple></w:p>
      <w:p><w:hyperlink r:id="rIdLink"><w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>かんじ</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>漢字</w:t></w:r></w:rubyBase></w:ruby></w:r></w:hyperlink></w:p>
    `, { relationships: `<Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>` })

    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("[옮긴 자리 링크](https://example.com)"), result.markdown)
    assert.ok(result.markdown.includes("참조 글"), result.markdown)
    assert.ok(result.markdown.includes("[漢字](https://example.com)"), result.markdown)
    assert.ok(!result.markdown.includes("옮기기 전 자리"), result.markdown)
    assert.ok(!result.markdown.includes("옛 참조"), result.markdown)
    assert.ok(!result.markdown.includes("かんじ"), result.markdown)
  })

  it("줄 나눔 없는 하이픈(w:noBreakHyphen)은 \"-\" 로, 선택 하이픈(w:softHyphen)은 내지 않는다", async () => {
    const buffer = await createDocx(`
      <w:p><w:r><w:t>문의 02</w:t><w:noBreakHyphen/><w:t>1234</w:t><w:noBreakHyphen/><w:t>5678</w:t></w:r></w:p>
      <w:p><w:r><w:t>COVID</w:t></w:r><w:r><w:noBreakHyphen/></w:r><w:r><w:t>19 대응</w:t><w:softHyphen/><w:t>계획</w:t></w:r></w:p>
    `)

    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("문의 02-1234-5678"), result.markdown)
    assert.ok(result.markdown.includes("COVID-19 대응계획"), result.markdown)
  })

  it("위치 탭(w:ptab)은 tab 처럼 공백 — 앞뒤 글이 붙지 않는다", async () => {
    const ptab = (alignment: string): string =>
      `<w:r><w:ptab w:relativeTo="margin" w:alignment="${alignment}" w:leader="none"/></w:r>`
    const buffer = await createDocx(`
      <w:p><w:r><w:t>기획조정실</w:t></w:r>${ptab("center")}<w:r><w:t>대외비</w:t></w:r>${ptab("right")}<w:r><w:t>2026. 12. 7.</w:t></w:r></w:p>
    `)

    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("기획조정실 대외비 2026. 12. 7."), result.markdown)
  })

  it("숨긴 글(w:vanish)은 내지 않고 경고를 낸다 — w:val=\"0\" 은 보이는 글", async () => {
    const hidden = (t: string, val = ""): string => `<w:r><w:rPr><w:vanish${val ? ` w:val="${val}"` : ""}/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`
    const buffer = await createDocx(`
      <w:p><w:r><w:t xml:space="preserve">보이는 글 </w:t></w:r>${hidden("작성 요령: 이 칸은 지우세요 ")}<w:r><w:t>다음 글</w:t></w:r></w:p>
      <w:p>${hidden("문단 전체가 숨긴 글")}</w:p>
      <w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:t xml:space="preserve">표지만 숨긴 문단 </w:t></w:r>${hidden("다시 보임", "0")}</w:p>
    `)

    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("보이는 글 다음 글"), result.markdown)
    assert.ok(!result.markdown.includes("작성 요령"), result.markdown)
    assert.ok(!result.markdown.includes("문단 전체가 숨긴 글"), result.markdown)
    assert.ok(result.markdown.includes("표지만 숨긴 문단 다시 보임"), result.markdown)
    assert.equal(result.warnings?.filter(w => w.code === "HIDDEN_TEXT_FILTERED").length, 1, JSON.stringify(result.warnings))
  })

  it("숨긴 글이 없으면 숨김 경고도 없다 — 문단 표지만 숨긴 문서", async () => {
    const buffer = await createDocx(`<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:t>보이는 글</w:t></w:r></w:p>`)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("보이는 글"), result.markdown)
    assert.ok(!result.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED"), JSON.stringify(result.warnings))
  })

  it("윗주(w:ruby)는 본 글을 내고 위에 단 글은 내지 않는다", async () => {
    const ruby = (rt: string, base: string): string =>
      `<w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>${rt}</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>${base}</w:t></w:r></w:rubyBase></w:ruby></w:r>`
    const buffer = await createDocx(`
      <w:p><w:r><w:t>회의 </w:t></w:r>${ruby("かん", "漢")}<w:r><w:t>字 표기와 </w:t></w:r>${ruby("한자", "漢字")}<w:r><w:t> 병기</w:t></w:r></w:p>
    `)

    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("회의 漢字 표기와 漢字 병기"), result.markdown)
    assert.ok(!result.markdown.includes("かん"), result.markdown)
  })

  it("테이블 파싱", async () => {
    const buffer = await createDocx(`
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>이름</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>나이</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>홍길동</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>30</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("이름"))
    assert.ok(result.markdown.includes("홍길동"))
    assert.ok(result.markdown.includes("|"))
  })

  it("머리 행 반복(w:tblHeader) 행의 칸은 머리 칸이다", async () => {
    // 셋째 행은 표시를 껐고, 넷째 행은 첫 행부터 이어지지 않아 Word 가 되풀이하지 않는다
    const row = (cells: string[], trPr = ""): string =>
      `<w:tr>${trPr}${cells.map(text => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`
    const repeat = "<w:trPr><w:tblHeader/></w:trPr>"
    const buffer = await createDocx(`<w:tbl>
      ${row(["구분", "값"], repeat)}
      ${row(["단위", "원"], repeat)}
      ${row(["가", "1"], '<w:trPr><w:tblHeader w:val="0"/></w:trPr>')}
      ${row(["나", "2"], repeat)}
    </w:tbl>`)
    const result = await parse(buffer, { tableFormat: "gfm" })
    assert.equal(result.success, true)
    if (!result.success) return
    const table = result.blocks.find(b => b.type === "table")!.table!
    assert.deepEqual(table.cells.map(cells => cells.map(cell => !!cell.isHeader)), [[true, true], [true, true], [false, false], [false, false]])
    assert.ok(result.markdown.includes('<!-- <table id="t1" header_rows="2" /> -->\n| 구분 | 값 |'), result.markdown)
  })

  it("머리 행의 칸이 다음 행까지 세로 병합돼도 표시한 행만 머리 행이다", async () => {
    const tc = (text: string, pr = ""): string => `<w:tc>${pr ? `<w:tcPr>${pr}</w:tcPr>` : ""}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
    const buffer = await createDocx(`<w:tbl>
      <w:tr><w:trPr><w:tblHeader/></w:trPr>${tc("구분", '<w:vMerge w:val="restart"/>')}${tc("값")}</w:tr>
      <w:tr>${tc("", "<w:vMerge/>")}${tc("1")}</w:tr>
      <w:tr>${tc("나")}${tc("2")}</w:tr>
    </w:tbl>`)
    const result = await parse(buffer, { tableFormat: "gfm" })
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.markdown.includes("header_rows"), false, result.markdown)
  })

  it("테이블 셀 병합 (gridSpan)", async () => {
    const buffer = await createDocx(`
      <w:tbl>
        <w:tr>
          <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>병합됨</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("병합됨"))
  })

  it("테이블 gridBefore — 행 앞 스킵 그리드로 셀이 왼쪽으로 밀리지 않고 올바른 열 배치", async () => {
    // 자료손상 회귀: w:trPr/w:gridBefore 미처리 시 D가 A열로 무음 오배치되던 버그
    const buffer = await createDocx(`
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:trPr><w:gridBefore w:val="1"/></w:trPr>
          <w:tc><w:p><w:r><w:t>D</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>E</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const dataRow = result.markdown.split("\n").find(l => l.includes("D") && l.includes("E"))
    assert.ok(dataRow, `D·E 행을 찾지 못함: ${result.markdown}`)
    const cells = dataRow.split("|").map(s => s.trim())
    // "|  | D | E |" → ["", "", "D", "E", ""]. gridBefore=1이라 첫 열은 빔.
    assert.equal(cells[1], "", `첫 열은 비어야 함(gridBefore=1): ${dataRow}`)
    assert.equal(cells[2], "D", `D는 둘째 열이어야 함: ${dataRow}`)
    assert.equal(cells[3], "E", `E는 셋째 열이어야 함: ${dataRow}`)
  })

  it("hwp5-5: 음수 gridBefore(기형 docx)는 클램프돼 첫 셀이 소실되지 않는다", async () => {
    // 2fffadd 가 연 신규 경로: gridBefore 음수 → colAddr=-1 → 첫 셀이 무음 탈락하던 회귀
    const buffer = await createDocx(`
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:trPr><w:gridBefore w:val="-1"/></w:trPr>
          <w:tc><w:p><w:r><w:t>D</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>E</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.match(result.markdown, /D/, "음수 gridBefore 여도 첫 셀 D 가 보존돼야 함(col 0 클램프)")
  })

  it("볼드/이탤릭 스타일 추출", async () => {
    const buffer = await createDocx(`
      <w:p>
        <w:r><w:rPr><w:b/></w:rPr><w:t>굵은 텍스트</w:t></w:r>
        <w:r><w:rPr><w:i/></w:rPr><w:t>기울인 텍스트</w:t></w:r>
      </w:p>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("굵은 텍스트"))
    assert.ok(result.markdown.includes("기울인 텍스트"))
    // blocks에 스타일 정보 있는지 확인
    const styledBlock = result.blocks.find(b => b.style?.bold || b.style?.italic)
    assert.ok(styledBlock, "스타일 정보가 있어야 함")
  })

  it("w:b·w:i 의 w:val 이 0·false·off 면 굵게·기울임이 아니다", async () => {
    const run = (rPr: string, t: string): string => `<w:r><w:rPr>${rPr}</w:rPr><w:t>${t}</w:t></w:r>`
    const buffer = await createDocx(`
      <w:p>${run(`<w:b w:val="0"/><w:i w:val="false"/>`, "끈 서식")}</w:p>
      <w:p>${run(`<w:b w:val="off"/>`, "끈 굵게")}</w:p>
      <w:p>${run(`<w:b w:val="1"/>`, "켠 굵게")}</w:p>
      <w:p>${run(`<w:i w:val="true"/>`, "켠 기울임")}</w:p>
      <w:p>${run(`<w:b w:val="on"/>`, "on 굵게")}</w:p>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const styleOf = (t: string) => result.blocks.find(b => b.text === t)?.style
    assert.equal(styleOf("끈 서식"), undefined)
    assert.equal(styleOf("끈 굵게"), undefined)
    assert.equal(styleOf("켠 굵게")?.bold, true)
    assert.equal(styleOf("켠 기울임")?.italic, true)
    assert.equal(styleOf("on 굵게")?.bold, true)
  })

  it("포맷이 docx로 감지", async () => {
    const buffer = await createDocx(`<w:p><w:r><w:t>test</w:t></w:r></w:p>`)
    const format = await detectZipFormat(buffer)
    assert.equal(format, "docx")
  })

  it("메타데이터 추출", async () => {
    const buffer = await createDocx(`<w:p><w:r><w:t>test</w:t></w:r></w:p>`)
    const zip = await JSZip.loadAsync(buffer)
    zip.file("docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>보고서</dc:title>
  <dc:creator>김철수</dc:creator>
</cp:coreProperties>`)
    const newBuffer = await zip.generateAsync({ type: "arraybuffer" })
    const result = await parse(newBuffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.metadata?.title, "보고서")
    assert.equal(result.metadata?.author, "김철수")
  })

  it("빈 DOCX는 에러 없이 처리", async () => {
    const buffer = await createDocx("")
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.equal(result.markdown, "")
  })

  it("sdt(콘텐츠 컨트롤) 안의 인라인 run 텍스트 추출 — Google Docs 익스포트", async () => {
    // <w:p><w:sdt><w:sdtContent><w:r><w:t>...</w:t></w:r></w:sdtContent></w:sdt></w:p>
    const buffer = await createDocx(`
      <w:p><w:sdt><w:sdtPr><w:tag w:val="goog_rdk_6"/></w:sdtPr><w:sdtContent>
        <w:r><w:t>콘텐츠 컨트롤 안의 텍스트</w:t></w:r>
      </w:sdtContent></w:sdt></w:p>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("콘텐츠 컨트롤 안의 텍스트"), `markdown: ${result.markdown}`)
  })

  it("블록 sdt로 감싼 문단/표 추출", async () => {
    const buffer = await createDocx(`
      <w:sdt><w:sdtContent>
        <w:p><w:r><w:t>블록 컨트롤 문단</w:t></w:r></w:p>
      </w:sdtContent></w:sdt>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("블록 컨트롤 문단"), `markdown: ${result.markdown}`)
  })

  it("sdt 안의 표 셀 텍스트 추출", async () => {
    const buffer = await createDocx(`
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:sdt><w:sdtContent><w:r><w:t>성명</w:t></w:r></w:sdtContent></w:sdt></w:p></w:tc>
          <w:tc><w:p><w:sdt><w:sdtContent><w:r><w:t>홍길동</w:t></w:r></w:sdtContent></w:sdt></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("성명"), `markdown: ${result.markdown}`)
    assert.ok(result.markdown.includes("홍길동"), `markdown: ${result.markdown}`)
  })

  it("깨진 styles.xml — 고쳐 읽고 MALFORMED_XML 경고 + 본문 파싱 계속", async () => {
    const buffer = await createDocx(
      `<w:p><w:r><w:t>본문은 살아있다</w:t></w:r></w:p>`,
      { styles: `<w:styles xmlns:w="x"><w:style` },
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("본문은 살아있다"), "본문 파싱 계속")
    assert.ok(result.warnings?.some(w => w.code === "MALFORMED_XML" && w.message.includes("styles.xml")),
      `경고 목록: ${JSON.stringify(result.warnings)}`)
  })
})

describe("DOCX vMerge continue 셀 내용 보존 (리뷰 #18)", () => {
  it("위 셀이 있는 continue 셀 내용은 시작 셀로 합류한다", async () => {
    const buffer = await createDocx(`
      <w:tbl>
        <w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>고아내용</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("고아내용"), `continue 셀 내용 소실: ${result.markdown}`)
  })

  it("첫 행 고아 continue 셀은 일반 셀로 승격한다", async () => {
    const buffer = await createDocx(`
      <w:tbl>
        <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>첫행고아</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("첫행고아"), `고아 continue 셀 소실: ${result.markdown}`)
  })

  it("정상 병합(restart + 빈 continue)은 기존대로 rowSpan 흡수", async () => {
    const buffer = await createDocx(`
      <w:tbl>
        <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>병합시작</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p></w:p></w:tc><w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("병합시작"))
    assert.ok(result.markdown.includes('rowspan="2"'), `rowSpan 병합 깨짐: ${result.markdown}`)
  })
})

describe("DOCX 하이퍼링크 (손실 수정)", () => {
  const REL = (id: string, target: string) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}" TargetMode="External"/>`

  it("외부 하이퍼링크(w:hyperlink r:id) → [text](url)", async () => {
    const buffer = await createDocx(
      `<w:p><w:hyperlink r:id="rId100"><w:r><w:t>외부링크</w:t></w:r></w:hyperlink></w:p>`,
      { relationships: REL("rId100", "https://example.com/ext") },
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("[외부링크](https://example.com/ext)"), `markdown: ${result.markdown}`)
  })

  it("한 문단 안 하이퍼링크 여러 개 — 모두 보존(문단당 1개 붕괴 수정)", async () => {
    const buffer = await createDocx(
      `<w:p>
        <w:hyperlink r:id="rId100"><w:r><w:t>링크A</w:t></w:r></w:hyperlink>
        <w:r><w:t> 그리고 </w:t></w:r>
        <w:hyperlink r:id="rId101"><w:r><w:t>링크B</w:t></w:r></w:hyperlink>
      </w:p>`,
      { relationships: REL("rId100", "https://a.example") + REL("rId101", "https://b.example") },
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("[링크A](https://a.example)"), `링크A 손실: ${result.markdown}`)
    assert.ok(result.markdown.includes("[링크B](https://b.example)"), `링크B 손실: ${result.markdown}`)
  })

  it("필드코드 HYPERLINK (w:fldSimple) → [text](url)", async () => {
    const buffer = await createDocx(
      `<w:p><w:fldSimple w:instr=' HYPERLINK &quot;https://example.com/simple&quot; '><w:r><w:t>심플링크</w:t></w:r></w:fldSimple></w:p>`,
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("[심플링크](https://example.com/simple)"), `markdown: ${result.markdown}`)
  })

  it("필드코드 HYPERLINK (w:fldChar begin/separate/end) → [text](url)", async () => {
    const buffer = await createDocx(
      `<w:p>
        <w:r><w:fldChar w:fldCharType="begin"/></w:r>
        <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://example.com/field" </w:instrText></w:r>
        <w:r><w:fldChar w:fldCharType="separate"/></w:r>
        <w:r><w:t>필드링크</w:t></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
      </w:p>`,
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("[필드링크](https://example.com/field)"), `markdown: ${result.markdown}`)
  })

  it("필드코드 HYPERLINK 의 따옴표 없는 주소·책갈피 → [text](url)", async () => {
    const shown = async (instr: string) => {
      const code = instr.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
      const run = (xml: string) => `<w:r>${xml}</w:r>`
      const complex = run(`<w:fldChar w:fldCharType="begin"/>`) + run(`<w:instrText xml:space="preserve"> ${code} </w:instrText>`)
        + run(`<w:fldChar w:fldCharType="separate"/>`) + run("<w:t>링크</w:t>") + run(`<w:fldChar w:fldCharType="end"/>`)
      const simple = `<w:fldSimple w:instr=" ${code} ">${run("<w:t>링크</w:t>")}</w:fldSimple>`
      const result = await parse(await createDocx(`<w:p>${complex}</w:p><w:p>${simple}</w:p>`))
      assert.ok(result.success)
      const [a, b] = result.markdown.trim().split("\n\n")
      assert.equal(a, b, instr)
      return a
    }
    assert.equal(await shown(`HYPERLINK http://www.example.com/`), "[링크](http://www.example.com/)")
    assert.equal(await shown(`HYPERLINK https://example.com/a?b=1&c=2 \\o "도움말 글"`), "[링크](https://example.com/a?b=1&c=2)")
    // 종전엔 바깥 주소를 잃고 이 문서 안 책갈피(#sec)로 가는 링크가 됐다
    assert.equal(await shown(`HYPERLINK https://example.com/page \\l "sec"`), "[링크](https://example.com/page#sec)")
    assert.equal(await shown(`HYPERLINK "https://example.com/page" \\l sec`), "[링크](https://example.com/page#sec)")
    assert.equal(await shown(`HYPERLINK \\l _Toc1 \\h`), "[링크](#_Toc1)")
    // 스위치와 따옴표 안 글은 주소·책갈피가 아니다
    assert.equal(await shown(`HYPERLINK \\t _blank`), "링크")
    assert.equal(await shown(`HYPERLINK "https://example.com/" \\o "앞 \\l 뒤"`), "[링크](https://example.com/)")
    assert.equal(await shown(`HYPERLINK javascript:alert(1)`), "링크")
  })

  it("내부 앵커 하이퍼링크(w:anchor) → [text](#anchor)", async () => {
    const buffer = await createDocx(
      `<w:p><w:hyperlink w:anchor="_Toc123"><w:r><w:t>목차항목</w:t></w:r></w:hyperlink></w:p>`,
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("[목차항목](#_Toc123)"), `markdown: ${result.markdown}`)
  })

  it("외부 하이퍼링크의 w:anchor 조각 → [text](url#anchor)", async () => {
    const buffer = await createDocx(
      `<w:p><w:hyperlink r:id="rId100" w:anchor="sec-2"><w:r><w:t>절 링크</w:t></w:r></w:hyperlink></w:p>`,
      { relationships: REL("rId100", "https://example.com/page") },
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("[절 링크](https://example.com/page#sec-2)"), `markdown: ${result.markdown}`)
  })

  it("주소에 이미 # 조각이 있으면 w:anchor 를 덧붙이지 않는다", async () => {
    const buffer = await createDocx(
      `<w:p><w:hyperlink r:id="rId100" w:anchor="sec-2"><w:r><w:t>절 링크</w:t></w:r></w:hyperlink></w:p>`,
      { relationships: REL("rId100", "https://example.com/page#top") },
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("[절 링크](https://example.com/page#top)"), `markdown: ${result.markdown}`)
  })
})

describe("DOCX 이미지 본문 링크 (누락 수정)", () => {
  const IMG_REL = `<Relationship Id="rId200" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>`
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  it("문단 내 이미지가 본문에 ![image](...)로 삽입되고 파일도 반환", async () => {
    const buffer = await createDocx(
      `<w:p><w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rId200"/></w:drawing></w:r></w:p>`,
      { relationships: IMG_REL, files: { "word/media/image1.png": PNG } },
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.match(result.markdown, /!\[image\]\(image_001\.png\)/, `이미지 링크 누락: ${result.markdown}`)
    assert.ok(result.images && result.images.length === 1, `이미지 반환 안 됨: ${JSON.stringify(result.images?.length)}`)
  })

  it("텍스트 문단 뒤 이미지 — 순서 보존 링크", async () => {
    const buffer = await createDocx(
      `<w:p><w:r><w:t>그림 설명</w:t></w:r></w:p>
       <w:p><w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rId200"/></w:drawing></w:r></w:p>`,
      { relationships: IMG_REL, files: { "word/media/image1.png": PNG } },
    )
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    assert.ok(result.markdown.includes("그림 설명"), `텍스트 손실: ${result.markdown}`)
    assert.ok(result.markdown.indexOf("그림 설명") < result.markdown.indexOf("![image]"), `이미지가 텍스트 앞에 옴: ${result.markdown}`)
  })
})

describe("DOCX 텍스트박스 수식 이중 방출 방지 (리뷰 #19)", () => {
  it("텍스트박스 안 수식은 텍스트박스 블록에서 1회만 나온다", async () => {
    const math = `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>E=mc</m:t></m:r></m:oMath>`
    const buffer = await createDocx(`
      <w:p>
        <w:r>
          <mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
            <mc:Choice Requires="wps">
              <w:drawing><wps:txbx xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
                <w:txbxContent><w:p><w:r><w:t>박스텍스트</w:t></w:r>${math}</w:p></w:txbxContent>
              </wps:txbx></w:drawing>
            </mc:Choice>
            <mc:Fallback>
              <w:pict><v:textbox xmlns:v="urn:schemas-microsoft-com:vml">
                <w:txbxContent><w:p><w:r><w:t>박스텍스트</w:t></w:r>${math}</w:p></w:txbxContent>
              </v:textbox></w:pict>
            </mc:Fallback>
          </mc:AlternateContent>
        </w:r>
      </w:p>
    `)
    const result = await parse(buffer)
    assert.equal(result.success, true)
    if (!result.success) return
    const count = (result.markdown.match(/E=mc/g) ?? []).length
    assert.equal(count, 1, `수식이 ${count}회 방출됨 (기대 1): ${result.markdown}`)
  })
})

describe("DOCX 머리글·바닥글 1회 방출 (HWPX 머리말 정책)", () => {
  const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`
  const part = (tag: "hdr" | "ftr", inner: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${tag} ${W}>${inner}</w:${tag}>`
  const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
  /** "앞말" + PAGE 필드(캐시 표시값 cached) + "뒷말" */
  const pageField = (before: string, cached: string, after: string) =>
    `<w:p><w:r><w:t xml:space="preserve">${before}</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:r><w:t>${cached}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve">${after}</w:t></w:r></w:p>`
  const rel = (id: string, kind: "header" | "footer", target: string) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${target}"/>`

  it("머리글은 본문 앞·바닥글은 끝에 한 번, 쪽 번호만 남는 바닥글은 뺀다", async () => {
    const body = `<w:p><w:r><w:t>본문</w:t></w:r></w:p>` +
      `<w:sectPr><w:headerReference w:type="default" r:id="rH1"/><w:headerReference w:type="first" r:id="rH2"/>` +
      `<w:footerReference w:type="default" r:id="rF1"/><w:footerReference w:type="first" r:id="rF2"/></w:sectPr>`
    const buf = await createDocx(body, {
      relationships: rel("rH1", "header", "header1.xml") + rel("rH2", "header", "header2.xml") +
        rel("rF1", "footer", "footer1.xml") + rel("rF2", "footer", "footer2.xml"),
      files: {
        // 첫 쪽 판도 같은 회사명 — 한 번만
        "word/header1.xml": part("hdr", p("Kintetsu World Express(Korea), Inc.")),
        "word/header2.xml": part("hdr", p("Kintetsu World Express(Korea), Inc.")),
        "word/footer1.xml": part("ftr", pageField("페이지 ", "1", " / 19")),
        "word/footer2.xml": part("ftr", pageField("- ", "7", " -")),
      },
    })
    const r = await parse(buf)
    assert.equal(r.success, true)
    if (!r.success) return
    const texts = r.blocks.map(b => b.text)
    assert.deepEqual(texts, ["Kintetsu World Express(Korea), Inc.", "본문", "페이지 / 19"])
  })
})

describe("DOCX 과학 문서 보충자료 (#104·#105·#107·#108)", () => {
  const M = `xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`
  const t = (s: string) => `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`
  const om = (inner: string) => `<m:oMath ${M}>${inner}</m:oMath>`
  const mr = (s: string) => `<m:r><m:t>${s}</m:t></m:r>`

  it("#104 문단·표 칸 속 인라인 수식은 제자리에", async () => {
    const buf = await createDocx(
      `<w:p>${t("Where ")}${om(mr("f"))}${t(" and ")}${om(mr("λ"))}${t(" are the frequency and wavelength, and ")}` +
      `${om(`<m:sSub><m:e>${mr("p")}</m:e><m:sub>${mr("0")}</m:sub></m:sSub>`)}${t(" is the pressure amplitude.")}</w:p>` +
      `<w:tbl><w:tr><w:tc><w:p>${om(`<m:sSub><m:e>${mr("k")}</m:e><m:sub>${mr("r")}</m:sub></m:sSub>`)}${t(" /s")}` +
      `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>-1</w:t></w:r></w:p></w:tc>` +
      `<w:tc><w:p>${t("9.1")}</w:p></w:tc></w:tr></w:tbl>` +
      // 별행 수식(oMathPara)은 종전대로 $$…$$
      `<w:p><m:oMathPara ${M}><m:oMath>${mr("E=mc")}</m:oMath></m:oMathPara></w:p>`)
    const r = await parse(buf, { images: false })
    assert.equal(r.success, true)
    if (!r.success) return
    assert.equal(r.blocks[0].text, "Where $f$ and $λ$ are the frequency and wavelength, and ${p}_{0}$ is the pressure amplitude.")
    assert.equal(r.blocks[1].table?.cells[0][0].text, "${k}_{r}$ /s<sup>-1</sup>")
    assert.equal(r.blocks[2].text, "$$E=mc$$")
  })

  it("#105 w:sym — Symbol 글꼴은 유니코드로, 코드표를 모르는 그림 글꼴(Webdings)은 건너뛴다", async () => {
    const sym = (font: string, ch: string) => `<w:r><w:sym w:font="${font}" w:char="${ch}"/></w:r>`
    const buf = await createDocx(`<w:p>${t("Molar mass in kg")}${sym("Symbol", "F0D7")}${t("mol, stored at 4 ")}` +
      `${sym("Symbol", "F0B0")}${t("C in 0.25")}${sym("Symbol", "F0B4")}${t(" PBS with 1 ")}${sym("Symbol", "F06D")}` +
      `${t("M ")}${sym("Webdings", "F0FC")}${sym("Times New Roman", "2264")}${sym("Symbol", "F0A3")}${sym("Symbol", "F044")}</w:p>`)
    const r = await parse(buf)
    assert.equal(r.success, true)
    if (!r.success) return
    assert.equal(r.blocks[0].text, "Molar mass in kg⋅mol, stored at 4 °C in 0.25× PBS with 1 μM ≤≤Δ")
  })

  it("#107 w:dir·w:bdo 안의 글", async () => {
    const buf = await createDocx(
      `<w:p>${t("Corresponding author: J. Doe (")}<w:dir w:val="ltr">${t("jdoe@example.org)")}</w:dir>${t(";")}</w:p>` +
      `<w:p>${t("Second author: A. Roe (")}<w:bdo w:val="ltr">${t("aroe@example.org)")}</w:bdo>${t(";")}</w:p>`)
    const r = await parse(buf)
    assert.equal(r.success, true)
    if (!r.success) return
    assert.deepEqual(r.blocks.map(b => b.text), ["Corresponding author: J. Doe (jdoe@example.org);", "Second author: A. Roe (aroe@example.org);"])
  })

  it("#108 images:false 면 그림 파트를 ZIP 상한에 세지 않고, 그림 자리 표시는 남긴다", async () => {
    const pic = `<w:p><w:r><w:drawing><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData>` +
      `<a:blip r:embed="rIdImg"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>`
    const zip = await JSZip.loadAsync(await createDocx(`<w:p>${t("본문")}</w:p>${pic}`, {
      relationships: `<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>`,
    }))
    zip.file("word/media/image1.png", new Uint8Array(101 * 1024 * 1024))
    const buf = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })

    const off = await parse(buf, { images: false })
    assert.equal(off.success, true, off.success ? "" : off.error)
    if (!off.success) return
    assert.ok(off.markdown.includes("본문") && off.markdown.includes("image_001.png"), off.markdown)
    assert.equal(off.images, undefined)

    const on = await parse(buf)
    assert.equal(on.success, false)
    if (on.success) return
    assert.ok(on.error.includes("그림·개체 파트가 101.0MB"), on.error)
  })
})

describe("DOCX SVG 그림", () => {
  it("a:blip 에 r:embed 가 없으면 확장의 asvg:svgBlip r:embed 로 읽고, 대신 그림(PNG)이 있으면 종전처럼 그것", async () => {
    const SVG_EXT = `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rIdSvg"/></a:ext></a:extLst>`
    const pic = (blip: string) => `<w:p><w:r><w:drawing><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData>${blip}</a:graphicData></a:graphic></w:drawing></w:r></w:p>`
    const IMG = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"
    const zip = await JSZip.loadAsync(await createDocx(`${pic(`<a:blip>${SVG_EXT}</a:blip>`)}<w:p><w:r><w:t>사이</w:t></w:r></w:p>${pic(`<a:blip r:embed="rIdImg">${SVG_EXT}</a:blip>`)}`, {
      relationships: `<Relationship Id="rIdSvg" Type="${IMG}" Target="media/image1.svg"/><Relationship Id="rIdImg" Type="${IMG}" Target="media/image2.png"/>`,
    }))
    zip.file("word/media/image1.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>`)
    zip.file("word/media/image2.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }), { images: false })
    assert.equal(r.success, true)
    if (!r.success) return
    assert.deepEqual(r.blocks.map(b => [b.type, b.text]), [["image", "image_001.svg"], ["paragraph", "사이"], ["image", "image_002.png"]])
  })

  it("svgBlip 만 있는 그림도 스크립트·이벤트 속성이 든 SVG 는 image/svg+xml 로 내지 않는다(HWPX 와 같다)", async () => {
    const ext = (id: string) => `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${id}"/></a:ext></a:extLst>`
    const pic = (id: string) => `<w:p><w:r><w:drawing><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><a:blip>${ext(id)}</a:blip></a:graphicData></a:graphic></w:drawing></w:r></w:p>`
    const IMG = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"
    const zip = await JSZip.loadAsync(await createDocx(pic("rIdA") + pic("rIdB"), {
      relationships: `<Relationship Id="rIdA" Type="${IMG}" Target="media/a.svg"/><Relationship Id="rIdB" Type="${IMG}" Target="media/b.svg"/>`,
    }))
    zip.file("word/media/a.svg", `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`)
    zip.file("word/media/b.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>`)
    const r = await parseDocxDocument(await zip.generateAsync({ type: "arraybuffer" }))
    assert.deepEqual(r.blocks.filter(b => b.type === "image").map(b => b.text), ["image_001.bin", "image_002.svg"])
    assert.deepEqual(r.images?.map(i => [i.filename, i.mimeType]), [["image_001.bin", "application/octet-stream"], ["image_002.svg", "image/svg+xml"]])
  })

  it("파트 이름의 확장자가 그림 형식이 아니면 .bin 으로 낸다(그림 폴더에 .html·.sh 파일이 생겼다). 그림 형식은 그대로", async () => {
    const IMG = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"
    const parts = ["a.html", "b.SH", "c.exe", "d", "e.jfif", "f.EMZ", "g.jpeg", "h.webp"]
    const zip = await JSZip.loadAsync(await createDocx(parts.map((_, i) => `<w:p><w:r><w:drawing><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><a:blip r:embed="rIdP${i}"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>`).join(""), {
      relationships: parts.map((n, i) => `<Relationship Id="rIdP${i}" Type="${IMG}" Target="media/${n}"/>`).join(""),
    }))
    for (const n of parts) zip.file(`word/media/${n}`, "<script>alert(1)</script>")
    const buffer = await zip.generateAsync({ type: "arraybuffer" })
    const names = ["image_001.bin", "image_002.bin", "image_003.bin", "image_004.bin", "image_005.jfif", "image_006.emz", "image_007.jpeg", "image_008.webp"]
    const r = await parseDocxDocument(buffer)
    assert.deepEqual(r.images?.map(i => i.filename), names)
    assert.deepEqual([...r.markdown.matchAll(/!\[image\]\(([^)]*)\)/g)].map(m => m[1]), names)
    assert.deepEqual((await parseDocxDocument(buffer, { images: false })).blocks.map(b => b.text), names)
  })
})

describe("DOCX 쪽 번호 — Word 조판 표지(w:lastRenderedPageBreak)", () => {
  const IMG_REL = `<Relationship Id="rId200" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>`
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const LRPB = "<w:r><w:lastRenderedPageBreak/></w:r>"
  const p = (s: string, before = "", after = "") => `<w:p>${before}<w:r><w:t>${s}</w:t></w:r>${after}</w:p>`
  const blip = `<w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rId200"/></w:drawing></w:r>`
  const app = (pages: number) => `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>${pages}</Pages></Properties>`

  it("글 앞 표지는 그 블록부터, 글 뒤 표지는 다음 블록부터 새 쪽 — 표 안 표지도 센다", async () => {
    const table = `<w:tbl><w:tr><w:tc><w:p>${LRPB}<w:r><w:t>칸</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`
    const buf = await createDocx(p("일") + p("이", LRPB) + p("이어짐", "", LRPB) + table + p("삼") + `<w:p><w:r><w:t>그림 앞</w:t></w:r>${LRPB}${blip}</w:p>`,
      { relationships: IMG_REL, files: { "word/media/image1.png": PNG, "docProps/app.xml": app(5) } })
    const r = await parse(buf)
    assert.equal(r.success, true)
    if (!r.success) return
    assert.deepEqual(r.blocks.map(b => [b.type === "table" ? "표" : b.text, b.pageNumber]),
      [["일", 1], ["이", 2], ["이어짐", 2], ["표", 4], ["삼", 4], ["그림 앞", 4], ["image_001.png", 5]])
    assert.equal(r.pageCount, 5)
    assert.equal(r.metadata?.pageMode, "layout")
    assert.deepEqual(r.pages?.map(pg => pg.pageNumber), [1, 2, 3, 4, 5])
    assert.equal(r.pages?.[2].markdown, "")
  })

  it("표 칸 그림은 표의 쪽에, pages 범위는 조판 쪽으로 거른다", async () => {
    const cellImg = `<w:tbl><w:tr><w:tc><w:p>${blip}</w:p></w:tc></w:tr></w:tbl>`
    const doc = p("일") + p("이", LRPB) + cellImg + p("삼", LRPB)
    const opts = { relationships: IMG_REL, files: { "word/media/image1.png": PNG, "docProps/app.xml": app(3) } }
    const all = await parse(await createDocx(doc, opts))
    assert.equal(all.success, true)
    if (!all.success) return
    // 칸 그림은 그 칸 글 줄 "![image](이름)" 이고 표는 2쪽
    assert.deepEqual(all.blocks.filter(b => b.type === "image").map(b => b.text), [])
    assert.deepEqual(all.blocks.filter(b => b.type === "table").map(b => [b.table?.cells[0][0].text, b.pageNumber]), [["![image](image_001.png)", 2]])

    const two = await parse(await createDocx(doc, opts), { pages: "2" })
    assert.equal(two.success, true)
    if (!two.success) return
    assert.deepEqual(two.blocks.map(b => b.type === "table" ? "표" : b.text), ["이", "표"])
    assert.equal(two.images?.length, 1)
    assert.equal(two.warnings, undefined)

    const three = await parse(await createDocx(doc, opts), { pages: "3" })
    assert.equal(three.success, true)
    if (!three.success) return
    assert.deepEqual(three.blocks.map(b => b.text), ["삼"])
    assert.equal(three.images, undefined)
  })

  it("글상자 안 표지·글은 본문 쪽에 넣지 않는다 — mc:Fallback 사본도 건너뛴다", async () => {
    const txbx = (inner: string) => `<w:txbxContent><w:p>${inner}<w:r><w:t>글상자</w:t></w:r></w:p></w:txbxContent>`
    const shape = `<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">`
      + `<mc:Choice Requires="wps"><w:drawing>${txbx(LRPB)}</w:drawing></mc:Choice>`
      + `<mc:Fallback><w:pict>${txbx(LRPB)}</w:pict></mc:Fallback></mc:AlternateContent></w:r>`
    const r = await parse(await createDocx(p("일") + `<w:p>${shape}${LRPB}<w:r><w:t>본문</w:t></w:r></w:p>`, { files: { "docProps/app.xml": app(2) } }))
    assert.equal(r.success, true)
    if (!r.success) return
    assert.deepEqual(r.blocks.filter(b => b.text === "본문").map(b => b.pageNumber), [2])
    assert.equal(r.pageCount, 2)
  })

  it("표지가 없으면(Word 밖에서 만든 문서) 명시 쪽 나눔이 있어도 쪽을 매기지 않는다", async () => {
    const r = await parse(await createDocx(p("일", "", `<w:r><w:br w:type="page"/></w:r>`) + p("이")))
    assert.equal(r.success, true)
    if (!r.success) return
    assert.ok(r.blocks.every(b => b.pageNumber === undefined))
    assert.equal(r.pages, undefined)
    assert.equal(r.pageCount, undefined)
  })

  it("표지로 센 쪽 수가 app.xml Pages 와 다르거나 Pages 가 없으면 쪽을 매기지 않는다", async () => {
    const doc = p("일") + p("이", LRPB) + p("삼", LRPB)
    for (const files of [{ "docProps/app.xml": app(5) }, {}]) {
      const r = await parse(await createDocx(doc, { files }), { pages: "2" })
      assert.equal(r.success, true)
      if (!r.success) return
      assert.deepEqual(r.blocks.map(b => [b.text, b.pageNumber]), [["일", undefined], ["이", undefined], ["삼", undefined]])
      assert.equal(r.pages, undefined)
      assert.equal(r.pageCount, undefined)
      assert.equal(r.metadata?.pageMode, undefined)
    }
  })
})

describe("DOCX 미주", () => {
  it("endnotes.xml 의 미주 글을 각주와 같은 자리(footnoteText)에 — 구분선 미주(id 0·-1)는 뺀다", async () => {
    const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`
    const buffer = await createDocx(`<w:p><w:r><w:t>본문 문장</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>`, {
      files: { "word/endnotes.xml": `<?xml version="1.0"?><w:endnotes ${W}><w:endnote w:id="-1"><w:p><w:r><w:t>구분선</w:t></w:r></w:p></w:endnote><w:endnote w:id="1"><w:p><w:r><w:t>출처: 2026 통계</w:t></w:r></w:p></w:endnote></w:endnotes>` },
    })
    const r = await parse(buffer)
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.blocks[0].footnoteText, "출처: 2026 통계")
    assert.match(r.markdown, /출처: 2026 통계/)
    assert.doesNotMatch(r.markdown, /구분선/)
  })

  it("각주·미주 글도 본문처럼 읽는다 — 문단 사이 띄움, 탭·줄바꿈·하이픈, 윗주 본 글만", async () => {
    const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`
    const ruby = `<w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>한자</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>漢字</w:t></w:r></w:rubyBase></w:ruby></w:r>`
    const note = `<w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> 출처: 통계청.</w:t></w:r></w:p>`
      + `<w:p><w:r><w:t>문의</w:t><w:tab/><w:t>02</w:t><w:noBreakHyphen/><w:t>1234</w:t><w:noBreakHyphen/><w:t>5678</w:t><w:br/><w:t xml:space="preserve">표기 </w:t></w:r>${ruby}</w:p>`
    const buffer = await createDocx(`<w:p><w:r><w:t>본문</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>`, {
      footnotes: `<?xml version="1.0"?><w:footnotes ${W}><w:footnote w:id="1">${note}</w:footnote></w:footnotes>`,
      files: { "word/endnotes.xml": `<?xml version="1.0"?><w:endnotes ${W}><w:endnote w:id="1"><w:p><w:r><w:t>미주 첫 문단</w:t></w:r></w:p><w:p><w:r><w:t>미주 둘째 문단</w:t></w:r></w:p></w:endnote></w:endnotes>` },
    })
    const r = await parse(buffer)
    assert.ok(r.success)
    if (!r.success) return
    // 종전: "출처: 통계청.문의0212345678표기 한자漢字 미주 첫 문단미주 둘째 문단" — 문단이 붙고 하이픈·탭·줄바꿈이 빠지고 윗주(한자)가 섞였다
    assert.equal(r.blocks[0].footnoteText, "출처: 통계청. 문의 02-1234-5678 표기 漢字 미주 첫 문단 미주 둘째 문단")
  })

  it("한 문단에 각주와 미주가 같이 있으면 둘 다 남긴다", async () => {
    const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`
    const buffer = await createDocx(`<w:p><w:r><w:t>본문</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>`, {
      footnotes: `<?xml version="1.0"?><w:footnotes ${W}><w:footnote w:id="1"><w:p><w:r><w:t>각주 글</w:t></w:r></w:p></w:footnote></w:footnotes>`,
      files: { "word/endnotes.xml": `<?xml version="1.0"?><w:endnotes ${W}><w:endnote w:id="1"><w:p><w:r><w:t>미주 글</w:t></w:r></w:p></w:endnote></w:endnotes>` },
    })
    const r = await parse(buffer)
    assert.ok(r.success)
    if (!r.success) return
    assert.match(r.blocks[0].footnoteText ?? "", /각주 글/)
    assert.match(r.blocks[0].footnoteText ?? "", /미주 글/)
  })
})

describe("DOCX 그림 대체 텍스트(imageAlt)", () => {
  const IMG_REL = `<Relationship Id="rId200" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>`
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const files = { "word/media/image1.png": PNG }
  const WP = `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"`
  const A = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`
  /** wp:inline(글자처럼) 또는 wp:anchor(떠 있는) 그림 — descr 가 없으면 속성을 빼고 */
  const pic = (descr?: string, kind: "inline" | "anchor" = "inline") =>
    `<w:r><w:drawing><wp:${kind} ${WP}><wp:docPr id="1" name="그림 1"${descr === undefined ? "" : ` descr="${descr}"`}/>` +
    `<a:graphic ${A}><a:graphicData><a:blip r:embed="rId200"/></a:graphicData></a:graphic></wp:${kind}></w:drawing></w:r>`
  const doc = (body: string) => createDocx(body, { relationships: IMG_REL, files })
  const md = async (body: string, opts?: Record<string, unknown>) => {
    const r = await parse(await doc(body), opts)
    assert.ok(r.success)
    if (!r.success) throw new Error("parse 실패")
    return r
  }

  it("켜면 wp:docPr@descr 를 그림 다음 줄 *그림: 설명* 과 블록 alt 로 낸다 — 글자처럼·떠 있는 그림 모두", async () => {
    for (const kind of ["inline", "anchor"] as const) {
      const r = await md(`<w:p>${pic("세포막의 인지질 이중층", kind)}</w:p>`, { imageAlt: true })
      assert.match(r.markdown, /!\[image\]\(image_001\.png\)\n\*그림: 세포막의 인지질 이중층\*/, kind)
      assert.equal(r.blocks.find(b => b.type === "image")?.alt, "세포막의 인지질 이중층", kind)
    }
  })

  it("기본(끔)이면 설명이 있어도 출력이 설명 없는 문서와 같다", async () => {
    const off = await md(`<w:p><w:r><w:t>본문</w:t></w:r>${pic("세포막 그림")}</w:p>`)
    const none = await md(`<w:p><w:r><w:t>본문</w:t></w:r>${pic()}</w:p>`)
    assert.equal(off.markdown, none.markdown)
    assert.equal(off.blocks.find(b => b.type === "image")?.alt, undefined)
  })

  it("켜도 자동 생성 설명·경로·파일 이름·기본 이름은 내지 않는다", async () => {
    for (const descr of [
      "텍스트, 스크린샷이(가) 표시된 사진 자동 생성된 설명",
      "C:\\Users\\kim\\Desktop\\표지.png",
      "image3.jpeg",
      "Picture 2",
    ]) {
      const r = await md(`<w:p>${pic(descr)}</w:p>`, { imageAlt: true })
      assert.doesNotMatch(r.markdown, /\*그림:/, descr)
      assert.equal(r.blocks.find(b => b.type === "image")?.alt, undefined, descr)
    }
  })

  it("표 칸 안 그림은 그 칸에 그림 자리와 설명을 단다", async () => {
    const tc = (body: string) => `<w:tc><w:p>${body}</w:p></w:tc>`
    const table = `<w:tbl><w:tr>${tc("<w:r><w:t>머리</w:t></w:r>")}${tc("<w:r><w:t>그림</w:t></w:r>")}</w:tr>`
      + `<w:tr>${tc("<w:r><w:t>세포</w:t></w:r>")}${tc(`<w:r><w:t>모식도</w:t></w:r>${pic("칸 안 그림 설명")}`)}</w:tr></w:tbl>`
    const on = await md(table, { imageAlt: true })
    assert.ok(on.markdown.includes("| 세포 | 모식도<br>![image](image_001.png)<br>*그림: 칸 안 그림 설명* |"), on.markdown)
    assert.equal(on.blocks.filter(b => b.type === "image").length, 0)
    const cell = on.blocks.find(b => b.type === "table")?.table?.cells[1][1]
    assert.deepEqual(cell?.blocks?.map(b => [b.type, b.text, b.alt]), [["paragraph", "모식도", undefined], ["image", "image_001.png", "칸 안 그림 설명"]])
    // 끄면 칸 글 줄만(칸 blocks 없음)
    const off = await md(table)
    assert.ok(off.markdown.includes("| 세포 | 모식도<br>![image](image_001.png) |"), off.markdown)
    assert.equal(off.blocks.find(b => b.type === "table")?.table?.cells[1][1].blocks, undefined)
  })

  it("images: false 여도 내고, 리터럴 $ 는 \\$ 로 담는다", async () => {
    const r = await md(`<w:p>${pic("가격 $5 안내도")}</w:p>`, { imageAlt: true, images: false })
    assert.equal(r.blocks.find(b => b.type === "image")?.alt, "가격 \\$5 안내도")
    assert.match(r.markdown, /\*그림: 가격 \\\$5 안내도\*/)
  })
})

describe("DOCX 표 칸 안 그림", () => {
  const IMG_REL = `<Relationship Id="rId200" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>`
    + `<Relationship Id="rId201" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/>`
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const files = { "word/media/image1.png": PNG, "word/media/image2.png": new Uint8Array([...PNG, 1]) }
  const blip = (id: string) => `<w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="${id}"/></w:drawing></w:r>`
  const t = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`
  const tc = (body: string, pr = "") => `<w:tc>${pr ? `<w:tcPr>${pr}</w:tcPr>` : ""}<w:p>${body}</w:p></w:tc>`
  const tr = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`
  const run = async (body: string, opts?: Record<string, unknown>) => {
    const r = await parse(await createDocx(body, { relationships: IMG_REL, files }), opts)
    assert.ok(r.success)
    if (!r.success) throw new Error("parse 실패")
    return r
  }

  it("칸 그림을 그 칸 글 뒤 줄 \"![image](이름)\" 으로 두고 문서 끝 그림 블록은 내지 않는다", async () => {
    const r = await run(`<w:tbl>${tr(tc(t("품목")), tc(t("사진")))}${tr(tc(t("사과")), tc(t("앞면") + blip("rId200")))}${tr(tc(t("배")), tc(blip("rId201")))}</w:tbl>`)
    assert.ok(r.markdown.includes("| 사과 | 앞면<br>![image](image_001.png) |\n| 배 | ![image](image_002.png) |"), r.markdown)
    assert.deepEqual(r.blocks.map(b => b.type), ["table"])
    assert.deepEqual(r.images?.map(i => i.filename), ["image_001.png", "image_002.png"])
  })

  it("본문에서 이미 쓴 그림을 칸에서 다시 쓰면 같은 이름으로 칸에도 둔다", async () => {
    const r = await run(`<w:p>${blip("rId200")}</w:p><w:tbl>${tr(tc(t("가")), tc(t("나")))}${tr(tc(blip("rId200")), tc(t("다")))}</w:tbl>`)
    assert.deepEqual(r.blocks.map(b => b.type), ["image", "table"])
    assert.ok(r.markdown.includes("| ![image](image_001.png) | 다 |"), r.markdown)
  })

  it("세로 병합 아래 칸의 그림은 병합 시작 칸 글로 간다", async () => {
    const merged = `<w:tbl>${tr(tc(t("항목")), tc(t("그림")))}${tr(tc(t("세포"), `<w:vMerge w:val="restart"/>`), tc(t("하나")))}`
      + `${tr(tc(blip("rId200"), "<w:vMerge/>"), tc(t("둘")))}</w:tbl>`
    const r = await run(merged)
    const cell = r.blocks.find(b => b.type === "table")?.table?.cells[1][0]
    assert.equal(cell?.text, "세포\n![image](image_001.png)")
    assert.equal(cell?.rowSpan, 2)
  })

  it("images: false 여도 칸 그림 자리는 남기고, 글상자 안 그림도 칸에 둔다", async () => {
    const box = `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent><w:p>${t("상자")}${blip("rId201")}</w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>`
    const r = await run(`<w:tbl>${tr(tc(t("가")), tc(t("나")))}${tr(tc(t("칸") + blip("rId200")), tc(box))}</w:tbl>`, { images: false })
    assert.ok(r.markdown.includes("| 칸<br>![image](image_001.png) | 상자<br>![image](image_002.png) |"), r.markdown)
    assert.equal(r.images, undefined)
  })
})
