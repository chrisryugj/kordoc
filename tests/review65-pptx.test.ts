/** 65회차: PPTX 자동 번호·Symbol 글꼴·읽지 못한 슬라이드·개체 틀 조회 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { NS, REL, pptx, pptxOf, shape, slide } from "./review58-pptx.js"
import { budget } from "./time-budget.js"

async function markdown(file: ArrayBuffer): Promise<string> {
  const r = await parse(file)
  assert.ok(r.success, r.success ? "" : r.error)
  return r.markdown
}

/** 문단: 수준·글머리 XML */
const para = (text: string, bu = "<a:buNone/>", lvl = 0) => `<a:p><a:pPr lvl="${lvl}">${bu}</a:pPr><a:r><a:t>${text}</a:t></a:r></a:p>`
const num = (type = "arabicPeriod", startAt?: number) => `<a:buAutoNum type="${type}"${startAt ? ` startAt="${startAt}"` : ""}/>`

describe("PPTX 자동 번호 세기", () => {
  it("한 수준 아래의 글머리 없는 설명은 번호를 끊지 않고, 같은 수준이면 새로 센다", async () => {
    const md = await markdown(await pptx(slide(shape(2, [
      para("목적", num()), para("목적 설명", undefined, 1),
      para("대상", num()), para("개인", num("arabicParenR"), 1), para("개인 설명", undefined, 2), para("단체", num("arabicParenR"), 1), para("대상 설명", undefined, 1), para("기타", num("arabicParenR"), 1),
      para("방법", num()), para("소제목"), para("처음", num()),
    ].join("")))))
    assert.deepEqual(md.split("\n").filter(Boolean).map(l => l.trim()), [
      "1. 목적", "목적 설명", "2. 대상", "1) 개인", "개인 설명", "2) 단체", "대상 설명", "1) 기타", "3. 방법", "소제목", "1. 처음",
    ])
  })

  it("발표자 노트도 본문과 같은 번호 체계·시작 번호로", async () => {
    const notes = `<p:notes ${NS}><p:cSld><p:spTree>${shape(2, para("점검", num(undefined, 5)) + para("설명", undefined, 1) + para("보고", num(undefined, 5)) + para("가 안", num("alphaUcPeriod"), 1) + para("나 안", num("alphaUcPeriod"), 1), "body")}</p:spTree></p:cSld></p:notes>`
    const rel = `<Relationship Id="n" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/>`
    const md = await markdown(await pptx(slide(shape(2, para("본문"))), rel, { "ppt/notesSlides/notesSlide1.xml": notes }))
    assert.equal(md, "본문\n\n> 발표자 노트:\n> \n> 5. 점검\n> \n> 설명\n> \n> 6. 보고\n>    A. 가 안\n>    B. 나 안")
    const paren = notes.replace(/arabicPeriod/g, "arabicParenBoth")
    assert.match(await markdown(await pptx(slide(shape(2, para("본문"))), rel, { "ppt/notesSlides/notesSlide1.xml": paren })), /> 발표자 노트:\n> \n> \(5\) 점검/)
  })

  it("표 칸 안 번호 문단은 칸 글 앞에 번호를, 글머리표 문단은 '- ' 를 단다 (DOCX 칸과 같게)", async () => {
    const cell = (body: string) => `<a:tc><a:txBody><a:bodyPr/>${body}</a:txBody></a:tc>`
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="t"><a:tbl><a:tblGrid/>`
      + `<a:tr>${cell(para("구분"))}${cell(para("절차"))}</a:tr><a:tr>${cell(para("신청"))}${cell(para("작성", num(undefined, 3)) + para("제출", num(undefined, 3)) + para("붙임", '<a:buChar char="•"/>'))}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    assert.match(await markdown(await pptx(slide(table))), /\| 신청 \| 3\. 작성<br>4\. 제출<br>- 붙임 \|/)
  })

  it("표 칸 글머리표: 글머리를 적지 않은 문단·buNone 은 그대로, 그림 글머리표(buBlip)도 표지, 링크·첨자 앞에도", async () => {
    const cell = (body: string) => `<a:tc><a:txBody><a:bodyPr/>${body}</a:txBody></a:tc>`
    const char = '<a:buFont typeface="Arial"/><a:buChar char="•"/>'
    const body = para("준비물") + para("시약", char) + para("장갑", '<a:buBlip><a:blip r:embed="b"/></a:buBlip>', 1) + `<a:p><a:pPr>${char}</a:pPr></a:p>` + para("끝", "<a:buNone/>")
      + `<a:p><a:pPr>${char}</a:pPr><a:r><a:rPr><a:hlinkClick r:id="h"/></a:rPr><a:t>자료</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>1)</a:t></a:r></a:p>`
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="t"><a:tbl><a:tblGrid/>`
      + `<a:tr>${cell(para("구분"))}${cell(para("내용"))}</a:tr><a:tr>${cell(para("실습"))}${cell(body)}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    const rel = `<Relationship Id="h" Type="${REL}/hyperlink" Target="https://example.com/a" TargetMode="External"/>`
    assert.match(await markdown(await pptx(slide(table), rel)),
      /\| 실습 \| 준비물<br>- 시약<br>- 장갑<br>끝<br>- \[자료\]\(https:\/\/example\.com\/a\)<sup>1\)<\/sup> \|/)
  })
})

