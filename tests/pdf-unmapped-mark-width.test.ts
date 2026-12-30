/** 유니코드를 모르는 글자는 글자 코드를 글자로 쓴다. 그 코드가 우연히 결합 문자(U+0307)여도 폭이 있는 글자라 숨은 글로 버리지 않는다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { pdf } from "./helpers/broken-text-pdf.js"

const MARK = String.fromCharCode(0x307)

it("유니코드를 모르는 글자의 코드가 결합 문자여도 글자가 남는다", async () => {
  const r = await parse(pdf([MARK], { [MARK]: undefined }), { ocr: false })
  assert.ok(r.success)
  assert.ok(r.markdown.includes(MARK), JSON.stringify(r.markdown))
})

it("유니코드를 아는 결합 문자는 종전대로 폭 없이 앞 글자에 더한다", async () => {
  const r = await parse(pdf(["e" + MARK + "a"], {}), { ocr: false })
  assert.ok(r.success)
  assert.ok(r.markdown.normalize("NFD").includes("e" + MARK + "a"), JSON.stringify(r.markdown))
})
