/** 101차: 머리말·꼬리말·문서 제목에 든 `$1`·`$&` 를 치환 기호로 읽어 XML 이 깨지거나 글이 바뀌던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, buildAgencyPack, loadAgencyPack, packTemplate, type MarkdownToHwpxOptions } from "../src/index.js"
import { checkHwpx } from "./helpers/hwpx-check.js"

const gen = async (md: string, o?: MarkdownToHwpxOptions): Promise<Uint8Array> => new Uint8Array(await markdownToHwpx(md, o))
const part = async (buf: Uint8Array, name: string): Promise<string> => (await JSZip.loadAsync(buf)).file(name)!.async("string")

describe("글에 든 $ 는 치환 기호가 아니다", () => {
  const header = "예산 $1,000 $& $$ $` $' 끝"
  for (const preset of [undefined, "official", "report", "ministry", "gaejosik", "press"] as const) {
    it(`머리말·꼬리말: ${preset ?? "범용"}`, async () => {
      const buf = await gen("# 제목\n\n본문", { page: { header, footer: header }, ...(preset ? { gongmun: { preset } } : {}) })
      assert.deepEqual(checkHwpx(buf), [])
      const xml = await part(buf, "Contents/section0.xml")
      assert.equal(xml.split("예산 $1,000 $&amp; $$ $` $' 끝").length - 1, 2)
    })
  }
  it("첫 블록이 표·목록이어도 같다", async () => {
    for (const md of ["| 가 | 나 |\n|---|---|\n| 1 | 2 |", "- 항목", "<table><tr><td>가</td><td>나</td></tr></table>", ""]) {
      const buf = await gen(md, { page: { header } })
      assert.deepEqual(checkHwpx(buf), [], md)
      assert.ok((await part(buf, "Contents/section0.xml")).includes("예산 $1,000"), md)
    }
  })
  it("견본 모드의 문서 정보 제목", async () => {
    const template = await gen("# 견본 제목\n\n본문", { gongmun: { preset: "report" } })
    const zip = await JSZip.loadAsync(template)
    const hpf = (await zip.file("Contents/content.hpf")!.async("string")).replace("<opf:metadata>", "<opf:metadata>\n    <opf:title>옛 제목</opf:title>")
    zip.file("Contents/content.hpf", hpf)
    const buf = await gen("# 예산 $& $$ $1 안\n\n본문", { template: await zip.generateAsync({ type: "uint8array" }) })
    assert.ok((await part(buf, "Contents/content.hpf")).includes("<opf:title>예산 $&amp; $$ $1 안</opf:title>"))
  })
  it("기관팩 견본의 문단을 갈아 끼울 때", async () => {
    const doc = (t: string): Promise<Uint8Array> => gen(`# 사업 계획\n\n- □ ${t}\n  - 세부 $& $1 내용\n\n본문 $$ 문단`, { gongmun: { preset: "report" } })
    const { pack } = await buildAgencyPack("시험", [{ data: await doc("첫째 $&") }, { data: await doc("둘째 $1") }, { data: await doc("셋째 $$") }])
    const tpl = packTemplate(await loadAgencyPack(pack))
    // 팩에 든 견본도 한글 파일이다: mimetype 은 압축하지 않는다(종전엔 다시 묶으며 눌렸다)
    assert.deepEqual(checkHwpx(tpl), [])
    assert.deepEqual(checkHwpx(await gen("# 새 제목\n\n- 항목", { template: tpl })), [])
  })
})
