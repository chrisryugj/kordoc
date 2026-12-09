/**
 * 51차 리뷰 HWPML 회귀: 표 행·열 수를 선언값(RowCount·ColCount) 대신 실제 ROW·칸 주소로 잰다(음수·없음·과대 선언),
 * 200열·격자 밖 칸은 마지막 칸에 합치고 TRUNCATED_TABLE, 각주·미주는 본문 "N)" 표지 + footnoteText(칸은 "(주: …)"),
 * 그림·도형 캡션(SHAPEOBJECT > CAPTION)은 문단으로.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import type { IRBlock, IRCell } from "../src/types.js"

const P = (t: string): string => `<P ParaShape="0"><TEXT CharShape="0"><CHAR>${t}</CHAR></TEXT></P>`
const cell = (attrs: string, inner: string): string => `<CELL ${attrs} ColSpan="1" RowSpan="1"><PARALIST>${inner}</PARALIST></CELL>`
/** 문단 안 앵커 표. rows 는 행마다 [칸 속성, 칸 글] */
const tableInP = (attrs: string, rows: Array<Array<[string, string]>>): string =>
  `<P ParaShape="0"><TEXT CharShape="0"><TABLE ${attrs}><SHAPEOBJECT/>` +
  rows.map(r => `<ROW>${r.map(([a, t]) => cell(a, P(t))).join("")}</ROW>`).join("") + `</TABLE><CHAR/></TEXT></P>`
const addr = (r: number, c: number): string => `RowAddr="${r}" ColAddr="${c}"`
/** 각주: 주석 본문 머리에 한컴이 두는 AUTONUM(Number·번호 모양) */
const footnote = (n: number | null, body: string, fmt = `SuffixChar=")" Superscript="false" Type="Digit"`): string =>
  `<FOOTNOTE><PARALIST><P ParaShape="0">` +
  (n === null ? "" : `<TEXT CharShape="0"><AUTONUM Number="${n}" NumberType="Footnote"><AUTONUMFORMAT ${fmt}/></AUTONUM></TEXT>`) +
  `<TEXT CharShape="0"><CHAR>${body}</CHAR></TEXT></P></PARALIST></FOOTNOTE>`

function hml(body: string): ArrayBuffer {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8" SubVersion="8.0.0.0" Style="embed"><HEAD SecCnt="1">` +
    `<MAPPINGTABLE><PARASHAPELIST Count="1"><PARASHAPE Id="0"/></PARASHAPELIST></MAPPINGTABLE></HEAD>` +
    `<BODY><SECTION Id="0">${body}</SECTION></BODY><TAIL/></HWPML>`
  return new TextEncoder().encode(xml).buffer as ArrayBuffer
}

async function parsed(body: string) {
  const r = await parse(hml(body))
  if (!r.success) assert.fail(`문서 전체 실패: ${r.error}`)
  return r
}

const tables = (blocks: IRBlock[]) => blocks.filter(b => b.type === "table").map(b => b.table!)
const texts = (t: { cells: IRCell[][] }) => t.cells.map(row => row.map(c => c.text))

