/** DOCX 번호 라벨 — lvlText·카운터·형식 (src/docx/numbering.ts) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { ListCounter, type LevelDef } from "../src/docx/numbering.js"

const levels = (...defs: Array<[string, string, number?]>) => new Map<number, LevelDef>(defs.map(([numFmt, lvlText, start], i) => [i, { numFmt, lvlText, start: start ?? 1 }]))

describe("ListCounter", () => {
  it("counts per level, restarts deeper levels, and fills lvlText", () => {
    const c = new ListCounter(), lv = levels(["decimal", "%1."], ["decimal", "%1.%2"])
    assert.deepEqual([c.next("1", 0, lv), c.next("1", 1, lv), c.next("1", 1, lv), c.next("1", 0, lv), c.next("1", 1, lv)], ["1.", "1.1", "1.2", "2.", "2.1"])
  })

  it("keeps literal label text and other formats (참고문헌 [n]·로마·가나다)", () => {
    const c = new ListCounter()
    const ref = levels(["decimal", "[%1]"])
    assert.deepEqual([c.next("7", 0, ref), c.next("7", 0, ref), c.next("7", 0, ref)], ["[1]", "[2]", "[3]"])
    assert.equal(c.next("8", 0, levels(["upperRoman", "%1."])), "I.")
    assert.equal(c.next("9", 0, levels(["ganada", "%1)"])), "가)")
    assert.equal(c.next("10", 0, levels(["decimal", "보기"])), "보기")
  })

  it("formats Korean Word number styles (하나·둘, ⑴, ⒈, 전각 숫자, 一零) instead of falling back to 1", () => {
    const run = (numFmt: string, lvlText: string, count: number) => {
      const c = new ListCounter(), lv = levels([numFmt, lvlText])
      return Array.from({ length: count }, () => c.next("1", 0, lv))
    }
    const at = (labels: Array<string | null>, ...ns: number[]) => ns.map(n => labels[n - 1])
    assert.deepEqual(at(run("koreanLegal", "%1.", 99), 1, 2, 3, 10, 11, 20, 25, 99), ["하나.", "둘.", "셋.", "열.", "열하나.", "스물.", "스물다섯.", "아흔아홉."])
    assert.deepEqual(at(run("decimalEnclosedParen", "%1", 21), 1, 2, 20, 21), ["⑴", "⑵", "⒇", "(21)"])
    assert.deepEqual(at(run("decimalEnclosedFullstop", "%1", 21), 1, 20, 21), ["⒈", "⒛", "21."])
    assert.deepEqual(at(run("decimalFullWidth", "%1.", 12), 1, 12), ["１.", "１２."])
    assert.deepEqual(at(run("koreanDigital2", "%1.", 12), 1, 9, 10, 12), ["一.", "九.", "一零.", "一二."])
    // Word: koreanDigital 은 자리마다(10 = 일영), koreanCounting 은 단위를 쓴다(10 = 십) — LibreOffice tdf#143526 의 Word 비교표
    assert.deepEqual(at(run("koreanDigital", "%1.", 12), 1, 9, 10, 11), ["일.", "구.", "일영.", "일일."])
    assert.deepEqual(at(run("koreanCounting", "%1.", 12), 1, 9, 10, 11), ["일.", "구.", "십.", "십일."])
  })

  it("formats ideographic Word number styles (甲乙丙, 子丑寅, ㈠, 一·十·十一) instead of falling back to 1", () => {
    const run = (numFmt: string, count: number) => {
      const c = new ListCounter(), lv = levels([numFmt, "%1."])
      return Array.from({ length: count }, () => c.next("1", 0, lv))
    }
    const at = (labels: Array<string | null>, ...ns: number[]) => ns.map(n => labels[n - 1])
    assert.deepEqual(at(run("ideographTraditional", 11), 1, 2, 10, 11), ["甲.", "乙.", "癸.", "11."])
    assert.deepEqual(at(run("ideographZodiac", 13), 1, 3, 12, 13), ["子.", "寅.", "亥.", "13."])
    // ECMA-376 ST_NumberFormat: ideographEnclosedCircle 은 U+3220~U+3229(㈠~㈩), 열한째부터 아라비아 숫자
    assert.deepEqual(at(run("ideographEnclosedCircle", 11), 1, 10, 11), ["㈠.", "㈩.", "11."])
    assert.deepEqual(at(run("decimalEnclosedCircleChinese", 3), 1, 3), ["①.", "③."])
    for (const numFmt of ["chineseCounting", "japaneseCounting", "taiwaneseCounting", "taiwaneseCountingThousand"]) {
      assert.deepEqual(at(run(numFmt, 12), 1, 10, 12), ["一.", "十.", "十二."], numFmt)
    }
  })

  it("한자로 세는 형식은 ECMA-376 ST_NumberFormat 의 규칙·예시대로 (100 = 一〇〇·一百, 101 = 一〇一·一百零一)", () => {
    const label = (numFmt: string, n: number) => new ListCounter().next("1", 0, levels([numFmt, "%1", n]))
    const all = (numFmt: string, ...ns: number[]) => ns.map(n => label(numFmt, n))
    // chineseCounting·taiwaneseCounting: 99 까지 단위로 세고, 100 부터 자리마다(영은 〇 U+3007·○ U+25CB)
    assert.deepEqual(all("chineseCounting", 10, 11, 99, 100, 101), ["十", "十一", "九十九", "一〇〇", "一〇一"])
    assert.deepEqual(all("taiwaneseCounting", 10, 21, 99, 100, 101), ["十", "二十一", "九十九", "一○○", "一○一"])
    // chineseCountingThousand: 10 = 一十, 빈 자리는 零 하나, 만 = 万
    assert.deepEqual(all("chineseCountingThousand", 10, 11, 20, 100, 105, 110, 1005, 10000, 10005),
      ["一十", "一十一", "二十", "一百", "一百零五", "一百一十", "一千零五", "一万", "一万零五"])
    // taiwaneseCountingThousand: 10 = 十, 만 = 萬
    assert.deepEqual(all("taiwaneseCountingThousand", 10, 11, 100, 101, 105, 10005), ["十", "十一", "一百", "一百零一", "一百零五", "一萬零五"])
    // japaneseCounting: 명세 예시(一 … 十, 十一 … 二十一)까지만 확인, 그 뒤는 종전 한자 숫자
    assert.deepEqual(all("japaneseCounting", 10, 11, 21), ["十", "十一", "二十一"])
  })

  it("formats Japanese kana Word number styles (ｱｲｳ, アイウ, ｲﾛﾊ, イロハ) past the last kana as ECMA-376 says", () => {
    const run = (numFmt: string, count: number) => {
      const c = new ListCounter(), lv = levels([numFmt, "%1."])
      return Array.from({ length: count }, () => c.next("1", 0, lv))
    }
    const at = (labels: Array<string | null>, ...ns: number[]) => ns.map(n => labels[n - 1])
    // aiueo 류는 46자를 다 쓰면 같은 글자를 겹쳐 쓴다(명세 예시 ｦ, ﾝ, ｱｱ, ｲｲ)
    assert.deepEqual(at(run("aiueo", 93), 1, 2, 46, 47, 48, 93), ["ｱ.", "ｲ.", "ﾝ.", "ｱｱ.", "ｲｲ.", "ｱｱｱ."])
    assert.deepEqual(at(run("aiueoFullWidth", 48), 1, 2, 45, 46, 47, 48), ["ア.", "イ.", "ヲ.", "ン.", "アア.", "イイ."])
    // iroha 류는 48자를 다 쓰면 처음 글자로 돌아간다(명세: 48 을 빼고 남은 값의 글자, 예시 ｽ, ﾝ, ｲ, ﾛ)
    assert.deepEqual(at(run("iroha", 49), 1, 2, 48, 49), ["ｲ.", "ﾛ.", "ﾝ.", "ｲ."])
    assert.deepEqual(at(run("irohaFullWidth", 49), 1, 3, 48, 49), ["イ.", "ハ.", "ン.", "イ."])
  })

  it("표를 넘는 번호는 ECMA-376 ST_NumberFormat 대로: 같은 글자 겹쳐 쓰기(AA·BB, 가가, ㄱㄱ)·아라비아 숫자(①~⑳ 다음 21)", () => {
    const label = (numFmt: string, n: number) => new ListCounter().next("1", 0, levels([numFmt, "%1", n]))
    const all = (numFmt: string, ...ns: number[]) => ns.map(n => label(numFmt, n))
    // upperLetter·lowerLetter: 예시 Y, Z, AA, BB, CC, …, ZZ, AAA
    assert.deepEqual(all("upperLetter", 1, 26, 27, 28, 52, 53), ["A", "Z", "AA", "BB", "ZZ", "AAA"])
    assert.deepEqual(all("lowerLetter", 26, 27, 28), ["z", "aa", "bb"])
    // ganada: 예시 파, 하, 가가, 나나, 다다 / chosung: 같은 방식으로 ㄱㄱ
    assert.deepEqual(all("ganada", 1, 14, 15, 16, 29), ["가", "하", "가가", "나나", "가가가"])
    assert.deepEqual(all("chosung", 1, 14, 15, 16), ["ㄱ", "ㅎ", "ㄱㄱ", "ㄴㄴ"])
    // decimalEnclosedCircle(Chinese 도 같다): 예시 ⑲, ⑳, 21
    for (const numFmt of ["decimalEnclosedCircle", "decimalEnclosedCircleChinese"]) {
      assert.deepEqual(all(numFmt, 1, 20, 21, 50, 51), ["①", "⑳", "21", "50", "51"], numFmt)
    }
  })

  it("shares counters across numIds of one abstractNum; a startOverride num restarts on first use", () => {
    // kats: 첫 제목만 번호 28(=abstractNum 28, startOverride 1), 나머지 제목은 스타일 번호 20(같은 abstractNum) → 1·2·3 으로 잇는다
    const c = new ListCounter()
    const shared = new Map<number, LevelDef>([[0, { numFmt: "decimal", lvlText: "%1", start: 1, list: "a" }]])
    const restart = new Map<number, LevelDef>([[0, { numFmt: "decimal", lvlText: "%1", start: 1, list: "a", restart: true }]])
    assert.deepEqual([c.next("20", 0, shared), c.next("28", 0, restart), c.next("20", 0, shared), c.next("20", 0, shared), c.next("28", 0, restart)], ["1", "1", "2", "3", "4"])
  })

  it("a startOverride num first used at a deeper level restarts that level, not the outer item's number", () => {
    // 안쪽 목록마다 startOverride 를 단 새 numId(같은 abstractNum)를 거는 서식: 바깥 "3." 이 "1." 로 돌아갔다
    const c = new ListCounter()
    const lv = () => new Map<number, LevelDef>([
      [0, { numFmt: "decimal", lvlText: "%1.", start: 1, list: "a", restart: true }],
      [1, { numFmt: "lowerLetter", lvlText: "%2.", start: 1, list: "a", restart: true }],
    ])
    const outer = lv(), inner = lv()
    assert.deepEqual([c.next("1", 0, outer), c.next("1", 0, outer), c.next("2", 1, inner), c.next("2", 1, inner), c.next("1", 0, outer)], ["1.", "2.", "a.", "b.", "3."])
    // 그 numId 가 나중에 바깥 수준을 처음 셀 때는 그 수준의 startOverride 를 건다
    assert.equal(c.next("2", 0, inner), "1.")
  })

  it("applies a level's startOverride when that num first counts that level, even after the num used a higher level", () => {
    // ISO/IEC 29500-1 17.9.27: 그 수준이 처음 시작할 때 쓴다. 바깥 수준을 먼저 셌다고 안쪽 수준 override 가 미리 소모되지 않는다
    const c = new ListCounter()
    const shared = levels(["decimal", "%1."], ["lowerLetter", "%2)"])
    for (const l of shared.values()) l.list = "a"
    const restart = new Map<number, LevelDef>([...shared].map(([k, l]) => [k, { ...l, restart: true }]))
    assert.deepEqual([c.next("2", 0, restart), c.next("1", 1, shared), c.next("2", 1, restart), c.next("2", 1, restart)], ["1.", "a)", "a)", "b)"])
  })

  it("shows an unused upper level at its start (w:start 없음 = 0 → \"0.1 소개\")", () => {
    const c = new ListCounter()
    assert.equal(c.next("63", 1, levels(["decimal", "%1", 0], ["decimal", "%1.%2"])), "0.1")
  })

  it("returns null for bullets and empty for unnumbered levels", () => {
    const c = new ListCounter()
    assert.equal(c.next("1", 0, levels(["bullet", "•"])), null)
    assert.equal(c.next("2", 0, levels(["none", ""])), "")
  })
})

import JSZip from "jszip"
import { parse } from "../src/index.js"

async function docx(body: string, numbering: string, styles = ""): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)
  zip.file("word/numbering.xml", numbering)
  if (styles) zip.file("word/styles.xml", styles)
  return await zip.generateAsync({ type: "arraybuffer" })
}
const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`
const para = (text: string, numId: string, ilvl = 0, style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${numId ? `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>` : ""}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`

describe("DOCX numbered paragraphs", () => {
  it("writes real labels: bibliography [n], decimal N., and style-numbered headings", async () => {
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="[%1]"/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
    </w:numbering>`
    const styles = `<w:styles ${W}><w:style w:type="paragraph" w:styleId="H2"><w:name w:val="heading 2"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr></w:pPr></w:style></w:styles>`
    const buf = await docx(para("개념", "3", 0) + para("개요", "", 0, "H2") + para("일반", "", 0, "H2") +
      para("ISO 9", "1") + para("KS M ISO 216", "1") + para("ISO 233", "1") + para("가", "2") + para("나", "2"), numbering, styles)
    const r = await parse(buf)
    assert.ok(r.success)
    const md = r.success ? r.markdown : ""
    for (const want of ["1 개념", "## 1.1 개요", "## 1.2 일반", "[1] ISO 9", "[2] KS M ISO 216", "[3] ISO 233", "1. 가", "2. 나"]) assert.ok(md.includes(want), `${want}\n${md}`)
  })
})

describe("DOCX numbering semantics", () => {
  for (const { name, lvlRestart, secondLabel } of [
    { name: "restarts a sublist by default", lvlRestart: "", secondLabel: "a)" },
    { name: "continues a sublist when w:lvlRestart is 0", lvlRestart: '<w:lvlRestart w:val="0"/>', secondLabel: "b)" },
  ]) {
    it(name, async () => {
      const numbering = `<w:numbering ${W}>
        <w:abstractNum w:abstractNumId="0">
          <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
          <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/>${lvlRestart}<w:lvlText w:val="%2)"/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      </w:numbering>`
      const buf = await docx(para("First item", "1") + para("First subitem", "1", 1) +
        para("Second item", "1") + para("Second subitem", "1", 1), numbering)
      const r = await parse(buf)
      assert.ok(r.success)
      assert.deepEqual(r.markdown.match(/\b[a-z]\) (?:First|Second) subitem/g), ["a) First subitem", `${secondLabel} Second subitem`])
    })
  }

  it("keeps the outer number when each nested list is its own startOverride num (1. 2. a. b. 3.)", async () => {
    const over = [0, 1].map(k => `<w:lvlOverride w:ilvl="${k}"><w:startOverride w:val="1"/></w:lvlOverride>`).join("")
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2."/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/>${over}</w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="0"/>${over}</w:num>
    </w:numbering>`
    const buf = await docx(para("First", "1") + para("Second", "1") + para("Inner one", "2", 1) + para("Inner two", "2", 1) + para("Third", "1"), numbering)
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.match(/[0-9a-z]+\. (?:First|Second|Inner one|Inner two|Third)$/gm), ["1. First", "2. Second", "a. Inner one", "b. Inner two", "3. Third"])
  })

  it("keeps the outer number after a nested startOverride num when level 0 carries w:lvlRestart=0 (1. 2. a. b. 3.)", async () => {
    // 수준 0 에는 더 위 수준이 없어 lvlRestart=0 이 아무 뜻이 없다. 종전엔 이것을 연속 수준으로 보고 안쪽 목록이 바깥 번호를 지웠다
    const over = [0, 1].map(k => `<w:lvlOverride w:ilvl="${k}"><w:startOverride w:val="1"/></w:lvlOverride>`).join("")
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2."/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/>${over}</w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="0"/>${over}</w:num>
    </w:numbering>`
    const buf = await docx(para("First", "1") + para("Second", "1") + para("Inner one", "2", 1) + para("Inner two", "2", 1) + para("Third", "1"), numbering)
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.match(/[0-9a-z]+\. (?:First|Second|Inner one|Inner two|Third)$/gm), ["1. First", "2. Second", "a. Inner one", "b. Inner two", "3. Third"])
  })

  it("restarts a level only after the level w:lvlRestart names or a higher one (그림 1-1, 1-2 가 절이 바뀌어도 잇는다)", async () => {
    // MS-OI29500 17.9.10: Word 는 lvlRestart 가 가리키는 수준이나 그보다 높은 수준이 나올 때 다시 센다. 자기 수준 이상을 가리키면 무시(기본값)
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlRestart w:val="5"/><w:lvlText w:val="%1.%2"/></w:lvl>
        <w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlRestart w:val="1"/><w:lvlText w:val="그림 %1-%3"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    </w:numbering>`
    const buf = await docx(
      para("Ch", "1") + para("Sec", "1", 1) + para("Fig", "1", 2) + para("Sec", "1", 1) + para("Fig", "1", 2) +
      para("Ch", "1") + para("Sec", "1", 1) + para("Fig", "1", 2),
      numbering,
    )
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.match(/(?:\d+\.\d*|그림 \d+-\d+) (?:Ch|Sec|Fig)/g), [
      "1. Ch", "1.1 Sec", "그림 1-1 Fig", "1.2 Sec", "그림 1-2 Fig", "2. Ch", "2.1 Sec", "그림 2-1 Fig",
    ])
  })

  it("ignores w:lvlRestart inside a w:lvlOverride level (MS-OI29500 17.9.10)", async () => {
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="1"><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%2)"/></w:lvl></w:lvlOverride></w:num>
    </w:numbering>`
    const buf = await docx(para("First item", "1") + para("First subitem", "1", 1) + para("Second item", "1") + para("Second subitem", "1", 1), numbering)
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.match(/\b[a-z]\) (?:First|Second) subitem/g), ["a) First subitem", "a) Second subitem"])
  })

  // MS-DOCX 2.5.2.1: abstractNum 의 w15:restartNumberingAfterBreak 가 켜져 있으면 다음 절에서 번호를 다시 센다
  const W15 = `xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"`
  const endSection = (p: string) => p.replace("</w:pPr>", "<w:sectPr/></w:pPr>")
  const sectionNumbering = (flag: string) => `<w:numbering ${W} ${W15}>
    <w:abstractNum w:abstractNumId="0"${flag ? ` w15:restartNumberingAfterBreak="${flag}"` : ""}>
      <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
      <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/></w:lvl>
    </w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="0"/></w:num>
  </w:numbering>`
  const labels = (md: string) => md.replace(/\\\)/g, ")").match(/\b(?:\d+\.|[a-z]\)) \w+/g)

  for (const { flag, want } of [
    { flag: "1", want: ["1. One", "a) Sub", "a) SubNext", "1. Two", "2. Three"] },
    { flag: "true", want: ["1. One", "a) Sub", "a) SubNext", "1. Two", "2. Three"] },
    { flag: "0", want: ["1. One", "a) Sub", "b) SubNext", "2. Two", "3. Three"] },
    { flag: "", want: ["1. One", "a) Sub", "b) SubNext", "2. Two", "3. Three"] },
  ]) {
    it(`restarts a list at the next section only when w15:restartNumberingAfterBreak is on (${flag || "absent"})`, async () => {
      // 표 칸 안 문단의 sectPr 은 절을 끝내지 않는다(본문 문단만 절을 끝낸다)
      const cell = `<w:tbl><w:tr><w:tc>${endSection(para("Cell", ""))}</w:tc></w:tr></w:tbl>`
      const buf = await docx(para("One", "1") + endSection(para("Sub", "1", 1)) + para("SubNext", "1", 1) + para("Two", "1") + cell + para("Three", "1"), sectionNumbering(flag))
      const r = await parse(buf)
      assert.ok(r.success)
      assert.deepEqual(labels(r.markdown), want)
    })
  }

  for (const { flag, want } of [
    { flag: "1", want: ["1. One", "2. Two", "1. Three", "2. Four"] },
    { flag: "0", want: ["1. One", "2. Two", "3. Three", "4. Four"] },
  ]) {
    it(`restarts the counter shared by two numIds of one abstractNum at a section break (flag ${flag})`, async () => {
      const buf = await docx(para("One", "1") + endSection(para("Two", "2")) + para("Three", "2") + para("Four", "1"), sectionNumbering(flag))
      const r = await parse(buf)
      assert.ok(r.success)
      assert.deepEqual(labels(r.markdown), want)
    })
  }

  it("applies startOverride when its continuous sublist first appears", async () => {
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%2)"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="1"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
    </w:numbering>`
    const buf = await docx(
      para("First item", "1") + para("First subitem", "1", 1) +
      para("Second item", "2") + para("Second subitem", "1", 1) +
      para("Third item", "2") + para("Third subitem", "2", 1) +
      para("Fourth item", "2") + para("Fourth subitem", "2", 1),
      numbering,
    )
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.match(/\b[a-z]\) \w+ subitem/g), [
      "a) First subitem", "b) Second subitem", "e) Third subitem", "f) Fourth subitem",
    ])
  })

  it("applies a continuous level's startOverride only when that num counts that level, not when a deeper level appears first", async () => {
    // ISO/IEC 29500-1 17.9.27: startOverride 는 "이 수준이 처음 시작할 때"와 lvlRestart 로 다시 셀 때 쓴다(MS-OI29500 에 다른 동작 기록 없음).
    // numId 2 의 수준 1 은 "Deep entry" 때 아직 시작하지 않았다: "%2" 는 앞 목록의 b 를 그대로 쓰고, 수준 1 을 처음 셀 때 e) 로 시작한다
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%2)"/></w:lvl>
        <w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%2.%3"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="1"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
    </w:numbering>`
    const buf = await docx(
      para("First item", "1") + para("First subitem", "1", 1) + para("Second subitem", "1", 1) +
      para("Deep entry", "2", 2) + para("Third subitem", "2", 1) + para("Deeper entry", "2", 2),
      numbering,
    )
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.match(/\b[a-z](?:\)|\.\d) (?:\w+ subitem|Deep entry|Deeper entry)/g), [
      "a) First subitem", "b) Second subitem", "b.1 Deep entry", "e) Third subitem", "e.1 Deeper entry",
    ])
  })

  it("ignores w:start inside a w:lvlOverride level (MS-OI29500 17.9.25): the spec's own override example keeps the abstract start", async () => {
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="4"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
      <w:num w:numId="6"><w:abstractNumId w:val="4"/><w:lvlOverride w:ilvl="0"><w:lvl w:ilvl="0"><w:start w:val="4"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/></w:lvl></w:lvlOverride></w:num>
    </w:numbering>`
    const buf = await docx(para("One", "6") + para("Two", "6"), numbering)
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.match(/\d+\\\) (?:One|Two)/g), ["1\\) One", "2\\) Two"])
  })

  it("continues a heading list across numIds sharing an abstractNum and reads a missing w:start as 0", async () => {
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="28"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1 "/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="32"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl></w:abstractNum>
      <w:num w:numId="20"><w:abstractNumId w:val="28"/></w:num>
      <w:num w:numId="28"><w:abstractNumId w:val="28"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>
      <w:num w:numId="63"><w:abstractNumId w:val="32"/></w:num>
    </w:numbering>`
    const styles = `<w:styles ${W}><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:numId w:val="20"/></w:numPr></w:pPr></w:style></w:styles>`
    const buf = await docx(para("소개", "63", 1) + para("적용범위", "28", 0, "H1") + para("인용표준", "", 0, "H1") + para("용어와 정의", "", 0, "H1"), numbering, styles)
    const r = await parse(buf)
    const md = r.success ? r.markdown : ""
    for (const want of ["0.1 소개", "# 1 적용범위", "# 2 인용표준", "# 3 용어와 정의"]) assert.ok(md.includes(want), `${want}\n${md}`)
  })

  it("takes a style's level from the abstractNum level bound to it (w:lvl/w:pStyle) when the style names no w:ilvl", async () => {
    // kats 부속서: 스타일 "부속서 A"·"A.1" 모두 번호 7 만 걸고 수준은 abstractNum 의 w:pStyle 로 묶는다
    const numbering = `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="52"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperLetter"/><w:pStyle w:val="AnxA"/><w:lvlText w:val="부속서 %1"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="AnxA1"/><w:lvlText w:val="%1.%2"/></w:lvl></w:abstractNum>
      <w:num w:numId="7"><w:abstractNumId w:val="52"/></w:num>
    </w:numbering>`
    const style = (id: string, name: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:pPr><w:numPr><w:numId w:val="7"/></w:numPr></w:pPr></w:style>`
    const styles = `<w:styles ${W}>${style("AnxA", "heading 1")}${style("AnxA1", "heading 2")}</w:styles>`
    const buf = await docx(para("(참고)", "", 0, "AnxA") + para("일반사항", "", 0, "AnxA1") + para("실물 정의", "", 0, "AnxA1") + para("(참고)", "", 0, "AnxA") + para("일반사항", "", 0, "AnxA1"), numbering, styles)
    const r = await parse(buf)
    const md = r.success ? r.markdown : ""
    for (const want of ["# 부속서 A (참고)", "## A.1 일반사항", "## A.2 실물 정의", "# 부속서 B (참고)", "## B.1 일반사항"]) assert.ok(md.includes(want), `${want}\n${md}`)
  })
})

describe("DOCX bullet items in table cells", () => {
  const numbering = `<w:numbering ${W}>
    <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>
    <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
  </w:numbering>`
  const row = (...cells: string[]) => `<w:tr>${cells.map(c => `<w:tc>${c}</w:tc>`).join("")}</w:tr>`

  it("keeps the bullet marker of a bulleted cell paragraph like the body list (\"- \")", async () => {
    const table = `<w:tbl>${row(para("Head", ""), para("Other", ""))}${row(para("Plain", "") + para("Bullet x", "1") + para("Bullet y", "1"), para("Step", "2") + para("Next", "2"))}</w:tbl>`
    const r = await parse(await docx(para("Body bullet", "1") + table, numbering))
    assert.ok(r.success)
    assert.ok(r.markdown.includes("- Body bullet"), r.markdown)
    assert.ok(r.markdown.includes("| Plain<br>- Bullet x<br>- Bullet y | 1. Step<br>2. Next |"), r.markdown)
  })

  it("keeps the marker in a nested table cell", async () => {
    const nested = `<w:tbl>${row(para("Inner", "1"))}</w:tbl>`
    const table = `<w:tbl>${row(para("Head", ""), para("Other", ""))}${row(para("Outer", "1") + nested, para("Text", ""))}</w:tbl>`
    const r = await parse(await docx(table, numbering))
    assert.ok(r.success)
    assert.ok(r.markdown.includes("| - Outer<br>- Inner | Text |"), r.markdown)
  })
})

describe("DOCX bullet levels whose glyph is blank", () => {
  // ECMA-376 17.9.11 lvlText: 글머리표 수준의 lvlText 는 문단 앞에 그릴 글자다. 공백뿐이면 Word 는 표지 없이 들여쓰기만 그린다
  // (목록 항목에 딸린 둘째 문단을 이렇게 적는 문서가 있다). 그림 글머리표(w:lvlPicBulletId)는 글자가 비어도 그림을 그린다
  const numbering = `<w:numbering ${W}>
    <w:abstractNum w:abstractNumId="0">
      <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
      <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
    </w:abstractNum>
    <w:abstractNum w:abstractNumId="1">
      <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val=" "/></w:lvl>
      <w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:lvlText w:val=""/></w:lvl>
      <w:lvl w:ilvl="2"><w:numFmt w:val="bullet"/><w:lvlText w:val=" "/></w:lvl>
    </w:abstractNum>
    <w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val=""/><w:lvlPicBulletId w:val="0"/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
    <w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
  </w:numbering>`

  it("writes a paragraph under a blank-glyph bullet level without a \"- \" marker and keeps the list numbering", async () => {
    const buf = await docx(para("Alpha", "1") + para("Second paragraph of alpha", "2") + para("Beta", "1") + para("Inner", "1", 1)
      + para("Empty glyph", "2", 1) + para("Full-width space", "2", 2), numbering)
    const r = await parse(buf)
    assert.ok(r.success)
    const lines = r.markdown.split("\n").filter(Boolean)
    assert.deepEqual(lines, ["1. Alpha", "Second paragraph of alpha", "2. Beta", "   - Inner", "Empty glyph", "Full-width space"])
    const blocks = r.blocks.filter(b => b.text === "Second paragraph of alpha" || b.text === "Empty glyph")
    assert.deepEqual(blocks.map(b => b.type), ["paragraph", "paragraph"])
  })

  it("keeps the marker of a picture bullet whose level text is empty", async () => {
    const r = await parse(await docx(para("Picture bullet", "3"), numbering))
    assert.ok(r.success)
    assert.ok(r.markdown.includes("- Picture bullet"), r.markdown)
  })

  it("writes no marker for a blank-glyph bullet paragraph in a table cell either", async () => {
    const row = (...cells: string[]) => `<w:tr>${cells.map(c => `<w:tc>${c}</w:tc>`).join("")}</w:tr>`
    const table = `<w:tbl>${row(para("Head", ""), para("Other", ""))}${row(para("Lead", "1") + para("Follow", "2"), para("x", ""))}</w:tbl>`
    const r = await parse(await docx(table, numbering))
    assert.ok(r.success)
    assert.ok(r.markdown.includes("| 1. Lead<br>Follow | x |"), r.markdown)
  })
})

describe("DOCX checkbox bullets (task lists)", () => {
  // 글머리표 글자가 체크 상자면 상태라 남긴다. 유니코드 ☐·☑·☒ 그대로, 또는 Wingdings 글꼴 글자 0xFE(☑)·0xFD(☒)
  const level = (ilvl: number, text: string, font = "") =>
    `<w:lvl w:ilvl="${ilvl}"><w:numFmt w:val="bullet"/><w:lvlText w:val="${text}"/>${font ? `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr>` : ""}</w:lvl>`
  const numbering = `<w:numbering ${W}>
    <w:abstractNum w:abstractNumId="0">${level(0, "☐")}${level(1, "☐")}</w:abstractNum>
    <w:abstractNum w:abstractNumId="1">${level(0, "☒")}${level(1, "☑")}</w:abstractNum>
    <w:abstractNum w:abstractNumId="2">${level(0, "", "Wingdings")}${level(1, "ý", "Wingdings")}${level(2, "", "Wingdings")}</w:abstractNum>
    <w:abstractNum w:abstractNumId="3">${level(0, "", "Symbol")}${level(1, "□")}</w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
    <w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
    <w:num w:numId="4"><w:abstractNumId w:val="3"/></w:num>
  </w:numbering>`

  it("keeps the box glyph of a task item so open and done items differ", async () => {
    const buf = await docx(para("Open task", "1") + para("Done task", "2") + para("Sub open", "1", 1) + para("Sub done", "2", 1), numbering)
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.split("\n").filter(Boolean), ["- ☐ Open task", "- ☒ Done task", "  - ☐ Sub open", "  - ☑ Sub done"])
  })

  it("reads Wingdings checked boxes (0xFE ☑, 0xFD ☒) and drops other Wingdings bullets as before", async () => {
    const buf = await docx(para("Checked", "3") + para("Crossed", "3", 1) + para("Square bullet", "3", 2), numbering)
    const r = await parse(buf)
    assert.ok(r.success)
    assert.deepEqual(r.markdown.split("\n").filter(Boolean), ["- ☑ Checked", "  - ☒ Crossed", "    - Square bullet"])
  })

  it("leaves a non-Wingdings symbol bullet and a plain square bullet alone", async () => {
    const r = await parse(await docx(para("Symbol font", "4") + para("Square", "4", 1), numbering))
    assert.ok(r.success)
    assert.deepEqual(r.markdown.split("\n").filter(Boolean), ["- Symbol font", "  - Square"])
  })

  it("keeps the box after the cell bullet marker in a table cell", async () => {
    const row = (...cells: string[]) => `<w:tr>${cells.map(c => `<w:tc>${c}</w:tc>`).join("")}</w:tr>`
    const table = `<w:tbl>${row(para("Head", ""), para("Other", ""))}${row(para("Open", "1") + para("Done", "2"), para("x", ""))}</w:tbl>`
    const r = await parse(await docx(table, numbering))
    assert.ok(r.success)
    assert.ok(r.markdown.includes("| - ☐ Open<br>- ☒ Done | x |"), r.markdown)
  })
})
