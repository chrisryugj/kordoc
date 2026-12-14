/**
 * 65차 리뷰: ODT 번호 목록이 화면과 달랐다. 이어진 목록의 글 없는 상위 항목을 번호로 세고("2. 추진 계획" 이 "3."), 하위 번호를 처음부터 다시 매기고
 * ("다." 가 "가."), 1.1 같은 다단계 번호(text:display-levels)를 읽지 않고, 번호 매긴 제목의 번호를 목록 항목으로 떼어 냈다.
 * 기대값은 같은 꼴의 ODT 를 LibreOffice 로 텍스트 변환한 것(목록 60개를 무작위로 짠 문서 548줄도 모두 같았다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = ["office", "text", "style"].map(n => `xmlns:${n}="urn:oasis:names:tc:opendocument:xmlns:${n}:1.0"`).join(" ")
  + ` xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"`
const num = (level: number, attrs: string) => `<text:list-level-style-number text:level="${level}" style:num-format="1" ${attrs}/>`
const STYLES = `<text:list-style style:name="공문">${num(1, 'style:num-suffix="."')}<text:list-level-style-number text:level="2" style:num-suffix="." style:num-format="가, 나, 다, ..."/>${num(3, 'style:num-suffix=")"')}</text:list-style>
<text:list-style style:name="다단계">${num(1, 'style:num-suffix="."')}${num(2, 'style:num-suffix="." text:display-levels="2"')}${num(3, 'style:num-suffix="." text:display-levels="3"')}</text:list-style>
<text:list-style style:name="장절">${num(1, 'style:num-prefix="제" style:num-suffix="장" loext:num-list-format="제%1%장"')}${num(2, 'text:display-levels="2" loext:num-list-format="%1%.%2%"')}${num(3, 'style:num-suffix="조" text:display-levels="3" loext:num-list-format="제%1%장 제%3%조"')}</text:list-style>`

async function markdown(body: string): Promise<string[]> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<office:document-content ${NS} office:version="1.3"><office:automatic-styles>${STYLES}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  return r.markdown.split("\n").map(l => l.trim()).filter(Boolean)
}
const p = (t: string) => `<text:p>${t}</text:p>`
const h = (n: number, t: string) => `<text:h text:outline-level="${n}">${t}</text:h>`
const li = (...x: string[]) => `<text:list-item>${x.join("")}</text:list-item>`
const sub = (...x: string[]) => `<text:list>${x.join("")}</text:list>`
const list = (style: string, attrs: string, ...x: string[]) => `<text:list text:style-name="${style}" ${attrs}>${x.join("")}</text:list>`
const MORE = 'text:continue-numbering="true"'

test("ODT: 사이에 문단이 낀 1. / 가. / 1) 목록의 번호가 이어진다", async () => {
  assert.deepEqual(await markdown([
    list("공문", "", li(p("추진 배경"), sub(li(p("법적 근거")), li(p("상위 계획"))))),
    p("중간 설명"),
    list("공문", MORE, li(sub(li(p("관련 조례")))), li(p("추진 계획"))),
    p("설명 둘"),
    list("공문", MORE, li(sub(li(p("일정"), sub(li(p("세부 일정")))))), li(p("예산"))),
  ].join("")), [
    "1. 추진 배경", "- 가. 법적 근거", "- 나. 상위 계획", "중간 설명", "- 다. 관련 조례", "2. 추진 계획",
    "설명 둘", "- 가. 일정", "- 1\\) 세부 일정", "3. 예산",
  ])
})

test("ODT: continue-list 는 사이에 다른 목록이 있어도 그 목록의 번호를 잇는다", async () => {
  assert.deepEqual(await markdown([
    list("다단계", 'xml:id="L1"', li(p("하나"), sub(li(p("안"))))),
    list("다단계", "", li(p("다른 목록"))),
    list("다단계", 'text:continue-list="L1"', li(sub(li(p("이어진 안")))), li(p("둘"))),
  ].join("")), ["1. 하나", "- 1.1. 안", "1. 다른 목록", "- 1.2. 이어진 안", "2. 둘"])
})

test("ODT: 다단계 번호(display-levels)와 하위 번호 다시 시작, 시작 번호", async () => {
  assert.deepEqual(await markdown(list("다단계", "",
    li(p("하나"), sub(li(p("안")), li(p("안 둘"), sub(li(p("속"))))), sub(li(p("새 하위 목록")))),
    `<text:list-item text:start-value="4">${p("넷")}${sub(li(p("넷 안")))}</text:list-item>`,
    li(),
    li(p("다섯")),
  )), ["1. 하나", "- 1.1. 안", "- 1.2. 안 둘", "- 1.2.1. 속", "- 1.1. 새 하위 목록", "4. 넷", "- 4.1. 넷 안", "5. 다섯"])
})

test("ODT: 번호 매긴 제목은 번호째 제목으로 낸다", async () => {
  assert.deepEqual(await markdown([
    list("장절", "", li(h(1, "총칙"), sub(li(h(2, "목적")), li(h(2, "정의"), sub(li(p("용어"))))))),
    p("본문"),
    list("장절", MORE, li(h(1, "사업 개요"), sub(li(h(2, "추진 배경"))))),
  ].join("")), ["# 제1장 총칙", "## 1.1 목적", "## 1.2 정의", "- 제1장 제1조 용어", "본문", "# 제2장 사업 개요", "## 2.1 추진 배경"])
})

test("ODT: 글 없는 상위 항목에 번호 글(text:number)·쪽 나눔 표시가 있어도 세지 않는다", async () => {
  for (const mark of ["<text:number>1.</text:number>", "<text:soft-page-break/>"]) {
    assert.deepEqual(await markdown([
      list("공문", "", li(p("추진 배경"), sub(li(p("법적 근거"))))),
      list("공문", MORE, li(mark, sub(li(p("관련 조례")))), li(mark, p("추진 계획"))),
    ].join("")), ["1. 추진 배경", "- 가. 법적 근거", "- 나. 관련 조례", "2. 추진 계획"])
  }
})
