/**
 * 59차 리뷰: locateMemoBlocks 가 메모마다 squash(m.paragraph) 로 붙은 문단 전체를 다시 정규화했다. 바로 앞 메모와 같은 문단일 때만
 * 건너뛰어, 메모가 긴 문단 둘을 번갈아 가리키면 메모 수 × 문단 길이였다(12KB PPTX: 100만 자 문단 둘 × 메모 4,000개 149초).
 * DOCX 메모는 메모마다 문단 글을 다시 만들고(paraText), 열린 범위마다 글을 따로 이어 열린 범위 수 × 글 길이였다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { docxComments } from "../src/docx/comments.js"
import { DOMParser } from "../src/xml/dom.js"

const NS = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const P188 = 'xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const AC = 'xmlns:ac="http://schemas.microsoft.com/office/drawing/2013/main/command"'
const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`

/** 도형 하나에 L 자 문단 둘, 새 메모 n 개가 두 문단을 번갈아 가리킨다 */
async function pptx(L: number, n: number): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`)
  zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`)
  const paras = `<a:p><a:r><a:t>${"가".repeat(L)}</a:t></a:r></a:p><a:p><a:r><a:t>${"나".repeat(L)}</a:t></a:r></a:p>`
  const sp = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s2"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`
  zip.file("ppt/slides/slide1.xml", `<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp}</p:spTree></p:cSld></p:sld>`)
  let cms = ""
  for (let k = 0; k < n; k++) {
    cms += `<p188:cm authorId="a"><ac:txMkLst ${AC}><ac:spMk id="2"/><ac:txMk cp="${k % 2 ? L + 1 : 0}" len="1"/></ac:txMkLst><p188:txBody><a:p><a:r><a:t>m</a:t></a:r></a:p></p188:txBody></p188:cm>`
  }
  zip.file("ppt/comments/modernComment_1.xml", `<p188:cmLst ${P188}>${cms}</p188:cmLst>`)
  zip.file("ppt/slides/_rels/slide1.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdM" Type="http://schemas.microsoft.com/office/2018/10/relationships/comments" Target="../comments/modernComment_1.xml"/></Relationships>`)
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

const ratio = async (few: () => Promise<unknown> | unknown, many: () => Promise<unknown> | unknown) => {
  const time = async (f: () => Promise<unknown> | unknown) => { const t = performance.now(); await f(); return performance.now() - t }
  await time(few); await time(many) // 데우기
  // 다섯 번 번갈아 재고 가장 빠른 값: 한 번만 재면 작은 쪽(수 ms)이 다른 일에 흔들려 비율이 두 배 넘게 튀었다
  let small = Infinity, large = Infinity
  for (let i = 0; i < 5; i++) { small = Math.min(small, await time(few)); large = Math.min(large, await time(many)) }
  return { small, large }
}

test("PPTX: 메모가 긴 문단 둘을 번갈아 가리켜도 메모마다 문단 전체를 다시 견주지 않는다 (메모 100배에 시간 5배 미만)", async () => {
  const few = await pptx(300_000, 4), many = await pptx(300_000, 400)
  const run = (b: ArrayBuffer) => async () => { const r = await parse(b); assert.ok(r.success && r.memos?.length) }
  const { small, large } = await ratio(run(few), run(many))
  // 고치기 전: 메모 4개 약 0.15초, 400개 약 4.7초(30배 넘음)
  assert.ok(large < small * 5, `메모 4개 ${small.toFixed(0)}ms → 400개 ${large.toFixed(0)}ms (${(large / small).toFixed(1)}배)`)
})

const runs = (ch: string, k: number) => Array.from({ length: k }, () => `<w:r><w:t>${ch.repeat(50)}</w:t></w:r>`).join("")

test("DOCX: 메모가 긴 문단 둘을 번갈아 가리켜도 문단 글을 메모마다 다시 만들지 않는다 (메모 100배에 시간 10배 미만)", () => {
  const body = (n: number) => {
    let a = runs("가", 4000), b = runs("나", 4000)
    for (let k = 0; k < n; k++) (k % 2 ? (b += `<w:r><w:commentReference w:id="${k}"/></w:r>`) : (a += `<w:r><w:commentReference w:id="${k}"/></w:r>`))
    return new DOMParser().parseFromString(`<w:document ${W}><w:body><w:p>${a}</w:p><w:p>${b}</w:p></w:body></w:document>`, "text/xml").documentElement.firstChild as Element
  }
  const comments = (n: number) => new DOMParser().parseFromString(`<w:comments ${W}>${Array.from({ length: n }, (_, k) => `<w:comment w:id="${k}"><w:p><w:r><w:t>m${k}</w:t></w:r></w:p></w:comment>`).join("")}</w:comments>`, "text/xml")
  const [b4, c4, b400, c400] = [body(4), comments(4), body(400), comments(400)]
  let out: ReturnType<typeof docxComments> = []
  return ratio(() => docxComments(c4, b4), () => { out = docxComments(c400, b400) }).then(({ small, large }) => {
    assert.equal(out.length, 400)
    assert.equal(out.find(m => m.text === "m1")?.paragraph, "나".repeat(200_000))
    // 고치기 전: 메모마다 문단(4,000조각) 글을 다시 만들어 100배 남짓
    assert.ok(large < small * 10, `메모 4개 ${small.toFixed(0)}ms → 400개 ${large.toFixed(0)}ms (${(large / small).toFixed(1)}배)`)
  })
})

test("DOCX: 겹친 범위 여럿이 긴 글을 덮어도 붙은 글이 같고, 범위마다 글을 따로 잇지 않는다 (범위 100배에 시간 10배 미만)", () => {
  const make = (n: number) => {
    const starts = Array.from({ length: n }, (_, k) => `<w:commentRangeStart w:id="${k}"/>`).join("")
    const ends = Array.from({ length: n }, (_, k) => `<w:commentRangeEnd w:id="${k}"/>`).join("")
    const body = new DOMParser().parseFromString(`<w:document ${W}><w:body><w:p>${starts}<w:r><w:t xml:space="preserve">  </w:t></w:r>${runs("다", 4000)}<w:r><w:tab/></w:r>${ends}</w:p></w:body></w:document>`, "text/xml").documentElement.firstChild as Element
    const cm = new DOMParser().parseFromString(`<w:comments ${W}>${Array.from({ length: n }, (_, k) => `<w:comment w:id="${k}"><w:p><w:r><w:t>m${k}</w:t></w:r></w:p></w:comment>`).join("")}</w:comments>`, "text/xml")
    return () => docxComments(cm, body)
  }
  const few = make(4), many = make(400)
  return ratio(few, many).then(({ small, large }) => {
    const out = many()
    assert.equal(out.length, 400)
    assert.equal(out[399].anchor, "다".repeat(200_000))
    assert.equal(out[0].offset, 0)
    // 고치기 전: 범위 400개가 4,000조각을 따로 이어 100배 남짓
    assert.ok(large < small * 10, `범위 4개 ${small.toFixed(0)}ms → 400개 ${large.toFixed(0)}ms (${(large / small).toFixed(1)}배)`)
  })
})
