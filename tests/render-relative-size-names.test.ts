import { it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { absoluteSizes } from "../src/render/section-prep.js"

it("render: 크기 기준 이름이 constructor·toString 이어도 크기를 바꾸지 않는다(종전 NaN)", () => {
  const root = createXmlParser().parseFromString(`<sec><sz width="5000" widthRelTo="constructor" height="700" heightRelTo="toString"/><sz width="5000" widthRelTo="PAPER" height="700"/></sec>`, "text/xml").documentElement as unknown as Element
  absoluteSizes(root, { PW: 60000, PH: 80000, BODY_W: 40000, BODY_H: 70000 } as Parameters<typeof absoluteSizes>[1])
  assert.deepEqual(Array.from(root.getElementsByTagName("sz")).map(e => [e.getAttribute("width"), e.getAttribute("height")]), [["5000", "700"], ["30000", "700"]])
})
