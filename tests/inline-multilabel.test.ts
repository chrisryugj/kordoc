/**
 * 인라인 다중 라벨 회귀 — "자문위원 성명: 작성일자:" 한 줄에 라벨이 여러 개인
 * 실양식(서면자문 의견서)에서 첫 라벨의 값이 다음 라벨을 삼키던 버그.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { scanInlineSegments } from "../src/form/match.js"
import { extractFormFields, extractFormSchema } from "../src/form/recognize.js"
import { fillHwpx } from "../src/form/filler-hwpx.js"
import { fillFormFields } from "../src/form/filler.js"
import { fillForm, markdownToHwpx, parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"
import { budget } from "./time-budget.js"

// ─── scanInlineSegments ──────────────────────────────

describe("scanInlineSegments", () => {
  it("한 줄 다중 라벨 — 값이 다음 라벨 직전에서 끝남", () => {
    const segs = scanInlineSegments("성명: 홍길동 전화: 010-1234-5678")
    assert.equal(segs.length, 2)
    assert.equal(segs[0].label, "성명")
    assert.equal(segs[0].value, "홍길동")
    assert.equal(segs[1].label, "전화")
    assert.equal(segs[1].value, "010-1234-5678")
  })

  it("이름표가 수만 개인 줄도 길이에 비례하는 시간에 읽는다 (6KB HWPX 채우기가 18초였다)", () => {
    for (const label of ["성명: ", "성 명: ", "(성명: "]) {
      const started = performance.now()
      assert.equal(scanInlineSegments(label.repeat(20_000)).length, 20_000)
      const ms = performance.now() - started
      assert.ok(ms < budget(1000), `${label}${Math.round(ms)}ms`)
    }
  })

  it("값이 빈 라벨도 세그먼트로 반환 (valueStart === valueEnd)", () => {
    const segs = scanInlineSegments("자문위원 성명: 작성일자:")
    assert.equal(segs.length, 2)
    assert.equal(segs[0].label, "성명")
    assert.equal(segs[0].value, "")
    assert.equal(segs[0].valueStart, segs[0].valueEnd)
    assert.equal(segs[1].label, "작성일자")
    assert.equal(segs[1].value, "")
  })

  it("URL 스킴 콜론은 라벨이 아님", () => {
    const segs = scanInlineSegments("홈페이지: http://example.com/page")
    assert.equal(segs.length, 1)
    assert.equal(segs[0].label, "홈페이지")
    assert.equal(segs[0].value, "http://example.com/page")
  })

  it("구분자 [,;]에서 값이 끝남 (기존 동작 유지)", () => {
    const segs = scanInlineSegments("주소: 서울시 강남구, 기타 내용")
    assert.equal(segs[0].value, "서울시 강남구")
  })

  it("주소 칸은 쉼표 뒤가 동·호·층이면 값이 이어진다 (채울 때 뒷부분이 남지 않게)", () => {
    assert.equal(scanInlineSegments("주소: 가온시 한빛로 12, 101동 202호")[0].value, "가온시 한빛로 12, 101동 202호")
    assert.equal(scanInlineSegments("소재지: 별빛로 7, 가온빌딩 5층")[0].value, "별빛로 7, 가온빌딩 5층")
    const segs = scanInlineSegments("주소: 한빛로 3, 3층 성명: 홍길동")
    assert.deepEqual(segs.map(s => [s.label, s.value]), [["주소", "한빛로 3, 3층"], ["성명", "홍길동"]])
    // 주소 칸이 아니면 쉼표에서 끝(기존 동작)
    assert.equal(scanInlineSegments("비고: 12, 3층")[0].value, "12")
  })

  it("천 단위 쉼표는 값의 끝이 아니다", () => {
    const values = (text: string) => scanInlineSegments(text).map(s => [s.label, s.value])
    assert.deepEqual(values("계약금액: 금 1,000,000원정"), [["계약금액", "금 1,000,000원정"]])
    assert.deepEqual(values("인원: 1,234명 기간: 3일"), [["인원", "1,234명"], ["기간", "3일"]])
    assert.deepEqual(values("단가: 1,234.5원"), [["단가", "1,234.5원"]])
    // 금액 뒤의 쉼표에서는 끝난다
    assert.deepEqual(values("계약금액: 1,000,000원, 부가세 별도"), [["계약금액", "1,000,000원"]])
    assert.deepEqual(values("금액: 1,200, 3,400"), [["금액", "1,200"]])
    // 세 자리 수를 붙여 나열한 값은 금액과 꼴이 같아 함께 한 값이다
    assert.deepEqual(values("호실: 101,102,103"), [["호실", "101,102,103"]])
  })

  it("천 단위가 아닌 쉼표에서는 값이 끝난다 (기존 동작)", () => {
    const value = (text: string) => scanInlineSegments(text)[0].value
    assert.equal(value("참석자: 홍길동, 김철수"), "홍길동")
    assert.equal(value("참석자: 홍길동,김철수"), "홍길동")
    assert.equal(value("호실: 101, 102, 103"), "101")
    assert.equal(value("호실: 101,102,1103"), "101")
    assert.equal(value("호실: 1101,102"), "1101")
    assert.equal(value("번호: 1,2,3"), "1")
  })
})

// ─── extractFormFields / extractFormSchema ──────────

function para(text: string): IRBlock {
  return { type: "paragraph", text }
}

describe("인라인 다중 라벨 인식", () => {
  it("extractFormFields — 다음 라벨을 값으로 삼키지 않음", () => {
    const { fields } = extractFormFields([para("성명: 홍길동 전화: 010-1234-5678")])
    const byLabel = new Map(fields.map(f => [f.label, f.value]))
    assert.equal(byLabel.get("성명"), "홍길동")
    assert.equal(byLabel.get("전화"), "010-1234-5678")
  })

  it("extractFormSchema — 값이 빈 인라인 라벨을 채움 대상으로 노출", () => {
    const { fields } = extractFormSchema([para("자문위원 성명: 작성일자:")])
    assert.equal(fields.length, 2)
    const byLabel = new Map(fields.map(f => [f.label, f]))
    assert.equal(byLabel.get("성명")!.empty, true)
    assert.equal(byLabel.get("작성일자")!.empty, true)
    assert.equal(byLabel.get("작성일자")!.type, "date")
  })
})

// ─── fillHwpx / fillFormFields ───────────────────────

function inlineSection(text: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">
  <hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>
</hs:sec>`
}

async function makeInlineFixture(text: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/section0.xml", inlineSection(text))
  return zip.generateAsync({ type: "arraybuffer" })
}

/** 한 줄 문서를 만들어 그 문단의 run 을 빈칸 run 으로 나눠 n 번 되풀이한 것 */
async function repeatRuns(line: string, n: number): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(`제목\n\n${line}`))
  const xml = await zip.file("Contents/section0.xml")!.async("text")
  const a = xml.indexOf("<hp:run", xml.lastIndexOf("<hp:p ")), b = xml.lastIndexOf("</hp:run>") + "</hp:run>".length
  zip.file("Contents/section0.xml", xml.slice(0, a) + `${xml.slice(a, b)}<hp:run charPrIDRef="0"><hp:t> </hp:t></hp:run>`.repeat(n) + xml.slice(b))
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("fillHwpx: 인라인 다중 라벨", () => {
  it("한 문단의 라벨 두 개를 모두 채우고 라벨 텍스트를 보존", async () => {
    const buffer = await makeInlineFixture("자문위원 성명: 작성일자:")
    const result = await fillHwpx(buffer, { 성명: "홍길동", 작성일자: "2026. 6. 12." })

    assert.deepEqual(result.filled.map(f => f.label).sort(), ["성명", "작성일자"])
    assert.deepEqual(result.unmatched, [])

    const zip = await JSZip.loadAsync(result.buffer)
    const xml = await zip.file("Contents/section0.xml")!.async("text")
    assert.ok(xml.includes("성명: 홍길동"), `성명 채움: ${xml}`)
    assert.ok(xml.includes("작성일자: 2026. 6. 12."), `작성일자 라벨 보존 + 채움: ${xml}`)
  })

  it("기존 값이 있는 다중 라벨 줄 — 각자 자기 값만 교체", async () => {
    const buffer = await makeInlineFixture("성명: 기존이름 전화: 02-000-0000")
    const result = await fillHwpx(buffer, { 성명: "김민수", 전화: "010-9999-8888" })

    assert.equal(result.filled.length, 2)
    const zip = await JSZip.loadAsync(result.buffer)
    const xml = await zip.file("Contents/section0.xml")!.async("text")
    assert.ok(xml.includes("성명: 김민수 전화: 010-9999-8888"), xml)
  })

  it("한 문단의 이름표 수만 곳에 값을 적어도 길이에 비례하는 시간이다 (16,000곳이 29초였다)", async () => {
    const buffer = await makeInlineFixture("성명: ".repeat(64_000))
    const started = performance.now()
    const result = await fillHwpx(buffer, { 성명: "홍길동" })
    const ms = performance.now() - started
    assert.equal(result.filled.length, 64_000)
    assert.ok(ms < budget(3000), `${Math.round(ms)}ms`)
  })

  it("이름표마다 run 이 따로여도 길이에 비례하는 시간이다 (8KB 파일의 16,000곳이 23초였다)", async () => {
    for (const line of ["성명:", "성명: <u>      </u> (인)", "성명<sup>1)</sup>: 가나"]) {
      const buffer = await repeatRuns(line, 8_000)
      const started = performance.now()
      const result = await fillHwpx(buffer, { 성명: "홍길동" })
      const ms = performance.now() - started
      assert.equal(result.filled.length, 8_000, line)
      assert.ok(ms < budget(2000), `${line} ${Math.round(ms)}ms`)
    }
  })
})

