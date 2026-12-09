/**
 * 생성 HWPX 압축: 압축 없이(STORE) 싸서 큰 표 문서가 XML 크기 그대로였다(엑셀 873KB → HWPX 115MB).
 * mimetype 은 맨 앞에 압축 없이(한글이 형식을 알아보는 자리), 나머지는 DEFLATE
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

describe("생성 HWPX 압축", () => {
  it("큰 표 문서도 XML 보다 훨씬 작게 싸고, mimetype 은 맨 앞 STORE", async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => `| ${i + 1} | 가온시 행정지원과 | ${(i * 1234) % 99991} | 비고 없음 |`)
    const md = ["| 번호 | 부서 | 금액 | 비고 |", "| --- | --- | --- | --- |", ...rows].join("\n")
    const buf = new Uint8Array(await markdownToHwpx(md))
    const zip = await JSZip.loadAsync(buf)
    const xml = await zip.file("Contents/section0.xml")!.async("string")
    assert.ok(buf.length * 5 < xml.length, `zip ${buf.length} / xml ${xml.length}`)
    // 첫 로컬 파일 머리: 이름 mimetype, 압축 방식 0(STORE)
    assert.equal(new TextDecoder().decode(buf.subarray(30, 38)), "mimetype")
    assert.equal(buf[8] | (buf[9] << 8), 0)
    assert.equal(await zip.file("mimetype")!.async("string"), "application/hwp+zip")
  })
})
