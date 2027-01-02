/** 링크 필드(HWPX HYPERLINK, HWP %hlk): 주소 읽기, 링크가 든 문단의 강조, 그런 문단의 편집 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, patchHwp, patchHwpx } from "../src/index.js"
import { createHwp5DocState, parseSection } from "../src/hwp5/parser.js"
import { readRecords, TAG_CTRL_HEADER, TAG_PARA_HEADER, TAG_PARA_TEXT } from "../src/hwp5/record.js"
import { linkFieldHref } from "../src/shared/field-command.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import { docOf, markdownOf } from "./fixtures/patch-doc.js"

const NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"'
// 글자 모양: 0 보통 · 1 굵게 · 2 밑줄 · 3 굵은 밑줄
const CHARS = ["", "<hh:bold/>", '<hh:underline type="BOTTOM" shape="SOLID" color="#0000FF"/>', '<hh:bold/><hh:underline type="BOTTOM" shape="SOLID" color="#0000FF"/>']
  .map((x, id) => `<hh:charPr id="${id}" height="1000">${x}</hh:charPr>`).join("")

async function hwpx(body: string) {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/content.hpf", '<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml"/><opf:item id="section0" href="Contents/section0.xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>')
  zip.file("Contents/header.xml", `<?xml version="1.0"?><hh:head ${NS} version="1.4" secCnt="1"><hh:refList><hh:charProperties itemCnt="4">${CHARS}</hh:charProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0"?><hs:sec ${NS}>${body}</hs:sec>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success)
  return r
}
const t = (text: string): string => `<hp:t>${text}</hp:t>`
const run = (char: number, ...inner: string[]): string => `<hp:run charPrIDRef="${char}">${inner.join("")}</hp:run>`
const para = (...runs: string[]): string => `<hp:p id="0" paraPrIDRef="0">${runs.join("")}</hp:p>`
const param = (name: string, value: string): string => `<hp:stringParam name="${name}">${value}</hp:stringParam>`
const open = (params: string, id = 1): string => `<hp:ctrl><hp:fieldBegin id="${id}" type="HYPERLINK" name=""><hp:parameters cnt="1">${params}</hp:parameters></hp:fieldBegin></hp:ctrl>`
const close = (id = 1): string => `<hp:ctrl><hp:fieldEnd beginIDRef="${id}"/></hp:ctrl>`
const A = param("Path", "https://a.kr")

describe("링크 필드의 주소", () => {
  const cases: [string, string, string][] = [
    ["Path 가 없으면 Command 의 첫 토막 (\\: 와 \\? 를 푼다)", param("Command", "http\\://a.kr/x\\?p=1;1;0;0;"), "[글](http://a.kr/x?p=1)"],
    ["Path 가 있으면 Path", param("Command", "http\\://b.kr;1;0;0;") + A, "[글](https://a.kr)"],
    ["Path 를 링크로 낼 수 없으면 Command", param("Path", "") + param("Command", "http\\://b.kr;1;0;0;"), "[글](http://b.kr)"],
    ["www. 로 적은 주소", param("Path", "www.a.kr"), "[글](http://www.a.kr)"],
    ["전자우편", param("Command", "mailto\\:a@b.kr;2;0;0;"), "[글](mailto:a@b.kr)"],
    ["문서 안 책갈피", param("Command", "?참조;0;0;0;"), "글"],
    ["빈 주소", param("Command", ";0;0;0;"), "글"],
    ["스크립트", param("Command", "javascript\\:;1;0;0;"), "글"],
  ]
  for (const [name, params, want] of cases) it(`HWPX: ${name}`, async () => {
    assert.equal((await hwpx(para(run(0, open(params), t("글"), close())))).markdown, want)
  })

  it("한글이 주소 뒤에 이어 넣은 글은 짝 없는 닫는 괄호부터 뗀다", () => {
    for (const [url, want] of [["www.a.kr)", "http://www.a.kr"], ["http://a.kr)의", "http://a.kr"], ["https://a.kr/idea)", "https://a.kr/idea"], ["https://a.kr/)을", "https://a.kr/"],
      ["http://www.a.kr)%EC%9D%84", "http://www.a.kr"], ["www.a.kr)」,「나라24", "http://www.a.kr"], ["http://a.kr)www.b.kr", "http://a.kr"]]) assert.equal(linkFieldHref(url), want, url)
  })
  it("주소의 괄호는 그대로 둔다: 짝이 맞거나 뒤에 주소가 더 이어진 것", () => {
    for (const [url, want] of [["https://a.kr/a_(b)", "https://a.kr/a_%28b%29"], ["https://a.kr/a)b?x=1", "https://a.kr/a%29b?x=1"], ["mailto:a@b.kr", "mailto:a@b.kr"]]) assert.equal(linkFieldHref(url), want, url)
  })
})

describe("HWPX: 링크가 든 문단의 강조", () => {
  const cases: [string, string, string][] = [
    ["링크 앞뒤의 굵은 글", para(run(1, t("신청")), run(0, t(": "), open(A), t("누리집"), close(), t(" 에서 ")), run(1, t("10. 5.까지"))), "**신청**: [누리집](https://a.kr) 에서 **10. 5.까지**"],
    ["굵은 링크: 표지는 링크 글 안에", para(run(0, t("자료는 ")), run(3, open(A), t("누리집"), close()), run(0, t("에서"))), "자료는 [**누리집**](https://a.kr)에서"],
    ["굵은 문단 속 링크", para(run(1, t("자료는 "), open(A)), run(3, t("누리집")), run(1, close(), t(" 참고"))), "**자료는 [누리집](https://a.kr) 참고**"],
    ["글 일부만 굵은 링크", para(run(0, t("자료 "), open(A), t("누")), run(1, t("리집"), close(), t(" 참고"))), "자료 [누리집](https://a.kr) **참고**"],
    ["밑줄은 링크 모양", para(run(0, t("자료 ")), run(2, open(A), t("누리집"), close())), "자료 [누리집](https://a.kr)"],
    ["괄호까지 그은 밑줄", para(run(0, t("누리집")), run(2, t("("), open(A), t("a.kr"), close(), t(")")), run(0, t(" 참고")), run(1, t(" 필수"))), "누리집([a.kr](https://a.kr)) 참고 **필수**"],
    ["링크 밖 글의 밑줄은 남는다", para(run(2, t("밑줄 글 "), open(A), t("누리집"), close())), "<u>밑줄 글</u> [누리집](https://a.kr)"],
    ["대괄호가 든 링크 글", para(run(1, open(A), t("[공고] 안내"), close()), run(0, t(" 참고"))), "[**&#91;공고&#93; 안내**](https://a.kr) 참고"],
    ["링크 둘", para(run(1, t("하나 ")), run(0, open(A), t("가"), close(), t(", "), open(param("Path", "https://b.kr"), 2), t("나"), close(2))), "**하나** [가](https://a.kr), [나](https://b.kr)"],
    ["링크로 낼 수 없는 주소", para(run(1, t("하나 ")), run(0, open(param("Path", "javascript:;")), t("둘"), close())), "**하나** 둘"],
    ["칸 안의 링크", para(run(0, `<hp:tbl rowCnt="2" colCnt="2">${[["항목", "내용"], ["자료", ""]].map((row, y) => `<hp:tr>${row.map((text, x) => `<hp:tc><hp:subList>${y && x ? para(run(1, t("신청")), run(0, t(" "), open(A), t("누리집"), close())) : para(run(0, t(text)))}</hp:subList><hp:cellAddr colAddr="${x}" rowAddr="${y}"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`).join("")}</hp:tr>`).join("")}</hp:tbl>`)),
      "| 항목 | 내용 |\n| --- | --- |\n| 자료 | **신청** [누리집](https://a.kr) |"],
  ]
  for (const [name, body, want] of cases) it(name, async () => assert.equal((await hwpx(body)).markdown, want))
})

describe("HWP: 링크가 든 문단의 강조", () => {
  const rec = (tag: number, level: number, data: Buffer): Buffer => {
    const head = Buffer.alloc(4)
    head.writeUInt32LE(tag | (level << 10) | (data.length << 20))
    return Buffer.concat([head, data])
  }
  const utf16 = (s: string): Buffer => Buffer.from(s, "utf16le")
  const mark = (ch: number): Buffer => { const b = Buffer.alloc(16); b.writeUInt16LE(ch, 0); b.write("klh%", 2, "ascii"); b.writeUInt16LE(ch, 14); return b }
  const docInfo = { charShapes: [0, 2, 1 << 2, 2 | 1 << 2].map(attrFlags => ({ fontSize: 100, attrFlags })), paraShapes: [], styles: [], binData: [], numberings: [], bullets: [], borderEdges: [] } as unknown as Parameters<typeof parseSection>[1]
  /** 글·링크 표지(3 = 시작, 4 = 끝)를 차례로 적은 문단. 숫자 쌍 [모양] 은 그 자리부터의 글자 모양 */
  const md = (url: string, ...parts: Array<string | 3 | 4 | [number]>): string => {
    const text: Buffer[] = [], shapes: number[] = []
    for (const p of parts) {
      if (Array.isArray(p)) shapes.push(text.reduce((n, b) => n + b.length / 2, 0), p[0])
      else text.push(typeof p === "string" ? utf16(p) : mark(p))
    }
    const cs = Buffer.alloc(shapes.length * 4), link = Buffer.alloc(11)
    shapes.forEach((v, i) => cs.writeUInt32LE(v, i * 4))
    link.write("klh%", 0, "ascii")
    link.writeUInt16LE(url.length, 9)
    const head = Buffer.alloc(12), bufs = [rec(TAG_PARA_HEADER, 0, head), rec(TAG_PARA_TEXT, 1, Buffer.concat(text)), rec(0x44, 1, cs)]
    for (const p of parts) if (p === 3) bufs.push(rec(TAG_CTRL_HEADER, 1, Buffer.concat([link, utf16(url), Buffer.alloc(4)])))
    return blocksToMarkdown(parseSection(readRecords(Buffer.concat(bufs)), docInfo, [], 1, createHwp5DocState())).trim()
  }
  const URL = "https\\://a.kr;1;0;0;"
  const cases: [string, string, string][] = [
    ["링크 앞뒤의 굵은 글", md(URL, [1], "신청", [0], ": ", 3, "누리집", 4, " 에서 ", [1], "10. 5.까지"), "**신청**: [누리집](https://a.kr) 에서 **10. 5.까지**"],
    ["굵은 링크: 표지는 링크 글 안에", md(URL, [0], "자료는 ", [3], 3, "누리집", 4, [0], "에서"), "자료는 [**누리집**](https://a.kr)에서"],
    ["굵은 문단 속 링크", md(URL, [1], "자료는 ", 3, [3], "누리집", [1], 4, " 참고"), "**자료는 [누리집](https://a.kr) 참고**"],
    ["밑줄은 링크 모양", md(URL, [0], "자료 ", [2], 3, "누리집", 4), "자료 [누리집](https://a.kr)"],
    ["문단 전체가 링크인 밑줄 글", md(URL, [2], 3, "누리집", 4), "[누리집](https://a.kr)"],
    ["괄호까지 그은 밑줄", md(URL, [0], "누리집", [2], "(", 3, "a.kr", 4, ")", [0], " 참고 ", [1], "필수"), "누리집([a.kr](https://a.kr)) 참고 **필수**"],
    ["www. 주소와 뒤에 이어진 글", md("www.a.kr)의;1;0;0;", [0], "(", 3, "www.a.kr)의", 4, " 자료"), "([www.a.kr)의](http://www.a.kr) 자료"],
  ]
  for (const [name, got, want] of cases) it(name, () => assert.equal(got, want))
})

