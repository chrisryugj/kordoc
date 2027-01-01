/**
 * 편집 세션(HwpxSession)에서 강제 줄바꿈이 든 문단·칸과 링크가 든 문단 고치기.
 *
 * 마크다운 전체를 받는 patchHwpx 는 이런 문단을 고치는데 세션은 모두 건너뛰고, 고칠 수 있는 칸도 못 고친다고 알렸다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { HwpxSession, markdownToHwpx, patchHwpx } from "../src/index.js"

const SEC = "Contents/section0.xml", BR = "<hp:lineBreak/>"
async function docOf(md: string, edit: (x: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  const xml = await zip.file(SEC)!.async("string"), out = edit(xml)
  assert.notEqual(out, xml, "시험 전제: 원문을 바꿨다")
  zip.file(SEC, Buffer.from(out, "utf8"))
  return zip.generateAsync({ type: "uint8array" })
}
const xmlOf = async (d: Uint8Array): Promise<string> => (await JSZip.loadAsync(d)).file(SEC)!.async("string")
const breaks = (xml: string): string => xml.replaceAll("‹줄›", BR)
const at = (s: HwpxSession, re: RegExp): number => s.blocks.findIndex(b => re.test(b.text ?? ""))

async function edit(doc: Uint8Array, re: RegExp, to: (t: string) => string) {
  const s = await HwpxSession.open(doc), i = at(s, re)
  const cap = s.capability(i), before = s.blocks[i].text!
  const res = await s.patchBlocks([{ blockIndex: i, newText: to(before) }])
  assert.ok(res.success, res.error)
  return { s, cap, before, res, after: s.blocks[i].text!, xml: await xmlOf(res.data!) }
}

describe("세션: 강제 줄바꿈이 든 문단", () => {
  const BODY = "머리 문단\n\n첫째 줄 글‹줄›둘째 줄 글‹줄›셋째 줄 글\n\n끝 문단"

  it("한 줄만 고치고 줄바꿈은 그대로 둔다", async () => {
    const { cap, before, res, after, xml } = await edit(await docOf(BODY, breaks), /둘째/, t => t.replace("둘째 줄", "고친 줄"))
    assert.equal(before, "첫째 줄 글\n둘째 줄 글\n셋째 줄 글")
    assert.equal(cap.capability, "text")
    assert.deepEqual([res.applied, res.skipped.length], [1, 0])
    assert.equal(after, "첫째 줄 글\n고친 줄 글\n셋째 줄 글")
    assert.match(xml, new RegExp(`첫째 줄 글${BR}고친 줄 글${BR}셋째 줄 글`))
  })

  it("줄을 더하거나 빼면 줄바꿈 요소도 그만큼 바뀐다", async () => {
    const doc = await docOf(BODY, breaks)
    const more = await edit(doc, /둘째/, t => `${t}\n넷째 줄 글`)
    assert.equal(more.after, "첫째 줄 글\n둘째 줄 글\n셋째 줄 글\n넷째 줄 글")
    assert.equal(more.xml.split(BR).length - 1, 3)
    const less = await edit(doc, /둘째/, t => t.replace("둘째 줄 글\n", ""))
    assert.equal(less.after, "첫째 줄 글\n셋째 줄 글")
    assert.equal(less.xml.split(BR).length - 1, 1)
  })

  it("줄 사이 빈 줄이 든 문단도 한 문단으로 고친다", async () => {
    const { cap, res, xml } = await edit(await docOf(BODY.replace("글‹줄›둘째", "글‹줄›‹줄›둘째"), breaks), /둘째/, t => t.replace("셋째", "마지막"))
    assert.equal(cap.capability, "text")
    assert.equal(res.applied, 1)
    assert.match(xml, new RegExp(`첫째 줄 글${BR}${BR}둘째 줄 글${BR}마지막 줄 글`))
  })

  for (const [name, lead] of [["빈칸", "  "], ["전각 빈칸", "\u3000"], ["탭", '<hp:tab width="4000" leader="0" type="1"/>']] as const) {
    it(`고친 줄의 앞 ${name}은 그대로다`, async () => {
      const { res, xml } = await edit(await docOf(BODY, x => breaks(x).replace(`${BR}둘째`, `${BR}${lead}둘째`)), /둘째/, t => t.replace("둘째", "고친"))
      assert.equal(res.applied, 1)
      assert.ok(xml.includes(`첫째 줄 글${BR}${lead}고친 줄 글${BR}셋째 줄 글`))
    })
  }

  it("줄 안의 굵은 run 은 나뉜 채로 남는다", async () => {
    const doc = await docOf("첫째 줄 글‹줄›**굵은 글** 보통 글", breaks)
    const { res, xml } = await edit(doc, /굵은/, t => t.replace("보통 글", "고친 글"))
    assert.equal(res.applied, 1)
    assert.match(xml, /<hp:t>굵은 글<\/hp:t>/)
    assert.equal(xml, (await xmlOf(doc)).replace("보통 글", "고친 글"))
  })

  it("마크다운 전체를 받는 patchHwpx 와 같은 바이트를 낸다", async () => {
    const doc = await docOf(BODY, breaks), s = await HwpxSession.open(doc)
    const whole = await patchHwpx(doc, s.markdown.replace("둘째 줄", "고친 줄"))
    const { res } = await edit(doc, /둘째/, t => t.replace("둘째 줄", "고친 줄"))
    assert.equal(whole.applied, 1)
    assert.deepEqual(Buffer.from(res.data!), Buffer.from(whole.data!))
  })

  it("같은 글을 다시 넣으면 바이트가 그대로다", async () => {
    const doc = await docOf(BODY, x => breaks(x).replace(`${BR}둘째`, `${BR}  둘째`))
    const { res } = await edit(doc, /둘째/, t => t)
    assert.deepEqual([res.applied, res.skipped.length], [0, 0])
    assert.deepEqual(Buffer.from(res.data!), Buffer.from(doc))
  })
})

describe("세션: 강제 줄바꿈이 든 칸", () => {
  it("고칠 수 있다고 알리고 실제로 고친다", async () => {
    const doc = await docOf("| 구분 | 내용 |\n| --- | --- |\n| 안내 | 첫째 줄 글‹줄›둘째 줄 글 |", breaks)
    const s = await HwpxSession.open(doc), bi = s.blocks.findIndex(b => b.type === "table")
    const text = s.blocks[bi].table!.cells[1][1].text
    assert.equal(text, "첫째 줄 글\n둘째 줄 글")
    assert.deepEqual(s.capability(bi).cells![1][1], { editable: true })
    const res = await s.patchBlocks([{ blockIndex: bi, cells: [{ row: 1, col: 1, text: text.replace("둘째", "고친") }] }])
    assert.deepEqual([res.applied, res.skipped.length], [1, 0])
    assert.match(await xmlOf(res.data!), new RegExp(`첫째 줄 글${BR}고친 줄 글`))
  })
})

describe("세션: 누리집 링크가 든 문단", () => {
  const LINK = "자세한 내용은 누리집([www.example.go.kr](http://www.example.go.kr))에서 확인합니다."
  const docWithLink = async (): Promise<Uint8Array> => new Uint8Array(await markdownToHwpx(`머리 문단\n\n${LINK}\n\n끝 문단`))

  it("글을 고치고 링크는 그대로 둔다", async () => {
    const { cap, before, res, after, xml } = await edit(await docWithLink(), /누리집/, t => t.replace("확인합니다", "볼 수 있습니다"))
    assert.match(before, /\]\(http:\/\/www\.example\.go\.kr\)/, "시험 전제: 읽은 글에 링크 표기가 있다")
    assert.equal(cap.capability, "text")
    assert.deepEqual([res.applied, res.skipped.length], [1, 0])
    assert.equal(after, before.replace("확인합니다", "볼 수 있습니다"))
    assert.match(xml, /type="HYPERLINK"/)
  })

  it("같은 글이 둘이면 고른 문단만 고친다", async () => {
    const s = await HwpxSession.open(new Uint8Array(await markdownToHwpx(`머리 문단\n\n${LINK}\n\n가운데 문단\n\n${LINK}\n\n끝 문단`)))
    const both = s.blocks.flatMap((b, i) => (/누리집/.test(b.text ?? "") ? [i] : []))
    assert.equal(both.length, 2)
    const res = await s.patchBlocks([{ blockIndex: both[1], newText: s.blocks[both[1]].text!.replace("확인", "조회") }])
    assert.equal(res.applied, 1)
    assert.deepEqual(both.map(i => /조회/.test(s.blocks[i].text!)), [false, true])
  })

  it("링크 주소를 바꾼 편집은 건너뛰고 바이트를 그대로 둔다", async () => {
    const doc = await docWithLink()
    const { res } = await edit(doc, /누리집/, t => t.replace("http://www.example.go.kr", "http://www.example.kr"))
    assert.deepEqual([res.applied, res.skipped.length], [0, 1])
    assert.deepEqual(Buffer.from(res.data!), Buffer.from(doc))
  })
})
