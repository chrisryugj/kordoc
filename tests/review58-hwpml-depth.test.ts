/**
 * 58차 리뷰: HWPML 각주 안 표 안 각주 … 가 깊이 상한(약 25겹)에서 끊길 때 안쪽 글을 말없이 버리고 경고 없이 성공했다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

/** 각주 중첩 kind: table = 각주 > 표 > 칸 > 각주 …, endnote = 미주 > 미주 … */
function nested(kind: "table" | "endnote", depth: number): ArrayBuffer {
  let inner = "<P><TEXT><CHAR>가장 안</CHAR></TEXT></P>"
  for (let i = 0; i < depth; i++) {
    inner = kind === "table"
      ? `<P><TEXT><CHAR>${i}</CHAR><FOOTNOTE><PARALIST><P><TEXT><TABLE RowCount="1" ColCount="1"><ROW><CELL ColAddr="0" RowAddr="0" ColSpan="1" RowSpan="1"><PARALIST>${inner}</PARALIST></CELL></ROW></TABLE></TEXT></P></PARALIST></FOOTNOTE></TEXT></P>`
      : `<P><TEXT><CHAR>${i}</CHAR><ENDNOTE><PARALIST>${inner}</PARALIST></ENDNOTE></TEXT></P>`
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8"><HEAD/><BODY><SECTION Id="0"><P><TEXT><CHAR>앞 본문</CHAR></TEXT></P>${inner}<P><TEXT><CHAR>뒤 본문</CHAR></TEXT></P></SECTION></BODY></HWPML>`
  return new TextEncoder().encode(xml).buffer as ArrayBuffer
}

const partial = (w?: { code?: string; message: string }[]) => (w ?? []).some(x => x.code === "PARTIAL_PARSE" && x.message.includes("깊이 상한"))

for (const [kind, deep] of [["table", 30], ["endnote", 100]] as const) {
  test(`HWPML ${kind} 중첩 ${deep}겹: 안쪽 글이 깊이 상한에서 끊기면 PARTIAL_PARSE 로 알린다`, async () => {
    const r = await parse(nested(kind, deep))
    assert.ok(r.success)
    if (!r.success) return
    assert.ok(r.markdown.includes("앞 본문") && r.markdown.includes("뒤 본문"))
    assert.ok(!r.markdown.includes("가장 안"), "이 깊이는 상한 밖")
    assert.ok(partial(r.warnings), JSON.stringify(r.warnings))
  })
}

test("HWPML 각주 몇 겹은 다 읽고 깊이 경고를 내지 않는다", async () => {
  for (const kind of ["table", "endnote"] as const) {
    const r = await parse(nested(kind, 5))
    assert.ok(r.success)
    if (!r.success) return
    assert.ok(r.markdown.includes("가장 안"), r.markdown)
    assert.ok(!partial(r.warnings), JSON.stringify(r.warnings))
  }
})
