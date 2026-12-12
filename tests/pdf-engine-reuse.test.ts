/**
 * PDF 엔진 인스턴스 이어 쓰기(src/pdf/hayro.ts idle): 문서마다 새 wasm 인스턴스를 만들고 버리면 GC 가 거둘 때까지 그 메모리가 남아,
 * 폼 사슬 PDF(인스턴스 하나 740MB)를 넷 잇달아 읽으면 RSS 가 3.2GB 였다(시험 파일 pdf-review50-limits 가 혼자 3GB 를 넘었다).
 * 닫은 문서의 인스턴스를 다음 문서가 이어 쓰므로 잇단 파싱은 인스턴스 하나로 돈다. 열 때 센 풀린 크기 상한 횟수는 앞 문서 몫을 빼고 센다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { FONT, HELLO, ab, build, buildObjStm, page, partial, stream } from "./review63-pdf-helpers.js"

const hello = () => build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", page(), stream(Buffer.from(HELLO)), FONT])

/** fn 동안 새로 만든 wasm 인스턴스 수 */
async function instancesDuring(fn: () => Promise<void>): Promise<number> {
  const Real = WebAssembly.Instance
  let made = 0
  ;(WebAssembly as { Instance: typeof WebAssembly.Instance }).Instance = new Proxy(Real, {
    construct(target, args) { made++; return Reflect.construct(target, args) },
  })
  try { await fn() } finally { (WebAssembly as { Instance: typeof WebAssembly.Instance }).Instance = Real }
  return made
}

test("잇단 PDF 파싱은 닫은 문서의 엔진 인스턴스를 이어 쓴다", async () => {
  await parse(ab(hello()), { ocr: false })
  const made = await instancesDuring(async () => {
    for (let k = 0; k < 3; k++) {
      const r = await parse(ab(hello()), { ocr: false })
      assert.ok(r.success && /Hello world/.test(r.markdown))
    }
  })
  assert.equal(made, 0)
})

test("여는 동안 풀린 크기 상한에 닿은 문서 뒤의 문서는 그 경고를 물려받지 않는다", async () => {
  // 쪽 트리를 객체 스트림 폭탄 안에 두면 문서를 여는 동안 그 스트림을 푼다
  const bomb = buildObjStm(new Map<number, string | Buffer>([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"], [3, page()], [4, stream(Buffer.from(HELLO))],
  ]), new Map([[2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"], [5, FONT]]), 80 * 1024 * 1024)
  const opened = /PDF 를 여는 동안 스트림/
  const a = await parse(ab(bomb), { ocr: false })
  assert.ok(partial(a, opened), JSON.stringify(a.warnings))
  const b = await parse(ab(hello()), { ocr: false })
  assert.ok(b.success && /Hello world/.test(b.markdown))
  assert.ok(!partial(b, opened), JSON.stringify(b.warnings))
})
