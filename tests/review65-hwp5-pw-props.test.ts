/**
 * 65차 리뷰: 한글 2024 가 열기 암호를 걸어 저장한 HWP 는 DocInfo 첫 레코드(문서 속성) 앞에 채움 256바이트가 붙는다. 그대로 읽어 변환본 시작 번호가
 * page="48830" 이 되고, 구역 수 대조가 "구역 48830개 중 1개" 라고 알렸다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { convertToHwpx, parse } from "../src/index.js"
import { docInfo, pack, para, rec } from "./review65-hwp5.js"

test("문서 속성 앞 채움 256바이트는 건너뛰고 구역 수·시작 번호를 읽는다", async () => {
  const plain = docInfo(), props = plain.subarray(4, 30) // 첫 레코드 머리 4바이트 뒤 문서 속성 26바이트
  const info = Buffer.concat([rec(0x10, 0, Buffer.concat([Buffer.alloc(256, 0xbe), props])), plain.subarray(30)])
  const hwp = pack([para(["본문"])], { info })
  const r = await parse(hwp)
  assert.ok(r.success && r.markdown.includes("본문"))
  assert.deepEqual(r.warnings ?? [], [])
  const c = await convertToHwpx(hwp)
  assert.equal(c.partial, false)
  const header = await (await JSZip.loadAsync(c.data)).file("Contents/header.xml")!.async("string")
  assert.match(header, /<hh:beginNum page="1" footnote="1"/)
})
