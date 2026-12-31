/** 변경 추적이 남은 문서의 patch: 지운 글이 섞인 문단·칸도 고치고, 지운 글과 추적 표지는 그대로 둔다. 종전엔 그런 문단을 모두 건너뛰었다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, patchHwpx } from "../src/index.js"
import { unpairedMarks, withoutTracked } from "../src/roundtrip/track-marks.js"

const D = (t: string, id = 1) => `<hp:deleteBegin Id="${id}" TcId="1"/>${t}<hp:deleteEnd Id="${id}" TcId="1"/>`
const I = (t: string, id = 2) => `<hp:insertBegin Id="${id}" TcId="2"/>${t}<hp:insertEnd Id="${id}" TcId="2"/>`
const marks = (xml: string): string => [...xml.matchAll(/<hp:(?:delete|insert)(?:Begin|End)\b[^>]*>/g)].map(m => m[0]).join("")
const section = async (buf: Uint8Array): Promise<string> => (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")
const md = async (buf: Uint8Array): Promise<string> => { const r = await parse(Buffer.from(buf)); assert.ok(r.success); return r.markdown }

async function doc(src: string, ...edits: Array<[string, string]>): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(src))
  let xml = await zip.file("Contents/section0.xml")!.async("string")
  for (const [a, b] of edits) { assert.ok(xml.includes(a), a); xml = xml.replace(a, b) }
  zip.file("Contents/section0.xml", xml)
  return zip.generateAsync({ type: "uint8array" })
}

const LINE = "앞말 가운데 뒷말\n", TABLE = "| 가 | 나 |\n| --- | --- |\n| 다 | 뒷말 |\n| 라 | 끝말 |\n"
describe("지운 글이 섞인 문단·칸 고치기", () => {
  for (const [name, src, from, to, a, b] of [
    ["지운 글 뒤의 글", LINE, "뒷말", D("옛말") + "뒷말", "뒷말", "새말"],
    ["지운 글 앞의 글", LINE, "뒷말", "뒷말" + D("옛말"), "앞말", "새말"],
    ["지우고 바꿔 쓴 글", LINE, "가운데", D("옛말") + I("가운데"), "가운데", "중간"],
    ["굵은 글이 있는 문단", "앞말 **굵은 글** 뒷말\n", "뒷말", D("옛말") + "뒷말", "뒷말", "새말"],
    ["표 칸", TABLE, "뒷말", D("옛말") + I("뒷말"), "뒷말", "새말"],
    ["글을 모두 지운 칸", TABLE, "뒷말", D("옛말"), "| 다 |  |", "| 다 | 새말 |"],
  ]) {
    it(name, async () => {
      const buf = await doc(src, [from, to]), want = (await md(buf)).replace(a, b)
      const r = await patchHwpx(buf, want)
      assert.ok(r.success && r.data, r.error)
      assert.deepEqual(r.skipped, [])
      assert.equal(await md(r.data), want)
      const xml = await section(r.data)
      assert.equal(marks(xml), marks(await section(buf)))
      assert.ok(xml.includes("옛말"))
    })
  }

  it("새 문단·새 행은 견본의 지운 글과 표지를 복제하지 않는다", async () => {
    const buf = await doc(`머리 글\n\n${LINE}\n${TABLE}`, ["뒷말", D("옛말") + "뒷말"], ["끝말", D("옛 칸", 3) + "끝말"])
    const want = (await md(buf)).replace("앞말 가운데 뒷말\n", "앞말 가운데 뒷말\n\n새 문단\n").replace("| 라 | 끝말 |", "| 라 | 끝말 |\n| 마 | 새 칸 |")
    const r = await patchHwpx(buf, want)
    assert.ok(r.success && r.data, r.error)
    assert.equal(await md(r.data), want)
    assert.equal(marks(await section(r.data)), marks(await section(buf)))
  })

  it("다른 문단까지 이어지는 지운 구간: 문단을 지워도 표지 짝이 남고, 그 구간 안에는 새 문단을 넣지 않는다", async () => {
    const buf = await doc("첫 문단 글\n\n둘째 문단 글\n\n셋째 문단 글\n\n넷째 문단 글\n",
      ["둘째 문단 글", `둘째 문단 글<hp:deleteBegin Id="1" TcId="1"/>지운 끝`], ["셋째 문단 글", `지운 앞<hp:deleteEnd Id="1" TcId="1"/>셋째 문단 글`])
    const was = await md(buf)
    const cut = await patchHwpx(buf, was.replace("둘째 문단 글\n\n", ""))
    assert.ok(cut.success && cut.data, cut.error)
    assert.equal(unpairedMarks(await section(cut.data)), "")
    assert.match(await md(cut.data), /^첫 문단 글\s+셋째 문단 글\s+넷째 문단 글/)
    const add = await patchHwpx(buf, was.replace("둘째 문단 글\n", "둘째 문단 글\n\n새 문단\n"))
    assert.ok(add.success)
    assert.equal(add.applied, 0)
    assert.match(add.skipped.map(s => s.reason).join(), /변경 추적으로 지운 구간/)
  })
})

describe("변경 추적 표지 도구", () => {
  it("짝이 없는 표지를 찾는다", () => {
    assert.equal(unpairedMarks(D("가") + I("나")), "")
    assert.equal(unpairedMarks(`<hp:deleteBegin Id="1"/>가<hp:deleteEnd Id="2"/>`), "/delete:2 delete:1")
  })
  it("지운 글과 표지만 뺀다", () => {
    assert.equal(withoutTracked(`<hp:run><hp:t>가${D("나<hp:tab/>다")}${I("라")}</hp:t></hp:run>`), "<hp:run><hp:t>가라</hp:t></hp:run>")
    assert.equal(withoutTracked(`<hp:run><hp:ctrl><hp:deleteBegin Id="1"/></hp:ctrl><hp:t>가</hp:t></hp:run><hp:run><hp:ctrl><hp:deleteEnd Id="1"/></hp:ctrl><hp:t a="&gt;">나</hp:t></hp:run>`),
      `<hp:run><hp:t></hp:t></hp:run><hp:run><hp:t a="&gt;">나</hp:t></hp:run>`)
  })
})
