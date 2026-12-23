/**
 * 99차 앱 리뷰: 쉼표 뒤 "동-호" 줄임("자양로 117, 101-1004")과 칸 안에서 문단을 나눠 적은 주소("자양로 117," / "101동 1004호")의
 * 둘째 문단이 남던 자리. 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, redactMarkdown, redactText } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"

const addr = (s: string): string => redactText(s, { rules: ["address"] }).text
const base = "서울특별시 광진구 자양로 117"
const masked = "서울특별시 광진구 ●●● ●●●"

describe("쉼표 뒤 동-호 줄임", () => {
  for (const [tail, to] of [
    [", 101-1004", ", ●●●-●●●●"], [", 101-1004.", ", ●●●-●●●●."], [", 2-301", ", ●-●●●"],
    [", 101-1004 (자양동)", ", ●●●-●●●● (●●●)"], [", 101-1004(자양동, 광진아파트)", ", ●●●-●●●●(●●●, ●●●●●)"], [" (자양동), 101-1004", " (●●●), ●●●-●●●●"],
  ]) it(`${tail}`, () => assert.equal(addr(`${base}${tail}`), `${masked}${to}`))
  // 전화 내선·문서 번호·뒤에 낱말이 오는 번호는 아니다
  for (const tail of [", 02-450-1234", ", 2029-1234", ", 12-3456 문서", ", 101-1004 홍길동", ", 101-1004-22", ", 101-12", ", 10112-1004", " 101-1004"]) {
    it(`그대로: ${tail}`, () => assert.equal(addr(`${base}${tail}`), `${masked}${tail}`))
  }
  it("주소 열의 칸과 줄 끝", () => {
    const out = redactMarkdown("| 성명 | 주소 |\n| --- | --- |\n| 가나다 | 자양로 117, 101-1004 |", { rules: ["address"] }).text
    assert.equal(out.split("\n")[2], "| 가나다 | ●●● ●●●, ●●●-●●●● |")
    assert.equal(addr(`${base}, 101-1004\n다음 줄`), `${masked}, ●●●-●●●●\n다음 줄`)
  })
  it("주소가 아닌 수 뒤는 그대로", () => assert.equal(addr("접수 번호 117, 101-1004"), "접수 번호 117, 101-1004"))
})

describe("칸 안에서 문단을 나눠 적은 주소", () => {
  const MD = `| 성명 | 주소 |\n| --- | --- |\n| 가나다 | ${base},<br>101동 1004호 |`

  it("마크다운: 문단 경계(<br>) 뒤 동·호까지 가리고 태그는 그대로", () => {
    const r = redactMarkdown(MD, { rules: ["address"] })
    assert.equal(r.text.split("\n")[2], `| 가나다 | ${masked},<br>●●●● ●●●●● |`)
    assert.equal(redactMarkdown(`| 주소 | ${base}<br>101동 1004호 |`, { rules: ["address"] }).text, `| 주소 | ${masked}<br>●●●● ●●●●● |`)
    // 쉼표 없이 나뉜 문단의 홀로 적힌 층·호는 다른 글이다
    assert.equal(redactMarkdown(`| 장소 | ${base}<br>3층 대회의실 |`, { rules: ["address"] }).text, `| 장소 | ${masked}<br>3층 대회의실 |`)
  })

  it("HWPX 파일: 둘째 문단의 동·호도 가린다", async () => {
    const hwpx = new Uint8Array(await markdownToHwpx(MD))
    const src = await parse(hwpx.buffer.slice(hwpx.byteOffset, hwpx.byteOffset + hwpx.byteLength) as ArrayBuffer)
    assert.ok(src.success && src.markdown.includes("<br>101동 1004호"), src.success ? src.markdown : "")
    const r = await redactDocument(hwpx, { rules: ["address"] })
    assert.ok(r.data)
    assert.deepEqual(r.residual, [])
    const xml = await (await JSZip.loadAsync(r.data)).file("Contents/section0.xml")!.async("string")
    for (const v of ["자양로", "101동", "1004호"]) assert.ok(!xml.includes(v), `section0.xml 에 ${v}`)
    const re = await parse(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength) as ArrayBuffer)
    assert.ok(re.success && re.markdown.includes(`${masked},<br>●●●● ●●●●●`), re.success ? re.markdown : "")
  })
})
