/** 글을 내지 않는 표지(형광펜·제목 표시·숨은 붙임표·변경 추적)가 문단의 굵게·기울임 표시를 없애지 않는다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, patchHwpx } from "../src/index.js"

const SRC = "앞말 **굵은 글** 뒷말\n\n| 항목 | 내용 |\n| --- | --- |\n| 가 | 보통 **강조** 끝 |\n"
const D = (t: string) => `<hp:deleteBegin Id="1" TcId="1"/>${t}<hp:deleteEnd Id="1" TcId="1"/>`

async function doc(edit: (xml: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(SRC))
  const xml = await zip.file("Contents/section0.xml")!.async("string"), next = edit(xml)
  assert.notEqual(next, xml, "시험 문서를 고치지 못함")
  zip.file("Contents/section0.xml", next)
  return zip.generateAsync({ type: "arraybuffer" })
}
const md = async (buf: ArrayBuffer): Promise<string> => { const r = await parse(buf); assert.ok(r.success); return r.markdown }
const cases: Array<[string, (t: string) => string]> = [
  ["형광펜", t => `<hp:markpenBegin color="#FFFF00"/>${t}<hp:markpenEnd/>`],
  ["제목 표시", t => `<hp:titleMark ignore="1"/>${t}`],
  ["숨은 붙임표", t => `${t[0]}<hp:hypen/>${t.slice(1)}`],
  ["지운 글이 앞에", t => D("지운 <hp:tab/>글") + t],
  ["지운 글이 뒤에", t => t + D("지운<hp:lineBreak/>글")],
  ["넣은 글", t => `<hp:insertBegin Id="2" TcId="2"/>${t}<hp:insertEnd Id="2" TcId="2"/>`],
]

describe("글 없는 표지가 있는 문단의 강조", () => {
  for (const [name, wrap] of cases) {
    for (const word of ["굵은 글", "강조", "앞말", "보통"]) {
      it(`${name}: ${word}`, async () => {
        assert.equal(await md(await doc(x => x.replace(word, wrap(word)))), await md(await markdownToHwpx(SRC) as ArrayBuffer))
      })
    }
  }

  it("앞 문단에서 시작한 지운 구간이 문단 가운데서 끝나도 남은 글의 강조만 낸다", async () => {
    const buf = await doc(x => x.replace("앞말", `<hp:deleteBegin Id="1" TcId="1"/>앞말`).replace("굵은 글", `굵은<hp:deleteEnd Id="1" TcId="1"/> 글`))
    assert.match(await md(buf), /^\*\*글\*\* 뒷말/)
  })

  it("지운 표지만 다른 강조 문단을 patch 로 고쳐도 표지와 지운 글이 남는다", async () => {
    const buf = await doc(x => x.replace("뒷말", D("옛말") + "뒷말"))
    const before = await md(buf)
    const r = await patchHwpx(new Uint8Array(buf), before.replace("뒷말", "새말"))
    assert.ok(r.success && r.data)
    const xml = await (await JSZip.loadAsync(r.data)).file("Contents/section0.xml")!.async("string")
    assert.ok(xml.includes(D("옛말")), "지운 글과 표지는 그대로")
    assert.match(await md(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength) as ArrayBuffer), /앞말 \*\*굵은 글\*\* 새말/)
  })
})
