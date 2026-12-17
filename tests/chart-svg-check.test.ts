import assert from "node:assert/strict"
import { test } from "node:test"
import { chartSvg } from "../src/render/chart-images.js"

const ole = (text: string) => `<g class="hwp-ole-chart"><rect x="0" y="0" width="10" height="10"/>${text}</g>`

// rhwp 는 빈칸(전각 빈칸 포함)이 든 차트 글에 xml:space="preserve" 를 단다. 종전엔 허용 목록 밖 속성이라 차트를 통째로 뺐다
test("chart text with xml:space preserve passes the drawing check", () => {
  assert.ok(chartSvg(ole(`<text x="1" y="2" xml:space="preserve">연금　재정　전망</text>`)))
  assert.ok(chartSvg(ole(`<text x="1" y="2" xml:space="default">값</text>`)))
})

test("other xml:space values and unknown attributes are still refused", () => {
  assert.throws(() => chartSvg(ole(`<text x="1" y="2" xml:space="url(http://a)">값</text>`)))
  assert.throws(() => chartSvg(ole(`<text x="1" y="2" onload="x()">값</text>`)))
  assert.throws(() => chartSvg(ole(`<image href="http://a/b.png"/>`)))
})
