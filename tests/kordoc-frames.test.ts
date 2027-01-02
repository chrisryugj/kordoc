/**
 * 생성 문서의 제목 틀·요약 상자·목차를 다시 읽을 때 글이 빠지지 않는가.
 * 칸 이름(`__kordoc_…`)만 보고 표를 제목 하나로 바꾸거나 빼던 때에는 제목 아래 담당자·날짜 줄과 "별첨"·작성자가 적은 장 번호가 경고 없이
 * 사라졌고, 밖에서 만든 문서는 칸 이름 하나로 표를 통째로 숨길 수 있었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { compare, markdownToHwpx, parse } from "../src/index.js"
import { readFrame, splitLabel } from "../src/hwpx/kordoc-frames.js"

type Gongmun = NonNullable<Parameters<typeof markdownToHwpx>[1]>["gongmun"]
const CONTACT = "도시재생과 홍길동(☎1234)"
const BODY = "> 산책로를 정비하고자 함\n\n## 추진 배경\n\n□ 민원 32건\n"

async function make(md: string, gongmun: Gongmun, edit: (section: string) => string = x => x): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun })), name = "Contents/section0.xml"
  const xml = await zip.file(name)!.async("string"), next = edit(xml)
  zip.file(name, next)
  return zip.generateAsync({ type: "uint8array" })
}
const read = async (u: Uint8Array): Promise<string> => (await parse(Buffer.from(u))).markdown.trim()
/** 글이 든 첫 칸에 이름을 붙인다 */
const named = (text: string, name: string) => (xml: string): string => {
  const at = xml.lastIndexOf("<hp:tc ", xml.indexOf(`>${text}<`))
  assert.ok(at > 0, `칸 없음: ${text}`)
  return xml.slice(0, at) + xml.slice(at).replace(/^<hp:tc (?:name="[^"]*" ?)?/, `<hp:tc name="${name}" `)
}

describe("제목 틀의 담당자·날짜 줄", () => {
  const cases: Array<[string, string, Gongmun]> = [
    ["보고서", `# 가온천 정비\n\n${CONTACT}\n\n${BODY}`, { preset: "보고서" }],
    ["계획서", `# 가온천 정비\n\n${CONTACT}\n\n${BODY}`, { preset: "계획서" }],
    ["서울방침", `# 가온천 정비\n\n${CONTACT}\n\n${BODY}`, { preset: "서울방침" }],
    ["광진구", `# 가온천 정비\n\n2026. 12. 1.\n\n${CONTACT}\n\n${BODY}`, { preset: "광진구" }],
  ]
  for (const [name, md, gongmun] of cases) it(`${name}: 제목 바로 아래에 나오고 다시 만들어도 같다`, async () => {
    const once = await read(await make(md, gongmun))
    const lines = once.split("\n").filter(Boolean)
    assert.equal(lines[0], "# 가온천 정비")
    assert.ok(lines.slice(1, 3).includes(CONTACT), once)
    if (name === "광진구") assert.ok(lines.slice(1, 3).some(l => l.replace(/\\/g, "") === "2026. 12. 1."), once)
    assert.ok(once.includes("> 산책로를 정비하고자 함"), `요약 상자가 아님: ${once}`)
    assert.equal(await read(await make(once, gongmun)), once)
  })

  it("옵션(reportInfo)으로 넣은 담당자 줄도 나오고, 읽은 글로 다시 만들면 두 번 들어가지 않는다", async () => {
    const gongmun: Gongmun = { preset: "보고서", reportInfo: CONTACT }, once = await read(await make(`# 가온천 정비\n\n${BODY}`, gongmun))
    assert.equal(once.split(CONTACT).length, 2, once)
    for (const g of [gongmun, { preset: "보고서" } as Gongmun]) assert.equal(await read(await make(once, g)), once)
  })

  it("원고의 담당자 줄과 옵션이 다르면 옵션 값을 넣고 알린다", async () => {
    const warnings: string[] = []
    const u = await markdownToHwpx(`# 가온천 정비\n\n${CONTACT}\n\n${BODY}`, { gongmun: { preset: "서울방침", reportInfo: "공원과 김가온(☎5678)" }, warnings })
    const md = await read(new Uint8Array(u))
    assert.ok(md.includes("공원과 김가온(☎5678)") && !md.includes(CONTACT), md)
    assert.ok(warnings.some(w => w.includes("원고의 담당자 줄 대신") && w.includes("도시재생과")), warnings.join())
  })

  it("보고서 제목 뒤 본문 문장은 담당자 줄로 옮기지 않는다", async () => {
    for (const line of ["가온천 산책로를 2026. 10. 1.부터 정비합니다.", "1. 도시재생과 협의"]) {
      const md = await read(await make(`# 가온천 정비\n\n${line}\n\n${BODY}`, { preset: "보고서" }))
      assert.ok(md.includes(line.replace(/^1\. /, "")), md)
    }
  })

  it("담당자만 다른 두 문서를 비교하면 그 줄이 달라졌다고 나온다", async () => {
    const [a, b] = await Promise.all(["홍길동(☎1234)", "김가온(☎5678)"].map(who => make(`# 가온천 정비\n\n도시재생과 ${who}\n\n${BODY}`, { preset: "서울방침" })))
    const { stats } = await compare(Buffer.from(a), Buffer.from(b))
    assert.equal(stats.modified + stats.added + stats.removed > 0, true, JSON.stringify(stats))
  })
})

describe("제목 앞 번호와 별첨 표시", () => {
  it("업무보고의 별첨 표시가 남는다", async () => {
    const once = await read(await make(`# 업무 계획\n\n## 추진 배경\n\n□ 민원\n\n## [별첨] 시설 목록\n\n□ 조명 20기\n`, { preset: "업무보고" }))
    const heads = (md: string) => md.split("\n").filter(l => l.startsWith("#"))
    assert.deepEqual(heads(once), ["# 업무 계획", "## Ⅰ. 추진 배경", "## 별첨 시설 목록"])
    assert.deepEqual(heads(await read(await make(once, { preset: "업무보고" }))), heads(once))
  })
  it("작성자가 적은 장·절 번호가 남고, 자동으로 매긴 번호는 나오지 않는다", async () => {
    for (const preset of ["서울방침", "광진구"] as const) {
      assert.match(await read(await make("# 회의 결과\n\n## 1. 안건\n\n- 정비\n\n## 나. 결과\n\n- 가결\n", { preset })), /^## 1\. 안건$[\s\S]*^## 나\. 결과$/m, preset)
      assert.match(await read(await make("# 회의 결과\n\n## 안건\n\n- 정비\n", { preset })), /^## 안건$/m, preset)
    }
    assert.match(await read(await make("# 업무\n\n## 개요\n\n### 1. 민원 현황\n\n□ 32건\n", { preset: "개조식" })), /^## 개요$[\s\S]*^### 1\. 민원 현황$/m)
  })
})

describe("밖에서 적은 칸 이름", () => {
  const MD = "# 이용 허가 조건\n\n앞 문단이다.\n\n| 조건 | 내용 |\n| --- | --- |\n| 위약금 | 계약 금액의 30% |\n\n뒤 문단이다.\n"
  it("데이터 표에 kordoc 이름을 적어도 표가 그대로 나온다", async () => {
    const plain = await read(await make(MD, undefined))
    assert.ok(plain.includes("30%"))
    for (const name of ["skip", "toc", "h1", "h2", "h3n", "summary", "h9", "tocpage_1"]) for (const cell of ["조건", "위약금", "계약 금액의 30%"]) {
      assert.equal(await read(await make(MD, undefined, named(cell, `__kordoc_${name}`))), plain, `${name} / ${cell}`)
    }
  })
  it("이름 있는 칸이 한 칸 표여도 본문 제목에 없는 글이면 남는다", async () => {
    const box = "# 이용 허가 조건\n\n| 위약금은 계약 금액의 30%로 한다 |\n| --- |\n\n뒤 문단이다.\n"
    for (const name of ["skip", "toc"]) {
      const md = await read(await make(box, undefined, named("위약금은 계약 금액의 30%로 한다", `__kordoc_${name}`)))
      assert.ok(md.includes("위약금은 계약 금액의 30%로 한다"), `${name}: ${md}`)
    }
  })
  it("생성한 목차는 본문 제목과 같을 때만 뺀다", async () => {
    const gongmun: Gongmun = { preset: "개조식", toc: true }, md = `# 가온천 정비\n\n${BODY}\n## 추진 계획\n\n□ 노면 정비\n`
    assert.ok(!(await read(await make(md, gongmun))).includes("목 차"))
    // 목차의 "추진 배경" 만 다른 글로 바꾼다
    const changed = await read(await make(md, gongmun, xml => { const at = xml.indexOf("추진 배경", xml.indexOf("__kordoc_toc")); return xml.slice(0, at) + "위약금 조항" + xml.slice(at + 5) }))
    assert.ok(changed.includes("위약금 조항"), changed)
  })
})

describe("제목 틀 판정", () => {
  const cell = (text: string, name?: string): { name?: string; lines: string[] } => ({ name, lines: text.split("\n") })
  it("제목 옆·위의 글, 둘 넘는 아래 글, 글 아닌 개체가 있으면 보통 표다", () => {
    const h1 = cell("제목", "__kordoc_h1")
    assert.deepEqual(readFrame([[h1], [cell("담당자")]], ["tbl", "t"]), { kind: "heading", level: 1, mark: h1, label: "", side: undefined, rest: [cell("담당자")] })
    for (const rows of [[[h1, cell("옆 글")]], [[cell("위 글")], [h1]], [[h1], [cell("가"), cell("나"), cell("다")]], [[h1], [cell("가")], [cell("나")]], [[h1, cell("둘", "__kordoc_h2")]]]) assert.equal(readFrame(rows, ["t"]), null, JSON.stringify(rows))
    for (const tag of ["pic", "equation", "footNote", "fieldBegin:CLICK_HERE", "modelElement"]) assert.equal(readFrame([[h1]], ["t", tag]), null, tag)
  })
  it("고친 제목에서 앞 칸 몫을 가른다", () => {
    const rows: Array<[string, string, string, [string, string] | null]> = [
      ["1", "민원", "2. 민원 현황", ["2", "민원 현황"]], ["1.", "민원", "나. 민원", ["나.", "민원"]], ["1", "민원", "민원 현황", ["", "민원 현황"]],
      ["1", "민원", "Ⅱ. 민원", null], ["1", "민원", "2.", null], ["1", "민원", "2026. 1. 민원", ["", "2026. 1. 민원"]],
      ["별 첨", "시설 목록", "붙임 시설 목록", ["붙 임", "시설 목록"]], ["별 첨", "시설 목록", "별첨 장비 목록", ["별 첨", "장비 목록"]], ["별 첨", "시설 목록", "참고 장비 목록", ["참 고", "장비 목록"]],
      ["별 첨", "시설 목록", "별첨\t시설 목록", ["별 첨", "시설 목록"]], ["별 첨", "시설 목록", "붙임\t시설 목록", ["붙 임", "시설 목록"]],
      ["별 첨", "시설 목록", "시설 목록", ["", "시설 목록"]], ["별 첨", "시설 목록", "주요 장비 목록", null], ["별 첨", "시설 목록", "1. 시설 목록", null],
    ]
    for (const [now, title, edited, want] of rows) assert.deepEqual(splitLabel(now, title, edited), want, `${now} / ${edited}`)
  })
})