describe("리뷰51 HWPML 표 크기: 선언값 대신 실제 ROW·칸 주소", () => {
  it("RowCount 음수 하나가 문서 전체를 PARSE_ERROR 로 만들지 않는다", async () => {
    const r = await parsed(P("앞 문단") + tableInP(`RowCount="-1" ColCount="2"`, [[[addr(0, 0), "칸글A"], [addr(0, 1), "칸글B"]]]) + P("뒤 문단"))
    assert.deepEqual(texts(tables(r.blocks)[0]), [["칸글A", "칸글B"]])
    assert.ok(r.markdown.includes("앞 문단") && r.markdown.includes("뒤 문단"))
  })

  it("RowCount·ColCount 가 없거나 0 이어도 칸 글을 버리지 않는다", async () => {
    for (const attrs of [`ColCount="2"`, `RowCount="1"`, `RowCount="0" ColCount="0"`, `RowCount="x" ColCount="y"`]) {
      const r = await parsed(tableInP(attrs, [[[addr(0, 0), "칸글A"], [addr(0, 1), "칸글B"]]]))
      assert.deepEqual(texts(tables(r.blocks)[0]), [["칸글A", "칸글B"]], attrs)
    }
  })

  it("선언 RowCount 가 상한(5,000)을 넘어도 실제 1행 표를 그대로 낸다", async () => {
    const r = await parsed(tableInP(`RowCount="6000" ColCount="2"`, [[[addr(0, 0), "칸글A"], [addr(0, 1), "칸글B"]]]))
    const t = tables(r.blocks)[0]
    assert.equal(t.rows, 1)
    assert.deepEqual(texts(t), [["칸글A", "칸글B"]])
    assert.equal(r.warnings, undefined)
  })

  it("RowAddr 가 없거나 음수면 칸이 든 ROW 차례를 행으로 쓴다", async () => {
    const r = await parsed(tableInP(`RowCount="2" ColCount="2"`, [
      [[`ColAddr="0"`, "가"], [`ColAddr="1"`, "나"]],
      [[`RowAddr="-3" ColAddr="0"`, "다"], [`ColAddr="1"`, "라"]],
    ]))
    assert.deepEqual(texts(tables(r.blocks)[0]), [["가", "나"], ["다", "라"]])
  })

  it("200열 밖 칸 글은 마지막 열에 합치고 TRUNCATED_TABLE 로 알린다 (HWP5 와 같다)", async () => {
    const row = Array.from({ length: 250 }, (_, c): [string, string] => [addr(0, c), `C${c + 1}`])
    const r = await parsed(tableInP(`RowCount="1" ColCount="250"`, [row]))
    const t = tables(r.blocks)[0]
    assert.equal(t.cols, 200)
    const last = t.cells[0][199].text
    assert.ok(last.startsWith("C200") && last.includes("C201") && last.endsWith("C250"), last.slice(0, 40))
    assert.ok(r.warnings?.some(w => w.code === "TRUNCATED_TABLE" && w.message.includes("50개")), JSON.stringify(r.warnings))
  })

  it("격자 밖 행 주소(손상 RowAddr)는 표를 그만큼 늘리지 않고 마지막 행에 남기며 알린다", async () => {
    const r = await parsed(tableInP(`RowCount="1" ColCount="1"`, [[[addr(0, 0), "첫 칸"], [addr(1_000_000_000, 0), "먼 칸"]]]))
    const t = tables(r.blocks)[0]
    assert.ok(t.rows <= 3, `행 ${t.rows}`)
    assert.ok(t.cells.flat().some(c => c.text.includes("먼 칸")), JSON.stringify(texts(t)))
    assert.ok(r.warnings?.some(w => w.code === "TRUNCATED_TABLE"), JSON.stringify(r.warnings))
  })
})

