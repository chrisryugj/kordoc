import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

const toArrayBuffer = (xml: string): ArrayBuffer => {
  const bytes = new TextEncoder().encode(xml)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

describe("HWPML 메타데이터 — HEAD/DOCSUMMARY", () => {
  it("표준 HWPML 구조(<HEAD><DOCSUMMARY>)에서 제목·지은이·날짜를 추출한다", async () => {
    const hml = `<?xml version="1.0" encoding="UTF-8"?>
<HWPML Version="2.9" SubVersion="10.0.0.0" Style="embed">
  <HEAD SecCnt="1">
    <DOCSUMMARY>
      <TITLE>HWPML 제목</TITLE>
      <AUTHOR>홍길동</AUTHOR>
      <DATE>2025-05-01</DATE>
    </DOCSUMMARY>
  </HEAD>
  <BODY>
    <SECTION Id="0">
      <P><TEXT><CHAR>본문입니다.</CHAR></TEXT></P>
    </SECTION>
  </BODY>
</HWPML>`

    const res = await parse(toArrayBuffer(hml), { filename: "sample.hml" })
    assert.equal(res.success, true)
    assert.equal(res.metadata?.title, "HWPML 제목")
    assert.equal(res.metadata?.author, "홍길동")
    assert.equal(res.metadata?.createdAt, "2025-05-01")
  })

  it("한글이 쓰는 날짜 글은 다른 포맷처럼 ISO 8601 로, 모르는 꼴은 그대로 낸다", async () => {
    const dates: Array<[raw: string, expected: string]> = [
      ["2019년 9월 6일 금요일 오후 5:03:01", "2019-09-06T17:03:01"],
      ["2012년 5월 29일 화요일 오후 12:32:40", "2012-05-29T12:32:40"],
      ["2012년 5월 29일 화요일 오전 12:05:00", "2012-05-29T00:05:00"],
      ["2012년 12월 29일 토요일 오전 9:05:00", "2012-12-29T09:05:00"],
      ["지난 금요일", "지난 금요일"],
    ]
    for (const [raw, expected] of dates) {
      const res = await parse(toArrayBuffer(`<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.9"><HEAD SecCnt="1"><DOCSUMMARY><DATE>${raw}</DATE></DOCSUMMARY></HEAD><BODY><SECTION Id="0"><P><TEXT><CHAR>본문</CHAR></TEXT></P></SECTION></BODY></HWPML>`), { filename: "sample.hml" })
      assert.equal(res.success, true)
      assert.equal(res.metadata?.createdAt, expected)
    }
  })

  it("루트 직하위 <DOCSUMMARY> 구형 폴백도 계속 동작한다", async () => {
    const hml = `<?xml version="1.0" encoding="UTF-8"?>
<HWPML Version="2.9">
  <DOCSUMMARY>
    <TITLE>루트 제목</TITLE>
    <AUTHOR>김철수</AUTHOR>
  </DOCSUMMARY>
  <BODY>
    <SECTION Id="0">
      <P><TEXT><CHAR>본문입니다.</CHAR></TEXT></P>
    </SECTION>
  </BODY>
</HWPML>`

    const res = await parse(toArrayBuffer(hml), { filename: "legacy.hml" })
    assert.equal(res.success, true)
    assert.equal(res.metadata?.title, "루트 제목")
    assert.equal(res.metadata?.author, "김철수")
  })
})
