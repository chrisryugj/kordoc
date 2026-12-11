/**
 * 61차 리뷰: 본문 문단에서는 막는 숨은 글이 subList 경로(머리말·꼬리말·각주·표 캡션 — collectSubListContent)에서는 샜다.
 * - 숨은 설명(hp:hiddenComment) 안 표·글상자: 문단마다 findTopLevelTbls·drawTextParaTexts 가 자손을 통째로 훑어(숨은 설명을 가리지
 *   않음) "숨은표칸"·"숨은상자글" 이 머리말·각주·캡션 글로 나왔다. 본문 문단은 안 나온다(HWP5 도 숨은 설명을 건너뛴다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"

const P = (inner: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0">${inner}</hp:p>`
const R = (inner: string) => `<hp:run charPrIDRef="0">${inner}</hp:run>`
const T = (s: string) => `<hp:t>${s}</hp:t>`
const tbl = (txt: string) => `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="1000" height="1000"/><hp:pos treatAsChar="1"/><hp:tr><hp:tc><hp:subList>${P(R(T(txt)))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`
const hidden = (inner: string) => `<hp:ctrl><hp:hiddenComment><hp:subList>${inner}</hp:subList></hp:hiddenComment></hp:ctrl>`
const HIDDEN_TBL = hidden(P(R(T("숨은글") + tbl("숨은표칸"))))
const HIDDEN_BOX = hidden(P(R(T("숨은글2") + `<hp:rect><hp:drawText><hp:subList>${P(R(T("숨은상자글")))}</hp:subList></hp:drawText></hp:rect>`)))
const header = (inner: string) => `<hp:ctrl><hp:header applyPageType="BOTH"><hp:subList>${P(R(inner))}</hp:subList></hp:header></hp:ctrl>`
const footnote = (inner: string) => `<hp:ctrl><hp:footNote number="1"><hp:subList>${P(R(inner))}</hp:subList></hp:footNote></hp:ctrl>`
const captioned = (inner: string) => `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="1000" height="1000"/><hp:pos treatAsChar="0"/><hp:caption side="TOP"><hp:subList>${P(R(inner))}</hp:subList></hp:caption><hp:tr><hp:tc><hp:subList>${P(R(T("칸")))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`

async function md(paraRunInner: string): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("MARKERTEXT"))
  let xml = await zip.file("Contents/section0.xml")!.async("string")
  xml = xml.replace("<hp:t>MARKERTEXT</hp:t></hp:run></hp:p>", () => `</hp:run></hp:p>${P(R(paraRunInner))}`)
  zip.file("Contents/section0.xml", xml)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  return r.markdown
}

test("전제: 본문 문단의 숨은 설명 표·글상자는 안 나온다", async () => {
  const m = await md(T("본문") + HIDDEN_TBL + HIDDEN_BOX)
  assert.equal(m.trim(), "본문")
})

test("머리말·각주·표 캡션 안 숨은 설명의 표·글상자도 안 나온다", async () => {
  const cases: Record<string, string> = {
    header: header(T("머리말") + HIDDEN_TBL) + T("본문"),
    headerBox: header(T("머리말") + HIDDEN_BOX) + T("본문"),
    footnote: T("글") + footnote(T("각주 내용") + HIDDEN_TBL),
    caption: captioned(T("표 1 캡션") + HIDDEN_TBL),
  }
  const leaked: string[] = [], kept: string[] = []
  for (const [k, x] of Object.entries(cases)) {
    const m = await md(x)
    if (/숨은/.test(m)) leaked.push(`${k}: ${JSON.stringify(m.slice(0, 120))}`)
    if (!/머리말|각주 내용|표 1 캡션/.test(m)) kept.push(k)
  }
  assert.deepEqual(leaked, [])
  assert.deepEqual(kept, [], "숨은 설명 밖 글은 그대로 나온다")
})
