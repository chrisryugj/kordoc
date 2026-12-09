/**
 * 48차 리뷰 HWPX 글 추출 결함 재현: 덧말이 본말과 붙음, 떠 있는 표 뒤 글자처럼 놓은 표 순서, 깊이 상한에서 말없이 버림,
 * 원문 제어 글자가 내부 표지로 읽힘. 입력은 시험 안에서 합성한다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parseHwpxDocument } from "../src/hwpx/parser.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const sec = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`
const p = (inner: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const t = (s: string) => `<hp:t>${s}</hp:t>`
const tc = (text: string, col: number) => `<hp:tc><hp:subList>${p(t(text))}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`
const tbl = (name: string, inline: boolean) =>
  `<hp:tbl id="1" rowCnt="1" colCnt="2"><hp:pos treatAsChar="${inline ? 1 : 0}"/><hp:tr>${tc(name, 0)}${tc(name + "-2", 1)}</hp:tr></hp:tbl>`

async function makeHwpx(sectionXml: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file("Contents/section0.xml", sectionXml)
  return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

describe("덧말", () => {
  it("본말 뒤에 빈칸을 두고 덧말을 낸다 (종전엔 한 낱말로 붙었다)", async () => {
    // 한컴 HWPX 덧말 꼴: run 안 hp:dutmal > hp:mainText·hp:subText
    const body = `<hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>1일 훈련, </hp:t></hp:run><hp:run charPrIDRef="0">` +
      `<hp:dutmal posType="TOP" szRatio="0" option="0" styleIDRef="0" align="CENTER"><hp:mainText>팀단위 훈련</hp:mainText>` +
      `<hp:subText>전술훈련 30%</hp:subText></hp:dutmal></hp:run><hp:run charPrIDRef="0"><hp:t> 50% 이상</hp:t></hp:run></hp:p>`
    const r = await parseHwpxDocument(await makeHwpx(sec(body)))
    assert.equal(r.markdown, "1일 훈련, 팀단위 훈련 전술훈련 30% 50% 이상")
  })
})

describe("떠 있는 표와 글자처럼 놓은 표가 섞인 문단", () => {
  it("떠 있는 표가 조각 차례를 먹지 않아 뒤 글자처럼 놓은 표가 자기 뒤 글보다 먼저 나온다", async () => {
    const body = p(`${t("가 앞글")}${tbl("표1", true)}${t("나 가운데")}${tbl("표2", false)}${t("다 중간")}${tbl("표3", true)}${t("라 끝글")}`)
    const r = await parseHwpxDocument(await makeHwpx(sec(body)), { layoutTables: "keep" })
    const seq = r.blocks.map(b => b.type === "table" ? `[${b.table!.cells[0][0].text}]` : b.text)
    assert.deepEqual(seq, ["가 앞글", "[표1]", "나 가운데다 중간", "[표2]", "[표3]", "라 끝글"])
  })

  it("떠 있는 표가 첫 글자처럼 놓은 표보다 앞서도 순서를 지킨다", async () => {
    const body = p(`${t("가")}${tbl("뜬표", false)}${t("나")}${tbl("글자표", true)}${t("다")}`)
    const r = await parseHwpxDocument(await makeHwpx(sec(body)), { layoutTables: "keep" })
    const seq = r.blocks.map(b => b.type === "table" ? `[${b.table!.cells[0][0].text}]` : b.text)
    assert.deepEqual(seq, ["가나", "[뜬표]", "[글자표]", "다"])
  })
})

describe("XML 깊이 상한", () => {
  it("중첩 상한으로 안쪽 글을 버리면 경고를 낸다", async () => {
    let inner = p(t("가장 안쪽 글"))
    for (let i = 0; i < 40; i++) inner = p(`<hp:tbl id="${i}" rowCnt="1" colCnt="1"><hp:pos treatAsChar="0"/><hp:tr><hp:tc><hp:subList>${inner}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`)
    const r = await parseHwpxDocument(await makeHwpx(sec(p(t("앞")) + inner)))
    assert.ok(r.markdown.includes("가장 안쪽 글") || (r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.message.includes("깊이 상한")),
      `글 없음, 경고 ${JSON.stringify(r.warnings ?? [])}`)
  })

  it("상한 안 문서에는 경고가 없다", async () => {
    let inner = p(t("안쪽 글"))
    for (let i = 0; i < 3; i++) inner = p(`<hp:tbl id="${i}" rowCnt="1" colCnt="1"><hp:pos treatAsChar="0"/><hp:tr><hp:tc><hp:subList>${inner}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`)
    const r = await parseHwpxDocument(await makeHwpx(sec(inner)))
    assert.ok(r.markdown.includes("안쪽 글"))
    assert.equal(r.warnings, undefined)
  })
})

describe("원문 제어 글자와 내부 표지", () => {
  it("원문 U+001C…U+001D 사이 글이 누름틀 안내문으로 읽혀 빠지지 않는다", async () => {
    const r = await parseHwpxDocument(await makeHwpx(sec(p(t("계약 &#28;위약금 3억 원&#29; 조항")))))
    assert.equal(r.markdown, "계약 위약금 3억 원 조항")
  })

  it("원문 U+001F 는 채움 탭 표지로 읽히지 않는다", async () => {
    const r = await parseHwpxDocument(await makeHwpx(sec(p(t("제목&#31;12")))))
    assert.equal(r.markdown, "제목12")
  })
})
