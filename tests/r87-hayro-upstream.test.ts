/**
 * hayro 를 upstream 078e44a6(0.10.0 뒤)으로 올리며 배워 온 수정:
 * 내용 스트림 사이 짝 없는 닫는 구분자(`)` `]` `}` `{` `>`)를 건너뛴다(그 뒤 글이 빠지던 것), `stream` 뒤 줄 끝 앞 공백을 허용한다,
 * /Annots 의 사전이 아닌 항목(null)에서 주석 읽기를 끝내지 않는다. Type3 글꼴은 긋기 모드(Tr 1)도 채우기로 넘긴다(그림자 해석기와 엔진이 같아야 한다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { openHayro } from "../src/pdf/hayro.js"
import { hayroTextPage } from "../src/pdf/hayro-text.js"
import { parse } from "../src/index.js"
import { FONT, HELLO, ab, build, page, partial, stream } from "./review63-pdf-helpers.js"

const BEFORE = "BT /F1 12 Tf 72 760 Td (Before line) Tj ET\n"
const CATALOG = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"]
const one = (content: string) => build([...CATALOG, page(), stream(Buffer.from(content)), FONT])
const texts = async (b: Buffer) => hayroTextPage(await openHayro(new Uint8Array(b)), 1).items.map(it => it.str).join("|")

test("내용 스트림 사이 짝 없는 닫는 구분자를 건너뛰고 뒤 글을 읽는다", async () => {
  for (const bad of [") q Q", "] TJ", "} { > q Q", ") ] } (Mid) Tj"]) {
    const r = await parse(ab(one(`${BEFORE}${bad}\n${HELLO}`)), { ocr: false })
    assert.ok(r.success, r.success ? "" : r.error)
    assert.match(r.markdown, /Before line/)
    assert.match(r.markdown, /Hello world/, `${JSON.stringify(bad)}: ${JSON.stringify(r.markdown)}`)
    assert.ok(!partial(r, /읽을 수 없는/), `${bad}: ${JSON.stringify(r.warnings)}`)
  }
})

test("stream 낱말 뒤 줄 끝 앞에 공백이 있어도 내용 스트림을 읽는다", async () => {
  const content = Buffer.from(HELLO)
  const s = Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream  \t\n`, "latin1"), content, Buffer.from("\nendstream")])
  const r = await parse(ab(build([...CATALOG, page(), s, FONT])), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
})

test("/Annots 앞쪽 항목이 사전이 아니어도 뒤 주석의 appearance 글과 링크를 읽는다", async () => {
  const ap = "BT /F1 12 Tf 2 4 Td (Annot text) Tj ET"
  const b = build([...CATALOG,
    page(" /Annots [null 6 0 R 7 0 R]"), stream(Buffer.from(HELLO)), FONT,
    `<< /Type /Annot /Subtype /FreeText /Rect [100 500 300 520] /AP << /N 8 0 R >> >>`,
    "<< /Type /Annot /Subtype /Link /Rect [72 715 160 735] /A << /S /URI /URI (https://example.org/r87) >> >>",
    stream(Buffer.from(ap), [], "/Type /XObject /Subtype /Form /BBox [0 0 200 20] /Resources << /Font << /F1 5 0 R >> >>")])
  assert.match(await texts(b), /Annot text/)
  const doc = await openHayro(new Uint8Array(b))
  assert.deepEqual(doc.links(0).map(l => l.uri), ["https://example.org/r87"])
})

test("Type3 글꼴 글을 긋기 모드(Tr 1·2)로 찍어도 쪽을 읽는다", async () => {
  // 글리프 a: d1 사각형. ToUnicode 없이 /Differences 이름 a → 글자 a
  const glyph = "500 0 0 0 500 500 d1 0 0 500 500 re f"
  const b = build([...CATALOG, page(), stream(Buffer.from(`BT /F1 12 Tf 1 Tr 72 720 Td (aa) Tj 2 Tr (a) Tj 0 Tr (a) Tj ET\n`)),
    "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 500 500] /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 97 /LastChar 97 /Widths [500]"
    + " /Encoding << /Type /Encoding /Differences [97 /a] >> /CharProcs << /a 6 0 R >> >>",
    stream(Buffer.from(glyph))])
  const r = await parse(ab(b), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /aaaa/)
  assert.deepEqual((r.warnings ?? []).filter(w => /파싱 실패|plan/.test(w.message)), [])
})
