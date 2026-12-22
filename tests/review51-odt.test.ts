/**
 * 51차 리뷰 ODT 회귀: 부모 스타일 사슬 선형 시간, 사각형·타원·말풍선 등 도형 안 글, 메모(office:annotation)는 결과 memos
 * (기본 마크다운 불변), 병합 칸이 겹친 표는 문서 실패 대신 겹친 칸 글을 병합 칸에 잇고 경고.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const office = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"
const text = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
const table = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
const style = "urn:oasis:names:tc:opendocument:xmlns:style:1.0"
const draw = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
const svg = "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"
const dc = "http://purl.org/dc/elements/1.1/"
const ns = `xmlns:o="${office}" xmlns:t="${text}" xmlns:g="${table}" xmlns:s="${style}" xmlns:d="${draw}" xmlns:v="${svg}" xmlns:dc="${dc}"`

const document = (body: string, styles = ""): string =>
  `<o:document-content ${ns} o:version="1.3">${styles}<o:body><o:text>${body}</o:text></o:body></o:document-content>`

async function odt(content: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", content)
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

async function parsed(body: string, styles = "", options: { memos?: boolean } = {}) {
  const r = await parse(await odt(document(body, styles)), options)
  if (!r.success) assert.fail(`문서 전체 실패: ${r.error}`)
  return r
}

describe("리뷰51 ODT 부모 스타일 사슬", () => {
  it("2만 단 사슬을 선형 시간에 읽는다 (종전 스타일마다 사슬을 처음부터 따라가 25초)", async () => {
    const n = 20_000
    const chain = Array.from({ length: n }, (_, i) => `<s:style s:family="paragraph" s:name="P${i}"${i ? ` s:parent-style-name="P${i - 1}"` : ""}/>`).join("")
    const file = await odt(document(`<t:p t:style-name="P${n - 1}">본문</t:p>`, `<o:automatic-styles>${chain}</o:automatic-styles>`))
    const started = performance.now()
    const r = await parse(file)
    const ms = performance.now() - started
    assert.ok(r.success && r.markdown === "본문")
    assert.ok(ms < budget(6_000), `${Math.round(ms)}ms`)
  })

  it("사슬 위 숨김은 아래로 물려받고, 중간에서 되돌리면 그 아래는 보인다. 고리는 멈춘다", async () => {
    const styles = `<o:automatic-styles>` +
      `<s:style s:family="paragraph" s:name="뿌리"><s:text-properties t:display="none"/></s:style>` +
      `<s:style s:family="paragraph" s:name="가" s:parent-style-name="뿌리"/>` +
      `<s:style s:family="paragraph" s:name="나" s:parent-style-name="가"/>` +
      `<s:style s:family="paragraph" s:name="보임" s:parent-style-name="나"><s:text-properties t:display="true"/></s:style>` +
      `<s:style s:family="paragraph" s:name="보임아래" s:parent-style-name="보임"/>` +
      `<s:style s:family="paragraph" s:name="고리1" s:parent-style-name="고리2"/>` +
      `<s:style s:family="paragraph" s:name="고리2" s:parent-style-name="고리1"/>` +
      `</o:automatic-styles>`
    const r = await parsed(["나", "보임아래", "고리1", "가"].map((s, i) => `<t:p t:style-name="${s}">글${i}</t:p>`).join(""), styles)
    assert.equal(r.markdown, "글1\n\n글2")
    assert.ok(r.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED"))
  })
})

describe("리뷰51 ODT 도형 안 글", () => {
  it("custom-shape 밖 도형(rect·ellipse·caption 등)의 글을 앵커 자리에 낸다", async () => {
    for (const tag of ["rect", "ellipse", "caption", "polygon", "polyline", "path", "line", "connector", "circle", "regular-polygon", "measure"]) {
      const r = await parsed(`<t:p>앞<d:${tag}><t:p>도형 안 글 ${tag}</t:p></d:${tag}>뒤</t:p>`)
      assert.equal(r.markdown, `앞\n\n도형 안 글 ${tag}\n\n뒤`, tag)
    }
  })
})

describe("리뷰51 ODT 메모: 결과 memos, 기본 마크다운 불변", () => {
  it("범위 없는 메모: 작성자·시각·문단, 본문 마크다운은 메모가 없을 때와 같다", async () => {
    const memo = `<o:annotation><dc:creator>검토자</dc:creator><dc:date>2026-12-01T09:30:00</dc:date><t:p>이 숫자 다시 확인</t:p><t:p>둘째 줄</t:p></o:annotation>`
    const r = await parsed(`<t:p>본문${memo} 끝</t:p>`)
    const plain = await parsed(`<t:p>본문 끝</t:p>`)
    assert.equal(r.markdown, plain.markdown)
    assert.deepEqual(r.memos, [{ text: "이 숫자 다시 확인\n둘째 줄", anchor: "", paragraph: "본문 끝", offset: 2, blockIndex: 0, author: "검토자", createdAt: "2026-12-01T09:30:00" }])
    assert.equal(r.warnings, undefined)
  })

  it("범위 메모(office:name ~ annotation-end)는 붙은 글을, 표 칸 메모는 그 표 블록을 가리킨다", async () => {
    const ranged = `<t:p>앞 <o:annotation o:name="m1"><t:p>근거?</t:p></o:annotation>붙은 글<o:annotation-end o:name="m1"/> 뒤</t:p>`
    const inCell = `<g:table><g:table-row><g:table-cell><t:p>칸<o:annotation><t:p>칸 메모</t:p></o:annotation></t:p></g:table-cell></g:table-row></g:table>`
    const r = await parsed(`<t:p>머리</t:p>${ranged}${inCell}`)
    assert.equal(r.markdown, (await parsed(`<t:p>머리</t:p><t:p>앞 붙은 글 뒤</t:p><g:table><g:table-row><g:table-cell><t:p>칸</t:p></g:table-cell></g:table-row></g:table>`)).markdown)
    assert.deepEqual(r.memos?.map(m => [m.text, m.anchor, m.paragraph, m.offset, m.blockIndex]), [
      ["근거?", "붙은 글", "앞 붙은 글 뒤", 2, 1],
      ["칸 메모", "", "칸", 1, 2],
    ])
  })

  it("메모 자리는 링크 표기·이스케이프 전 글로 잰다 (HWPX 메모와 같은 꼴)", async () => {
    const link = "http://www.w3.org/1999/xlink"
    const inLink = `<t:p xmlns:l="${link}">앞 <t:a l:href="http://x.kr">링크<o:annotation o:name="a"><t:p>메모</t:p></o:annotation>글</t:a><o:annotation-end o:name="a"/> 뒤</t:p>`
    const escaped = `<t:p>값 <o:annotation o:name="b"><t:p>단위?</t:p></o:annotation>$5 &lt;sub&gt;<o:annotation-end o:name="b"/> 끝</t:p>`
    const r = await parsed(inLink + escaped)
    assert.deepEqual(r.memos?.map(m => [m.anchor, m.paragraph, m.offset]), [
      ["글", "앞 링크글 뒤", 4],
      ["$5 <sub>", "값 $5 <sub> 끝", 2],
    ])
  })

  it("memos 옵션이면 마크다운 끝에 메모 절 (다른 형식과 같다)", async () => {
    const r = await parsed(`<t:p>본문<o:annotation><dc:creator>검토자</dc:creator><t:p>확인</t:p></o:annotation></t:p>`, "", { memos: true })
    assert.ok(r.markdown.startsWith("본문\n\n---\n\n**메모**"), r.markdown)
    assert.ok(r.markdown.includes("(검토자)") && r.markdown.includes("확인"), r.markdown)
  })
})

describe("리뷰51 ODT 병합 칸 겹침: 문서 실패 대신 병합 칸에 잇고 경고", () => {
  it("행 병합이 덮은 자리에 놓인 칸 글은 병합 칸에 잇는다", async () => {
    const tbl = `<g:table><g:table-row><g:table-cell g:number-rows-spanned="2"><t:p>구분</t:p></g:table-cell><g:table-cell><t:p>값1</t:p></g:table-cell></g:table-row>` +
      `<g:table-row><g:table-cell><t:p>값2</t:p></g:table-cell><g:table-cell><t:p>값3</t:p></g:table-cell></g:table-row></g:table>`
    const r = await parsed(`<t:p>머리 문단</t:p>${tbl}<t:p>꼬리 문단</t:p>`)
    const t = r.blocks.find(b => b.type === "table")!.table!
    assert.equal(t.cells[0][0].text, "구분\n값2")
    assert.equal(t.cells[0][0].rowSpan, 2)
    assert.deepEqual([t.cells[0][1].text, t.cells[1][1].text], ["값1", "값3"])
    assert.ok(r.markdown.includes("머리 문단") && r.markdown.includes("꼬리 문단"))
    assert.ok(r.warnings?.some(w => w.code === "TRUNCATED_TABLE" && w.message.includes("1개")), JSON.stringify(r.warnings))
  })

  it("덮인 열에 걸친 열 병합은 그 앞에서 줄이고, 구조 블록이 있는 칸도 글을 잃지 않는다", async () => {
    const tbl = `<g:table>` +
      `<g:table-row><g:table-cell><t:p>가</t:p></g:table-cell><g:table-cell g:number-rows-spanned="2"><t:h t:outline-level="2">병합 제목</t:h></g:table-cell></g:table-row>` +
      `<g:table-row><g:table-cell g:number-columns-spanned="2"><t:p>넓은 칸</t:p></g:table-cell></g:table-row>` +
      `<g:table-row><g:table-cell><t:p>다</t:p></g:table-cell><g:table-cell><t:p>라</t:p></g:table-cell></g:table-row></g:table>`
    const r = await parsed(tbl)
    const t = r.blocks.find(b => b.type === "table")!.table!
    assert.deepEqual(t.cells.map(row => row.map(c => [c.text, c.colSpan, c.rowSpan])), [
      [["가", 1, 1], ["병합 제목", 1, 2]],
      [["넓은 칸", 1, 1], ["", 1, 1]],
      [["다", 1, 1], ["라", 1, 1]],
    ])
    assert.ok(r.warnings?.some(w => w.code === "TRUNCATED_TABLE"), JSON.stringify(r.warnings))
  })

  it("병합 칸 블록(제목)에 겹친 칸 글도 블록으로 붙는다", async () => {
    const tbl = `<g:table><g:table-row><g:table-cell g:number-rows-spanned="2"><t:h t:outline-level="2">병합 제목</t:h></g:table-cell></g:table-row>` +
      `<g:table-row><g:table-cell><t:p>겹치는 칸</t:p></g:table-cell></g:table-row></g:table>`
    const r = await parsed(tbl)
    const owner = r.blocks.find(b => b.type === "table")!.table!.cells[0][0]
    assert.equal(owner.text, "병합 제목\n겹치는 칸")
    assert.deepEqual(owner.blocks?.map(b => [b.type, b.text]), [["heading", "병합 제목"], ["paragraph", "겹치는 칸"]])
    assert.ok(r.markdown.includes("겹치는 칸"), r.markdown)
  })
})