describe("fillFormFields: 인라인 다중 라벨", () => {
  it("IRBlock 경로도 동일하게 두 라벨 채움", () => {
    const result = fillFormFields([para("자문위원 성명: 작성일자:")], {
      성명: "홍길동",
      작성일자: "2026. 6. 12.",
    })
    assert.deepEqual(result.unmatched, [])
    const text = result.blocks[0].text!
    assert.ok(text.includes("성명: 홍길동"), text)
    assert.ok(text.includes("작성일자: 2026. 6. 12."), text)
  })
})

describe("천 단위 쉼표가 든 값 다시 채우기", () => {
  const cases: Array<[line: string, key: string, read: string, value: string, want: string]> = [
    ["계약금액: 1,000,000원", "계약금액", "1,000,000원", "2,500,000원", "계약금액: 2,500,000원"],
    ["인원: 1,234명 기간: 3일", "인원", "1,234명", "50명", "인원: 50명 기간: 3일"],
    ["참석자: 홍길동, 김철수", "참석자", "홍길동", "박민수", "참석자: 박민수, 김철수"],
  ]
  for (const [line, key, read, value, want] of cases) {
    it(`${line} → ${value}: 칸 읽기, hwpx-preserve, markdown`, async () => {
      const form = await markdownToHwpx(line)
      const parsed = await parse(form)
      assert.ok(parsed.success)
      assert.equal(extractFormSchema(parsed.blocks).fields.find(f => f.label === key)?.value, read)

      const kept = await fillForm(form, { [key]: value }, "hwpx-preserve")
      const reread = await parse(kept.output as ArrayBuffer)
      assert.ok(reread.success)
      assert.equal(reread.markdown.trim(), want)
      assert.equal((await fillForm(form, { [key]: value }, "markdown")).output, want)
    })
  }
})