describe("리뷰51 HWPML 각주·미주: 본문 \"N)\" 표지, 주석 글은 footnoteText", () => {
  it("문단 중간 각주: 본문엔 참조 부호, 주석 본문은 머리 번호째 footnoteText", async () => {
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0"><CHAR>사업비는 국비로 지원</CHAR>${footnote(1, " 2026년 기준")}<CHAR>한다.</CHAR></TEXT></P>`)
    const [p] = r.blocks
    assert.equal(p.text, "사업비는 국비로 지원1)한다.")
    assert.equal(p.footnoteText, "1) 2026년 기준")
    assert.equal(r.markdown, "사업비는 국비로 지원1)한다. (주: 1) 2026년 기준)")
  })

  it("한 문단의 각주 여럿은 \"; \" 로 잇고, 머리 AUTONUM 이 없으면 부호는 HWPX 처럼 1", async () => {
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0"><CHAR>가</CHAR>${footnote(3, " 첫째")}<CHAR>나</CHAR>${footnote(null, "번호 없음")}</TEXT></P>`)
    assert.equal(r.blocks[0].text, "가3)나1)")
    assert.equal(r.blocks[0].footnoteText, "3) 첫째; 번호 없음")
  })

  it("참조 부호는 그 주석 자신의 같은 종류 머리 번호만 쓴다 (안쪽 미주 번호를 빌리지 않는다)", async () => {
    const inner = `<ENDNOTE><PARALIST><P ParaShape="0"><TEXT CharShape="0"><AUTONUM Number="9" NumberType="Endnote"><AUTONUMFORMAT SuffixChar=")" Type="Digit"/></AUTONUM><CHAR> 안쪽</CHAR></TEXT></P></PARALIST></ENDNOTE>`
    const note = `<FOOTNOTE><PARALIST><P ParaShape="0"><TEXT CharShape="0"><CHAR>번호 없는 각주</CHAR>${inner}</TEXT></P></PARALIST></FOOTNOTE>`
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0"><CHAR>본문</CHAR>${note}</TEXT></P>`)
    assert.equal(r.blocks[0].text, "본문1)")
  })

  it("번호 모양(AUTONUMFORMAT Type·앞뒤 문자)과 미주를 그린다", async () => {
    const endnote = `<ENDNOTE><PARALIST><P ParaShape="0"><TEXT CharShape="0"><AUTONUM Number="2" NumberType="Endnote">` +
      `<AUTONUMFORMAT PrefixChar="문" SuffixChar="）" Type="CircledDigit"/></AUTONUM><CHAR> 미주 글</CHAR></TEXT></P></PARALIST></ENDNOTE>`
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0"><CHAR>본문</CHAR>${endnote}</TEXT></P>`)
    assert.equal(r.blocks[0].text, "본문문②）")
    assert.equal(r.blocks[0].footnoteText, "문②） 미주 글")
  })

  it("쪽 번호 AUTONUM 은 그리지 않는다", async () => {
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0"><CHAR>쪽 </CHAR><AUTONUM Number="7" NumberType="Page"/><CHAR> 끝</CHAR></TEXT></P>`)
    assert.equal(r.blocks[0].text, "쪽  끝")
    assert.ok(!r.markdown.includes("7"), r.markdown)
  })

  it("주석 안 표 글을 버리지 않는다 (종전엔 각주 안 표가 통째로 빠졌다)", async () => {
    const inner = `<TABLE RowCount="1" ColCount="2"><ROW>${cell(addr(0, 0), P("주석표A"))}${cell(addr(0, 1), P("주석표B"))}</ROW></TABLE>`
    const note = `<FOOTNOTE><PARALIST><P ParaShape="0"><TEXT CharShape="0"><AUTONUM Number="1" NumberType="Footnote"><AUTONUMFORMAT SuffixChar=")" Type="Digit"/></AUTONUM><CHAR> 출처</CHAR>${inner}</TEXT></P></PARALIST></FOOTNOTE>`
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0"><CHAR>본문</CHAR>${note}</TEXT></P>`)
    assert.equal(r.blocks.length, 1)
    assert.ok(/^1\) 출처.*주석표A.*주석표B/s.test(r.blocks[0].footnoteText ?? ""), r.blocks[0].footnoteText)
  })

  it("표 칸 각주는 칸 글에 \"N) (주: N) …)\", HWPX 같은 구조 문서와 칸 글이 같다", async () => {
    const note = footnote(2, " 수치모델은 모델 자체의 한계로 오차가 있음")
    const hmlCell = `<CELL ${addr(0, 0)} ColSpan="1" RowSpan="1"><PARALIST><P ParaShape="0"><TEXT CharShape="0"><CHAR>예측정확도</CHAR>${note}<CHAR/></TEXT></P></PARALIST></CELL>`
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0"><TABLE RowCount="1" ColCount="2"><SHAPEOBJECT/><ROW>${hmlCell}${cell(addr(0, 1), P("82% 이상"))}</ROW></TABLE><CHAR/></TEXT></P>`)
    const hmlText = tables(r.blocks)[0].cells[0][0].text
    assert.equal(hmlText, "예측정확도2) (주: 2) 수치모델은 모델 자체의 한계로 오차가 있음)")

    // 같은 구조의 HWPX (한컴 저장본 꼴: 개체 number + 주석 머리 autoNum)
    const autoNum = `<hp:ctrl><hp:autoNum num="2" numType="FOOTNOTE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/></hp:autoNum></hp:ctrl>`
    const fn = `<hp:ctrl><hp:footNote number="2" suffixChar="41" instId="2"><hp:subList><hp:p id="0"><hp:run charPrIDRef="0">${autoNum}<hp:t> 수치모델은 모델 자체의 한계로 오차가 있음</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const tc = (inner: string, c: number) => `<hp:tc><hp:subList>${inner}</hp:subList><hp:cellAddr colAddr="${c}" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`
    const tbl = `<hp:tbl id="1" rowCnt="1" colCnt="2"><hp:tr>${tc(`<hp:p id="0"><hp:run charPrIDRef="0"><hp:t>예측정확도</hp:t>${fn}</hp:run></hp:p>`, 0)}` +
      `${tc(`<hp:p id="0"><hp:run charPrIDRef="0"><hp:t>82% 이상</hp:t></hp:run></hp:p>`, 1)}</hp:tr></hp:tbl>`
    const ns = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
    const zip = new JSZip()
    zip.file("mimetype", "application/hwp+zip")
    zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${ns}><hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}</hp:run></hp:p></hs:sec>`)
    const x = await parse(await zip.generateAsync({ type: "arraybuffer" }))
    if (!x.success) assert.fail(x.error)
    assert.equal(tables(x.blocks)[0].cells[0][0].text, hmlText)
  })

  const MOF = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "formats", "hml", "mof-연안재해.hml")
  it("실문서 mof-연안재해.hml: 칸 각주가 번호 없이 칸 글에 섞이지 않는다", { skip: !existsSync(MOF) }, async () => {
    const r = await parse(new Uint8Array(readFileSync(MOF)).buffer)
    if (!r.success) assert.fail(r.error)
    const cells = r.blocks.flatMap(b => b.table?.cells.flat() ?? [])
    const accuracy = cells.find(c => c.text.startsWith("예측정확도"))?.text ?? ""
    assert.ok(accuracy.startsWith("예측정확도2) (주: 2) 수치모델은 모델 자체의 한계로"), accuracy.slice(0, 60))
    const levy = cells.find(c => c.text.startsWith("징수"))?.text ?? ""
    assert.ok(levy.startsWith("징수1) (주: 1) (기타조건) 본 연구개발과제의"), levy.slice(0, 60))
    assert.ok(!r.markdown.includes("예측정확도 수치모델은") && !r.markdown.includes("징수 (기타조건)"), "번호 없는 각주 글")
  })
})

