/**
 * 63차 리뷰: 엔진이 512단 넘게 겹친 값을 만나면 그 값을 담은 객체째 못 읽었다. 쪽 사전의 쓰지 않는 키(/Foo)가 깊으면 쪽이 사라지고
 * ("PDF에 페이지가 없습니다"), Catalog 가 깊으면 문서를 못 열었다. 62차 입력 훑기(src/pdf/input-guard.ts)는 압축된 객체 스트림 안을 못 본다.
 * 엔진(rust/hayro-pdf/vendor/hayro-syntax object)이 깊은 값은 되부르지 않고 괄호를 세어 건너뛴다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { FONT, HELLO, ab, buildObjStm, stream } from "./review63-pdf-helpers.js"
import { budget } from "./time-budget.js"

const deepArray = (n: number) => "[".repeat(n) + "1" + "]".repeat(n)
const deepDict = (n: number) => "<< /A ".repeat(n) + "1" + " >>".repeat(n)

test("객체 스트림 안 쪽 사전의 쓰지 않는 키에 깊이 1,000 배열: 쪽을 읽는다", async () => {
  const b = buildObjStm(new Map<number, string | Buffer>([[4, stream(Buffer.from(HELLO))], [5, FONT]]), new Map([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"], [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Foo ${deepArray(1000)} /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`],
  ]))
  const r = await parse(ab(b), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
})

test("객체 스트림 안 Catalog 의 깊이 20,000 사전: 문서를 열어 쪽 글을 읽는다", async () => {
  const b = buildObjStm(new Map<number, string | Buffer>([[4, stream(Buffer.from(HELLO))], [5, FONT]]), new Map([
    [1, `<< /Type /Catalog /Pages 2 0 R /X ${deepDict(20000)} >>`], [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"],
  ]))
  const t = performance.now()
  const r = await parse(ab(b), { ocr: false })
  const ms = performance.now() - t
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(ms < budget(5000), `${Math.round(ms)}ms`)
})

test("내용 스트림 피연산자의 깊이 100,000 배열 뒤 글을 읽는다", async () => {
  const b = buildObjStm(new Map<number, string | Buffer>([[4, stream(Buffer.from(`${deepArray(100000)} TJ\n${HELLO}`))], [5, FONT]]), new Map([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"], [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"],
  ]))
  const r = await parse(ab(b), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
})
