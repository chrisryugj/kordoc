/**
 * 53차 리뷰 M1: 세션 문단 편집이 IR 이스케이프(리터럴 $ 는 \$, 태그 꼴 글자 "<u>" 는 \<u>)와 첨자 표지(<sup>)를 원문 글과 맞대지 못해
 * 문단을 통째로 다시 썼다. 블록 글을 고쳐 넘기면 역슬래시·태그가 본문 글자로 들어가고, 평문을 넘기면 고친 글이 첫 run 에 몰려
 * 다음 run 이 비었고, 같은 평문을 넘겨도 바뀐 게 없는데 applied 1 로 다시 썼다. 바이트는 모두 합성
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, HwpxSession } from "../src/index.js"

/** kordoc 생성 문서의 첫 문단(구역 정의)은 두고 본문을 갈아 끼운다. charPr 에 첨자·밑줄을 단다 */
async function mkHwpx(body: string, opts: { sup?: string; underline?: string } = {}): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("머리 문단"))
  const x = await zip.file("Contents/section0.xml")!.async("string")
  const firstEnd = x.indexOf("</hp:p>") + "</hp:p>".length
  zip.file("Contents/section0.xml", x.slice(0, firstEnd) + "\n" + body + "\n</hs:sec>")
  let h = await zip.file("Contents/header.xml")!.async("string")
  if (opts.sup) h = h.replace(new RegExp(`(<hh:charPr id="${opts.sup}"[^>]*>)`), "$1<hh:supscript/>")
  if (opts.underline) h = h.replace(new RegExp(`(<hh:charPr id="${opts.underline}"[^>]*>)`), `$1<hh:underline type="BOTTOM" shape="SOLID" color="#000000"/>`)
  zip.file("Contents/header.xml", h)
  return new Uint8Array(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }))
}

/** 머리 문단 뒤 본문 (줄 배치 캐시 뺌) */
async function body(u8: Uint8Array): Promise<string> {
  const x = await (await JSZip.loadAsync(u8)).file("Contents/section0.xml")!.async("string")
  return x.slice(x.indexOf("</hp:p>") + "</hp:p>".length).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/\s*<\/hs:sec>\s*$/, "").trim()
}

const run = (id: number, t: string) => `<hp:run charPrIDRef="${id}"><hp:t>${t}</hp:t></hp:run>`
const para = (...runs: string[]) => `<hp:p paraPrIDRef="0" styleIDRef="0">${runs.join("")}</hp:p>`

/** 마지막 블록(편집 대상 문단)을 newText 로 고친 결과와 다시 연 세션의 같은 블록 글 */
async function editLast(u8: Uint8Array, newText: (blockText: string) => string) {
  const s = await HwpxSession.open(u8)
  const bi = s.blocks.length - 1
  const res = await s.patchBlocks([{ blockIndex: bi, newText: newText(s.blocks[bi].text!) }])
  assert.ok(res.success, res.error)
  const again = await HwpxSession.open(res.data!)
  return { res, xml: await body(res.data!), text: again.blocks[again.blocks.length - 1].text }
}