describe("PPTX Symbol 글꼴 글자", () => {
  it("a:sym(없으면 a:latin)이 Symbol 인 U+F0xx 는 Symbol 글꼴표로, 다른 글꼴은 종전대로 Wingdings 로", async () => {
    const run = (text: string, font = "") => `<a:r><a:rPr>${font}</a:rPr><a:t>${text}</a:t></a:r>`
    const symbol = '<a:latin typeface="맑은 고딕"/><a:sym typeface="Symbol" pitchFamily="18"/>'
    const body = run("pH ") + run("\uf0a3", symbol) + run(" 7, 25") + run("\uf0b0C \uf0b1", symbol) + run(" 2, ") + run("\uf06d", '<a:latin typeface="Symbol"/>')
      + run("m, ") + run("\uf0b3", symbol) + run(" 95% ") + run("\uf0e0", '<a:sym typeface="Wingdings"/>') + run(" ") + run("\uf0fc")
    assert.equal(await markdown(await pptx(slide(shape(2, `<a:p>${body}</a:p>`)))), "pH ≤ 7, 25°C ± 2, μm, ≥ 95% → ✔")
  })
})

describe("PPTX 읽지 못한 슬라이드", () => {
  const three = () => pptxOf(["첫 장", "둘째 장", "셋째 장"].map(t => [slide(shape(2, para(t)))]))
  /** 파트 이름을 바꾸거나(새 이름) 뺀(null) 사본 */
  async function renamed(file: ArrayBuffer, to: (name: string) => string | null): Promise<ArrayBuffer> {
    const src = await JSZip.loadAsync(file), out = new JSZip()
    for (const [name, f] of Object.entries(src.files)) { const n = to(name); if (n && !f.dir) out.file(n, await f.async("uint8array")) }
    return out.generateAsync({ type: "arraybuffer" })
  }
  it("파트가 없는 장은 경고하고 쪽 자리를 지킨다: 종전엔 경고 없이 빠지고 뒤 장 쪽 번호가 당겨졌다", async () => {
    const r = await parse(await renamed(await three(), n => (n === "ppt/slides/slide2.xml" ? null : n)))
    assert.ok(r.success)
    assert.equal(r.pageCount, 3)
    assert.deepEqual(r.blocks.map(b => [b.pageNumber, b.text]), [[1, "첫 장"], [3, "셋째 장"]])
    assert.deepEqual(r.warnings?.map(w => [w.page, w.code]), [[2, "PARTIAL_PARSE"]])
  })
  it("ZIP 안 이름이 대소문자만 다른 슬라이드는 읽는다(OPC 파트 이름은 대소문자를 가리지 않는다)", async () => {
    const r = await parse(await renamed(await three(), n => n.replace("slides/slide", "slides/Slide")))
    assert.ok(r.success)
    assert.equal(r.markdown, "첫 장\n\n둘째 장\n\n셋째 장")
    assert.equal(r.warnings, undefined)
  })
})

describe("PPTX 글머리 상속 조회", () => {
  const layoutRel = `<Relationship Id="l" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
  const ph = (attrs: string, rest = "") => `<p:sp><p:nvSpPr><p:nvPr><p:ph ${attrs}/></p:nvPr></p:nvSpPr>${rest}</p:sp>`
  const layout = (shapes: string) => ({ "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout ${NS}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sldLayout>` })
  const body = (text: string, lvl = 0) => `<p:txBody>${`<a:p><a:pPr lvl="${lvl}"/><a:r><a:t>${text}</a:t></a:r></a:p>`}</p:txBody>`

  it("레이아웃 개체 틀은 idx 먼저, 다음 형식, 같은 것이 여럿이면 앞의 것", async () => {
    const list = (bu: string) => `<p:txBody><a:lstStyle><a:lvl1pPr>${bu}</a:lvl1pPr></a:lstStyle></p:txBody>`
    const parts = layout(ph('type="body" idx="1"', list("<a:buNone/>")) + ph('type="body" idx="2"', list(num("alphaUcPeriod"))) + ph('type="pic" idx="2"', list("<a:buNone/>")))
    const md = await markdown(await pptx(slide(ph('type="body" idx="2"', body("번째")) + ph('type="body" idx="9"', body("형식으로"))), layoutRel, parts))
    assert.equal(md, "A. 번째\n\n형식으로")
  })

  it("개체 틀 도형이 많아도 레이아웃 개체 틀 수에 끌려가지 않는다: 2만 × 2만이 2만 × 10 의 네 배 아래", async () => {
    const file = (n: number, m: number) => pptx(slide(ph('idx="z"', body("가")).repeat(n)), layoutRel, layout(ph('type="q"').repeat(m)))
    const small = await file(20_000, 10), large = await file(20_000, 20_000)
    const time = async (f: ArrayBuffer) => { const t = performance.now(); assert.ok((await parse(f)).success); return performance.now() - t }
    await time(small) // 데우기
    const a = await time(small), b = await time(large)
    assert.ok(b < a * 4 + 300, `레이아웃 10개 ${a.toFixed(0)}ms, 2만 개 ${b.toFixed(0)}ms`)
  })

  it("수준(lvl)을 문단마다 다르게 적어도 번호 세기가 제곱으로 늘지 않는다: 수준은 8 까지", async () => {
    const paras = Array.from({ length: 50_000 }, (_, i) => para("가", num(), i)).join("")
    const t = performance.now()
    assert.ok((await parse(await pptx(slide(shape(2, paras))))).success)
    const ms = performance.now() - t
    assert.ok(ms < budget(3000), `${ms.toFixed(0)}ms`)
  })
})
