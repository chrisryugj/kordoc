/**
 * HWPX 글자 크기 제목: 문단 대표 글자 모양을 hp:run 의 charPrIDRef 에서 읽는다. 종전엔 hp:r 만 읽어 한글 저장 HWPX(hp:run)
 * 문단에 글자 크기가 없었고, 같은 문서의 HWP 는 "Ⅰ. 개요"가 제목인데 HWPX 는 문단이었다(한컴 HWP·HWPX 짝 1,120개 중 154개).
 * 블록으로 넘어가는 칸 문단(강조 span·각주·중첩 구조가 있는 칸)도 글자 크기를 갖고, 본문 크기는 HWP 와 같이 글자 수 가중 최빈값으로 정한다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"'
const REF = `<hh:borderFills itemCnt="1"><hh:borderFill id="1">${["leftBorder", "rightBorder", "topBorder", "bottomBorder"].map(n => `<hh:${n} type="NONE" width="0.12 mm" color="#000000"/>`).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties itemCnt="3"><hh:charPr id="0" height="1000"/><hh:charPr id="1" height="1600"/><hh:charPr id="2" height="1000"><hh:bold/></hh:charPr></hh:charProperties>`
const p = (s: string, cp = 0) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="${cp}"><hp:t>${s}</hp:t></hp:run></hp:p>`
const frame = (inner: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc borderFillIDRef="1"><hp:subList>${inner}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`

async function hwpx(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", '<?xml version="1.0"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf"/></ocf:rootfiles></ocf:container>')
  zip.file("Contents/content.hpf", '<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml"/><opf:item id="section0" href="Contents/section0.xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>')
  zip.file("Contents/header.xml", `<?xml version="1.0"?><hh:head ${NS} version="1.4" secCnt="1"><hh:refList>${REF}</hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0"?><hs:sec ${NS}>${body}</hs:sec>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

const body = [p("본문 첫 문장은 보통 크기로 길게 씁니다(합성)."), p("본문 둘째 문장도 같은 크기로 이어 씁니다(합성).")]

test("hp:run 문단의 큰 글자 줄은 제목이 된다", async () => {
  const r = await parse(await hwpx([p("Ⅰ. 개요", 1), ...body].join("")))
  assert.ok(r.success)
  assert.deepEqual(r.blocks.filter(b => b.type === "heading").map(b => [b.text, b.level]), [["Ⅰ. 개요", 1]])
})

test("보이지 않는 틀 표 칸의 큰 글자 줄도 틀을 푼 뒤 제목이 된다", async () => {
  const mixed = '<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸 안 설명 </hp:t></hp:run><hp:run charPrIDRef="2"><hp:t>굵은 말</hp:t></hp:run></hp:p>'
  const r = await parse(await hwpx([frame(p("Ⅱ. 추진 목표", 1) + mixed), ...body].join("")))
  assert.ok(r.success)
  assert.ok(!r.blocks.some(b => b.type === "table"))
  assert.deepEqual(r.blocks.filter(b => b.type === "heading").map(b => b.text), ["Ⅱ. 추진 목표"])
})

test("본문 크기는 문단 수가 아니라 글자 수로 정한다. 짧은 큰 줄이 많아도 긴 본문 크기가 기준", async () => {
  const shortBig = ["가", "나", "다"].map(s => p(`${s}. 항목`, 1))
  const r = await parse(await hwpx([...shortBig, p("본문 문장은 보통 크기로 아주 길게 이어서 씁니다. 글자 수로 보면 이쪽이 훨씬 많습니다(합성).")].join("")))
  assert.ok(r.success)
  assert.equal(r.blocks.filter(b => b.type === "heading").length, 3)
})

test("큰 글자라도 라벨 쌍점 줄(서식 입력란)은 제목으로 올리지 않는다", async () => {
  const { extractFormSchema } = await import("../src/form/recognize.js")
  const lines = [p("자문위원 성명:                    작성일자:", 1), p("Ⅲ. 정책 현황:", 1), p("Ⅳ. 추진 계획", 1)]
  const r = await parse(await hwpx([...lines, ...body].join("")))
  assert.ok(r.success)
  assert.deepEqual(r.blocks.filter(b => b.type === "heading").map(b => b.text), ["Ⅲ. 정책 현황:", "Ⅳ. 추진 계획"])
  const labels = extractFormSchema(r.blocks).fields.map(f => f.label.replace(/\s/g, ""))
  for (const l of ["성명", "작성일자"]) assert.ok(labels.includes(l), `${l} 없음: ${labels.join(",")}`)
})

test("값을 채운 입력란 줄(라벨: 값 라벨: 값)도 빈 양식과 같이 문단이다. 괄호 뒤 쌍점 제목은 그대로", async () => {
  const lines = [
    p("자문위원 성명: 홍길동          작성일자: 2026. 6. 12.", 1),
    p("SQL TIPS( 5): DECODE이용사례 (1) : 월별로 집계하는 방법", 1),
    p("Ⅳ. 추진 계획", 1),
  ]
  const r = await parse(await hwpx([...lines, ...body, ...body, ...body].join("")))
  assert.ok(r.success)
  assert.deepEqual(r.blocks.filter(b => b.type === "heading").map(b => b.text), ["SQL TIPS( 5): DECODE이용사례 (1) : 월별로 집계하는 방법", "Ⅳ. 추진 계획"])
})

test("라벨 하나짜리 입력란 줄(성명: · 작성일자: · 성명: 홍길동)도 문단이다. 번호 붙은 쌍점 제목·긴 값은 그대로", async () => {
  const { extractFormSchema } = await import("../src/form/recognize.js")
  const lines = [
    p("성명:", 1),
    p("작성일자 :", 1),
    p("연락처: 010-1234-5678", 1),
    p("1. 목적: 사업 추진", 1),
    p("Ⅲ. 정책 현황:", 1),
    p("References:", 1),
    p("추진 배경: 지역 주민의 생활 불편을 줄이고 행정 서비스 접근성을 높이기 위한 사업", 1),
  ]
  const r = await parse(await hwpx([...lines, ...body, ...body, ...body, ...body].join("")))
  assert.ok(r.success)
  assert.deepEqual(r.blocks.filter(b => b.type === "heading").map(b => b.text),
    ["1. 목적: 사업 추진", "Ⅲ. 정책 현황:", "References:", "추진 배경: 지역 주민의 생활 불편을 줄이고 행정 서비스 접근성을 높이기 위한 사업"])
  const labels = extractFormSchema(r.blocks).fields.map(f => f.label.replace(/\s/g, ""))
  for (const l of ["성명", "작성일자"]) assert.ok(labels.includes(l), `${l} 없음: ${labels.join(",")}`)
})
