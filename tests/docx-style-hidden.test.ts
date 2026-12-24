/** 스타일에 건 숨김(w:vanish)을 보지 않아, 웹 쪽을 붙여 넣은 문서의 "양식의 맨 위"(z-Top of Form)처럼 화면에 없는 글이 본문에 나왔다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { docx, P, R, REL, WPART } from "./review63k-ooxml-fixtures.js"

const style = (type: string, id: string, inner: string) => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${inner}</w:style>`
const VANISH = `<w:rPr><w:vanish/></w:rPr>`
const styles = WPART("styles", style("paragraph", "z", VANISH) + style("paragraph", "zChild", `<w:basedOn w:val="z"/>`) + style("paragraph", "zShown", `<w:basedOn w:val="z"/><w:rPr><w:vanish w:val="0"/></w:rPr>`)
  + style("character", "H", VANISH) + style("character", "Shown", `<w:rPr><w:vanish w:val="false"/></w:rPr>`))
const run = (t: string, rpr: string) => `<w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`
const para = (id: string, inner: string) => P(`<w:pPr><w:pStyle w:val="${id}"/></w:pPr>${inner}`)
const read = (body: string) => docx(body, `<Relationship Id="s" Type="${REL}/styles" Target="styles.xml"/>`, { "word/styles.xml": styles }).then(b => parse(b))

it("문단·글자 스타일로 숨긴 글은 내지 않고 경고한다", async () => {
  const r = await read(para("z", R("양식의 맨 위")) + para("zChild", R("물려받은 숨김")) + P(R("본문 ") + run("숨긴 말", `<w:rStyle w:val="H"/>`) + R("끝")) + para("zShown", R("보이는 문단")))
  assert.equal(r.success && r.markdown.trim(), "본문 끝\n\n보이는 문단")
  assert.deepEqual(r.warnings?.map(w => w.code), ["HIDDEN_TEXT_FILTERED"])
})

it("실행에 직접 건 값과 글자 스타일이 문단 스타일보다 앞선다", async () => {
  const r = await read(para("z", R("숨김") + run("직접 켬 ", `<w:vanish w:val="0"/>`) + run("글자 스타일로 켬", `<w:rStyle w:val="Shown"/>`)))
  assert.equal(r.success && r.markdown.trim(), "직접 켬 글자 스타일로 켬")
})

it("숨긴 스타일을 쓰지 않는 문서는 그대로고 경고도 없다", async () => {
  const r = await read(P(R("본문")))
  assert.equal(r.success && r.markdown.trim(), "본문")
  assert.equal(r.warnings, undefined)
})

it("숨긴 스타일이 있는 문서에서 한 문단의 실행이 많아도 실행 수에 비례해 읽는다", async () => {
  // 실행마다 문단의 자식을 훑어 실행 2만 개(2KB 파일)에 76초가 걸렸다
  const n = 20_000, r = await read(para("z", R("숨김")) + P(R("가").repeat(n)))
  assert.equal(r.success && r.markdown.trim(), "가".repeat(n))
})

it("표지를 지워 이은 문단의 글은 본문·머리글·바닥글 모두 저마다 제 문단 스타일로 숨는다", async () => {
  // 머리글은 문단을 이은 뒤에 숨김을 보아, 숨긴 글이 나오거나("숨긴 보통") 보이는 글이 사라졌다("앞")
  const DEL = `<w:rPr><w:del w:id="1" w:author="a"/></w:rPr>`
  const gone = (pr: string, inner: string) => P(`<w:pPr>${pr}${DEL}</w:pPr>${inner}`)
  const body = gone(`<w:pStyle w:val="z"/>`, R("숨긴 ")) + P(R("보통")) + gone("", R("앞")) + para("z", R("숨긴 뒤"))
  const part = (tag: string, kind: string) => [`word/${kind}1.xml`, WPART(tag, body)]
  const rels = ["styles", "header", "footer"].map(k => `<Relationship Id="${k}" Type="${REL}/${k}" Target="${k === "styles" ? k : `${k}1`}.xml"/>`).join("")
  const refs = `<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr>`
  const r = await parse(await docx(body + refs, rels, { "word/styles.xml": styles, ...Object.fromEntries([part("hdr", "header"), part("ftr", "footer")]) }))
  assert.ok(r.success)
  assert.equal(r.markdown.trim(), "보통\n\n앞\n\n보통\n\n앞\n\n보통\n\n앞")
})

it("쓰지 않는 숨긴 스타일이 많아도 본문을 한 번만 훑고, 글 속 따옴표가 있어도 쓰인 스타일을 찾는다", async () => {
  // 스타일마다 본문을 처음부터 찾아 스타일 2만 개(75KB 파일)에 6초가 걸렸다
  const many = WPART("styles", Array.from({ length: 60_000 }, (_, i) => style("character", `H${i}`, VANISH)).join(""))
  const parts = { "word/styles.xml": many }, rels = `<Relationship Id="s" Type="${REL}/styles" Target="styles.xml"/>`
  const long = "가나다라마바사".repeat(300_000)
  const t0 = process.cpuUsage().user
  const r = await parse(await docx(P(R(long)), rels, parts))
  assert.ok(process.cpuUsage().user - t0 < 6e6)
  assert.equal(r.success && r.markdown.trim().length, long.length)
  const used = await parse(await docx(P(R(`5" 관 `) + run("숨김", `<w:rStyle w:val="H7"/>`) + R("끝")), rels, parts))
  assert.equal(used.success && used.markdown.trim(), `5" 관 끝`)
})

it("숨긴 글이 든 문단의 메모는 보이는 글만으로 자리를 세고 그 문단을 가리킨다", async () => {
  const rels = `<Relationship Id="s" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="c" Type="${REL}/comments" Target="comments.xml"/>`
  const parts = { "word/styles.xml": styles, "word/comments.xml": WPART("comments", `<w:comment w:id="0">${P(R("확인"))}</w:comment>`) }
  const range = (inner: string) => `<w:commentRangeStart w:id="0"/>${inner}<w:commentRangeEnd w:id="0"/>`
  for (const hidden of [run("숨긴 말 ", "<w:vanish/>"), run("숨긴 말 ", `<w:rStyle w:val="H"/>`)]) {
    for (const body of [hidden + range(R("보이는 글")), range(hidden + R("보이는 글"))]) {
      const r = await parse(await docx(P(R("앞 문단")) + P(body), rels, parts))
      assert.ok(r.success)
      assert.deepEqual(r.memos, [{ text: "확인", anchor: "보이는 글", paragraph: "보이는 글", offset: 0, blockIndex: 1 }])
    }
  }
})
