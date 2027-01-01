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