describe("세션 문단 편집은 IR 이스케이프를 원문과 같은 평문으로 맞댄다 (53차 M1)", () => {
  const dollar = () => mkHwpx(para(run(0, "수수료는 $5 "), run(1, "이다.")))
  const DOLLAR_OUT = `${para(run(0, "수수료는 $5 "), run(1, "입니다."))}`

  it("블록 글(\\$5)의 끝 낱말만 고쳐 넘기면 역슬래시 없이 끝 run 만 고친다", async () => {
    const { res, xml, text } = await editLast(await dollar(), t => {
      assert.equal(t, "수수료는 \\$5 이다.")
      return t.replace("이다.", "입니다.")
    })
    assert.equal(res.applied, 1)
    assert.deepEqual(res.skipped, [])
    assert.equal(xml, DOLLAR_OUT)
    assert.equal(text, "수수료는 \\$5 입니다.")
  })

  it("평문($5)을 넘겨도 글자 모양 0 run 에 몰지 않고 끝 run 만 고친다", async () => {
    const { res, xml } = await editLast(await dollar(), () => "수수료는 $5 입니다.")
    assert.equal(res.applied, 1)
    assert.equal(xml, DOLLAR_OUT)
  })

  it("블록 글과 같은 평문은 무변경: 다시 쓰지 않고 바이트 그대로", async () => {
    const u8 = await dollar()
    const s = await HwpxSession.open(u8)
    const res = await s.patchBlocks([{ blockIndex: s.blocks.length - 1, newText: "수수료는 $5 이다." }])
    assert.ok(res.success)
    assert.equal(res.applied, 0)
    assert.deepEqual(res.skipped, [])
    assert.deepEqual(res.data, u8)
  })

  it("위첨자 문단: 블록 글(<sup>)을 고쳐 넘기든 평문을 넘기든 태그를 글자로 쓰지 않고 첨자 run 을 둔다", async () => {
    const doc = await mkHwpx(para(run(0, "면적 10 m"), run(2, "2"), run(0, " 이다.")), { sup: "2" })
    const OUT = para(run(0, "면적 10 m"), run(2, "2"), run(0, " 입니다."))
    const a = await editLast(doc, t => {
      assert.equal(t, "면적 10 m<sup>2</sup> 이다.")
      return t.replace("이다.", "입니다.")
    })
    assert.equal(a.res.applied, 1)
    assert.equal(a.xml, OUT)
    assert.equal(a.text, "면적 10 m<sup>2</sup> 입니다.")
    const b = await editLast(doc, () => "면적 10 m2 입니다.")
    assert.equal(b.xml, OUT)
    // 첨자 글자만 고친 평문은 첨자 run 안에서 고친다
    const c = await editLast(doc, () => "면적 10 m3 이다.")
    assert.equal(c.xml, para(run(0, "면적 10 m"), run(2, "3"), run(0, " 이다.")))
    const s = await HwpxSession.open(doc)
    const same = await s.patchBlocks([{ blockIndex: s.blocks.length - 1, newText: "면적 10 m2 이다." }])
    assert.equal(same.applied, 0)
    assert.deepEqual(same.data, doc)
  })

  it("원문 글자 \"<u>\"(IR \\<u>) 가 든 문단도 역슬래시 없이 끝 run 만 고친다", async () => {
    const doc = await mkHwpx(para(run(0, "글자 &lt;u&gt; 표지 "), run(1, "이다.")))
    const { res, xml, text } = await editLast(doc, t => {
      assert.equal(t, "글자 \\<u> 표지 이다.")
      return t.replace("이다.", "입니다.")
    })
    assert.equal(res.applied, 1)
    assert.equal(xml, para(run(0, "글자 &lt;u&gt; 표지 "), run(1, "입니다.")))
    assert.equal(text, "글자 \\<u> 표지 입니다.")
  })

  it("밑줄 run 은 IR 글에 표지가 없어(span) 같은 결함이 아니다: 고친 run 만 바뀐다", async () => {
    const doc = await mkHwpx(para(run(0, "앞 글 "), run(2, "밑줄 글"), run(0, " 끝.")), { underline: "2" })
    const { res, xml } = await editLast(doc, t => {
      assert.equal(t, "앞 글 밑줄 글 끝.")
      return "앞 글 밑줄 글 끝입니다."
    })
    assert.equal(res.applied, 1)
    assert.equal(xml, para(run(0, "앞 글 "), run(2, "밑줄 글"), run(0, " 끝입니다.")))
  })

  it("다시 읽은 글이 의도와 다르면(XML 이 받지 않는 글자) 그 편집은 건너뜀으로 알리고 원본을 둔다", async () => {
    const doc = await dollar()
    const s = await HwpxSession.open(doc)
    const bi = s.blocks.length - 1
    const res = await s.patchBlocks([{ blockIndex: bi, newText: "수수료는 $5 입\u0001니다." }])
    assert.ok(res.success, res.error)
    assert.equal(res.applied, 0)
    assert.equal(res.skipped.length, 1)
    assert.match(res.skipped[0].reason, /다시 읽은 글이 편집과 다름/)
    assert.deepEqual(res.data, doc)
    assert.equal(s.blocks[bi].text, "수수료는 \\$5 이다.")
  })

  it("검증에 걸린 편집만 빼고 같은 호출의 다른 편집은 적용한다", async () => {
    const doc = await mkHwpx(para(run(0, "수수료는 $5 "), run(1, "이다.")) + "\n" + para(run(0, "둘째 문단")))
    const s = await HwpxSession.open(doc)
    const a = s.blocks.findIndex(b => b.text === "수수료는 \\$5 이다.")
    const b = s.blocks.findIndex(b => b.text === "둘째 문단")
    const res = await s.patchBlocks([
      { blockIndex: a, newText: "수수료는 $5 입\u0001니다." },
      { blockIndex: b, newText: "둘째 문단 고침" },
    ])
    assert.ok(res.success, res.error)
    assert.equal(res.applied, 1)
    assert.equal(res.skipped.length, 1)
    assert.equal(s.blocks[a].text, "수수료는 \\$5 이다.")
    assert.equal(s.blocks[b].text, "둘째 문단 고침")
  })
})