describe("리뷰51 HWPML 그림·도형 캡션: SHAPEOBJECT > CAPTION 을 문단으로", () => {
  const picture = (caption: string) =>
    `<PICTURE Reverse="false"><SHAPEOBJECT InstId="1"><CAPTION Side="Bottom"><PARALIST>${caption}</PARALIST></CAPTION></SHAPEOBJECT>` +
    `<SHAPECOMPONENT/><IMAGE BinItem="1"/></PICTURE>`

  it("본문 그림 캡션이 문단으로 남는다, 캡션 번호 AUTONUM 도 그린다", async () => {
    const cap = `<P ParaShape="0"><TEXT CharShape="0"><CHAR>그림 </CHAR><AUTONUM Number="1" NumberType="Picture"><AUTONUMFORMAT Type="Digit"/></AUTONUM><CHAR>. 사업 추진 체계도</CHAR></TEXT></P>`
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0">${picture(cap)}<CHAR>본문</CHAR></TEXT></P>`)
    assert.deepEqual(r.blocks.map(b => [b.type, b.text]), [["paragraph", "본문"], ["paragraph", "그림 1. 사업 추진 체계도"]])
  })

  it("도형 묶음(CONTAINER)·표 칸 안 그림의 캡션도 남는다", async () => {
    const group = `<CONTAINER><SHAPEOBJECT InstId="2"><CAPTION Side="Top"><PARALIST>${P("묶음 캡션")}</PARALIST></CAPTION></SHAPEOBJECT></CONTAINER>`
    const inCell = `<CELL ${addr(0, 0)} ColSpan="1" RowSpan="1"><PARALIST><P ParaShape="0"><TEXT CharShape="0"><CHAR>칸 글</CHAR>${picture(P("칸 그림 캡션"))}</TEXT></P></PARALIST></CELL>`
    const r = await parsed(`<P ParaShape="0"><TEXT CharShape="0">${group}</TEXT></P>` +
      `<P ParaShape="0"><TEXT CharShape="0"><TABLE RowCount="1" ColCount="1"><SHAPEOBJECT/><ROW>${inCell}</ROW></TABLE><CHAR/></TEXT></P>`)
    assert.equal(r.blocks[0].text, "묶음 캡션")
    assert.equal(tables(r.blocks)[0].cells[0][0].text, "칸 글\n칸 그림 캡션")
  })
})