describe("강조와 링크가 함께 든 문단의 왕복", () => {
  const MD = "앞 문단\n\n**신청 기간**은 [누리집](https://a.kr) 또는 [**공고문**](https://b.kr)에서 **10. 5.까지** 확인\n\n끝 문단"
  for (const ext of ["hwpx", "hwp"] as const) {
    it(`${ext}: 만든 문서를 읽으면 원고와 같다`, async () => assert.equal((await markdownOf(await docOf(ext, MD))).trim(), MD))
    it(`${ext}: 링크 옆 글을 고쳐도 링크와 강조가 남는다`, async () => {
      const src = await docOf(ext, MD), edited = (await markdownOf(src)).replace("10. 5.까지", "11. 7.까지").replace(" 확인", " 살펴보기")
      const r = ext === "hwpx" ? await patchHwpx(src, edited) : await patchHwp(src, edited)
      assert.ok(r.success && r.data, r.error)
      assert.deepEqual([r.applied, r.skipped], [1, []])
      assert.equal((await markdownOf(r.data)).trim(), edited.trim())
    })
    it(`${ext}: 그대로 둔 편집본은 아무것도 바꾸지 않는다`, async () => {
      const src = await docOf(ext, MD), md = await markdownOf(src), r = ext === "hwpx" ? await patchHwpx(src, md) : await patchHwp(src, md)
      assert.deepEqual([r.success, r.applied, r.skipped], [true, 0, []])
    })
  }
})
