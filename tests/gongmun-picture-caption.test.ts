/** 공문서의 그림 아래 설명 줄("그림 1. 전경")은 가운데: 왼쪽에 놓여 가운데 그림과 어긋났다 (실문서 본문 설명 줄 39건 모두 가운데) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

/** 글이 든 문단(그림은 "pic")의 정렬과 다음 문단과 함께 */
async function shape(md: string, preset: "report" | "official" | "gaejosik", find: string): Promise<{ align?: string; keep?: string }> {
  const zip = await JSZip.loadAsync(Buffer.from(await markdownToHwpx(md, { gongmun: { preset } })))
  const sec = await zip.file("Contents/section0.xml")!.async("string"), head = await zip.file("Contents/header.xml")!.async("string")
  const at = sec.indexOf(find === "pic" ? "<hp:pic" : find)
  assert.ok(at > 0, `${find} 이 없다`)
  const id = /paraPrIDRef="(\d+)"/.exec(sec.slice(sec.lastIndexOf("<hp:p ", at)))![1]
  const pr = new RegExp(`<hh:paraPr id="${id}"[\\s\\S]*?</hh:paraPr>`).exec(head)![0]
  return { align: /<hh:align horizontal="(\w+)"/.exec(pr)?.[1], keep: /keepWithNext="(\d)"/.exec(pr)?.[1] }
}

describe("공문서의 그림 설명 줄", () => {
  for (const preset of ["report", "official", "gaejosik"] as const) {
    for (const caption of ["그림 1. 전경", "[사진 2] 점검 후", "**그림 1-2. 배치도**"]) {
      it(`${preset}: ${caption}`, async () => {
        const md = `# 결과 보고\n\n![전경](${PNG})\n\n${caption}\n\n본문 문장입니다.\n`
        const text = caption.replace(/\*/g, "")
        assert.equal((await shape(md, preset, text)).align, "CENTER")
        const pic = await shape(md, preset, "pic")
        assert.equal(pic.align, "CENTER")
        // 개조식은 문단 모양 번호가 고정이라 다음 문단과 함께를 걸지 않는다 (표 제목 줄과 같다)
        if (preset !== "gaejosik") assert.equal(pic.keep, "1")
      })
    }
    it(`${preset}: 그림 아래의 보통 문장과 그림 없는 줄은 그대로`, async () => {
      const plain = await shape("# 결과 보고\n\n본문 문장입니다.\n", preset, "본문 문장입니다.")
      for (const t of ["사진 3장을 붙임으로 보냄", "그림 1과 같이 배치한다.", "전경 사진"])
        assert.equal((await shape(`# 결과 보고\n\n![전경](${PNG})\n\n${t}\n`, preset, t)).align, plain.align, t)
      assert.equal((await shape("# 결과 보고\n\n앞 문장\n\n그림 1. 전경\n", preset, "그림 1. 전경")).align, plain.align)
    })
  }
  it("목록 사이의 그림과 설명 줄은 뒤 항목의 번호와 단계를 끊지 않는다", async () => {
    const texts = async (md: string) => {
      const zip = await JSZip.loadAsync(Buffer.from(await markdownToHwpx(md, { gongmun: { preset: "official" } })))
      const sec = await zip.file("Contents/section0.xml")!.async("string")
      return [...sec.matchAll(/<hp:p [\s\S]*?<\/hp:p>/g)].map(m => [...m[0].matchAll(/<hp:t>([\s\S]*?)<\/hp:t>/g)].map(t => t[1].replace(/<[^>]+>/g, " ")).join("")).filter(t => /항목/.test(t)).map(t => t.replace(/\s+/g, " ").trim())
    }
    const list = (between: string) => `# 결과 보고\n\n## 사진\n\n- 첫 항목\n\n${between}- 둘째 항목\n  - 아래 항목\n`
    const plain = await texts(list(""))
    assert.match(plain[1], /^나\./)
    assert.deepEqual(await texts(list(`![전경](${PNG})\n\n`)), plain)
    assert.deepEqual(await texts(list(`![전경](${PNG})\n\n그림 1. 전경\n\n`)), plain)
    // 서술 문단은 종전대로 새로 센다
    assert.match((await texts(list("중간에 쓴 설명 문장입니다.\n\n")))[1], /^가\./)
  })
})
