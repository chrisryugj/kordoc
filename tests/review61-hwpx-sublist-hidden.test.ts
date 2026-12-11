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

// 미기입 누름틀 안내문: 본문·표 칸은 안내문 표시 span 으로 마크다운에서 빼지만(한컴은 인쇄하지 않음), 글상자·머리말·캡션·각주는
// 안내문 표시를 버리고 글만 써서 "이름을 입력하세요" 가 그대로 나왔다
const textbox = (inner: string) => `<hp:rect><hp:sz width="5000" height="2000"/><hp:drawText><hp:subList>${P(R(inner))}</hp:subList></hp:drawText></hp:rect>`
let fid = 100
const clickHere = (guide: string) => {
  const i = ++fid
  return `<hp:ctrl><hp:fieldBegin id="${i}" type="CLICK_HERE" name="f" editable="1" dirty="0"><hp:parameters cnt="1" name=""><hp:stringParam name="Direction">${guide}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>${T(guide)}<hp:ctrl><hp:fieldEnd beginIDRef="${i}"/></hp:ctrl>`
}

test("전제: 본문 문단의 미기입 누름틀 안내문은 마크다운에서 빠진다", async () => {
  const m = await md(T("성명: ") + clickHere("이름을 입력하세요"))
  assert.equal(m.trim(), "성명:")
})

test("글상자·머리말·캡션·각주의 미기입 누름틀 안내문도 빠진다", async () => {
  const cases: Record<string, [string, RegExp]> = {
    textbox: [textbox(T("성명: ") + clickHere("이름을 입력하세요")) + T("본문"), /성명:/],
    header: [header(T("부서: ") + clickHere("부서명 입력")) + T("본문"), /부서:/],
    caption: [captioned(T("표 1. ") + clickHere("표 제목 입력")), /표 1\./],
    footnote: [T("글") + footnote(T("출처: ") + clickHere("출처를 입력")), /출처:/],
  }
  const leaked: string[] = [], lost: string[] = []
  for (const [k, [x, keep]] of Object.entries(cases)) {
    const m = await md(x)
    if (/입력/.test(m)) leaked.push(`${k}: ${JSON.stringify(m.slice(0, 120))}`)
    if (!keep.test(m)) lost.push(k)
  }
  assert.deepEqual(leaked, [])
  assert.deepEqual(lost, [], "안내문 앞 글은 그대로 나온다")
})
