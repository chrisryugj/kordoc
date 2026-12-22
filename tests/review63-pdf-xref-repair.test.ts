/**
 * 63차 리뷰: 상호 참조가 깨진 파일을 엔진이 처음부터 훑어 객체를 찾을 때(rust/hayro-pdf/vendor/hayro-syntax xref 복구 훑기) `<<` 자리마다 사전을 읽어 보는데,
 * 닫히지 않거나 너무 깊은 사전이 길게 이어지면 자리마다 그 끝(또는 512단)까지 다시 읽어 제곱 시간이 걸렸다. 62차 입력 훑기는 스트림 본문을 보지 않아
 * 압축하지 않은 스트림 본문 속 `<< /A << /A …` 는 그대로 엔진에 갔다. 실패한 사전 안으로 16단 넘게 들어간 `<<` 는 읽어 보지 않는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { FONT, HELLO, ab, build, page, stream } from "./review63-pdf-helpers.js"
import { budget } from "./time-budget.js"

const objs = (junk: Buffer) => ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", page(), stream(Buffer.from(HELLO)), FONT, junk]

test("깨진 상호 참조 + 스트림 본문의 닫히지 않은 사전 30만 단: 파일 훑기가 선형이다", async () => {
  const junk = stream(Buffer.from("<< /A ".repeat(300000), "latin1"), [], "/Type /Metadata /Subtype /XML")
  const t = performance.now()
  const r = await parse(ab(build(objs(junk), { brokenXref: true })), { ocr: false })
  const ms = performance.now() - t
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(ms < budget(2000), `${Math.round(ms)}ms`)
})

test("깨진 상호 참조 + 닫힌 깊은 사전(20만 단)과 그 뒤 객체: 사전을 건너뛰고 뒤 객체를 찾는다", async () => {
  const deep = "<< /A ".repeat(200000) + "1" + " >>".repeat(200000)
  // 깊은 사전이 쪽 객체들보다 앞에 있다
  const b = build(["<< /Type /Catalog /Pages 3 0 R >>", stream(Buffer.from(deep, "latin1"), [], "/Type /Metadata /Subtype /XML"),
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 3 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 6 0 R >> >> /Contents 5 0 R >>", stream(Buffer.from(HELLO)), FONT], { brokenXref: true })
  const t = performance.now()
  const r = await parse(ab(b), { ocr: false })
  const ms = performance.now() - t
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(ms < budget(2000), `${Math.round(ms)}ms`)
})
