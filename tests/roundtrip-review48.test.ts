/**
 * 48차 리뷰 서식 보존 패치 결함 (patchHwpx·patchHwp·세션). 바이트는 모두 합성.
 * H10 좌표로 못 찾은 편집을 문서 전체 글 찾기로 다시 해 같은 글이 든 다른 표 칸을 고침
 * H11 머리말·꼬리말 블록과 같은 글의 본문 문단이 서로 바뀜
 * H12 큰 문서 거친 정렬에서 한 칸 밀린 짝을 덮어씀
 * M5 표 칸 하나를 고칠 때 같은 문서를 여러 번 다시 파싱함
 * M8 변경 추적으로 지운 문단에 편집이 들어감
 * M9 1×1 표 번호 줄의 장식 ** 를 글자나 굵게로 다룸
 * M10 세션 문단 편집이 굵은 run 과 보통 run 을 합치고 탭을 공백으로 바꿈
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "module"
import JSZip from "jszip"
import { markdownToHwpx, parse, patchHwpx, patchHwp, HwpxSession } from "../src/index.js"
import { splitMarkdownUnits } from "../src/roundtrip/markdown-units.js"
import { readRecords, TAG_PARA_TEXT } from "../src/hwp5/record.js"

const require = createRequire(import.meta.url)
const CFB = require("cfb")

// ─── HWPX 합성: kordoc 생성 문서의 첫 문단(구역 정의)은 두고 본문을 갈아 끼운다 ───

async function mkHwpx(body: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("머리 문단"))
  const x = await zip.file("Contents/section0.xml")!.async("string")
  const firstEnd = x.indexOf("</hp:p>") + "</hp:p>".length
  zip.file("Contents/section0.xml", x.slice(0, firstEnd) + "\n" + body + "\n</hs:sec>")
  return new Uint8Array(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }))
}

async function sectionXml(u8: Uint8Array): Promise<string> {
  return (await JSZip.loadAsync(u8)).file("Contents/section0.xml")!.async("string")
}

const P = (t: string): string => `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`

function tbl(rows: string[][], opts: { inline?: boolean; id?: string } = {}): string {
  const tr = rows.map((r, ri) => `<hp:tr>${r.map((c, ci) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${c}</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="${ci}" rowAddr="${ri}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="1000"/></hp:tc>`).join("")}</hp:tr>`).join("")
  return `<hp:tbl id="${opts.id ?? "77"}" rowCnt="${rows.length}" colCnt="${rows[0].length}" borderFillIDRef="1"><hp:sz width="10000" height="2000"/><hp:pos treatAsChar="${opts.inline ? 1 : 0}" vertRelTo="PARA" horzRelTo="PARA"/>${tr}</hp:tbl>`
}

const pageCtrl = (kind: "header" | "footer", t: string): string =>
  `<hp:ctrl><hp:${kind} id="1" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p></hp:subList></hp:${kind}></hp:ctrl>`

async function keepMd(u8: Uint8Array): Promise<string> {
  const r = await parse(u8, { layoutTables: "keep" })
  assert.ok(r.success)
  return r.markdown
}

// ─── HWP 5.x 합성 (무압축 CFB) ───

function rec(tagId: number, level: number, data: Buffer): Buffer {
  const header = Buffer.alloc(4)
  header.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
  return Buffer.concat([header, data])
}
const utf16 = (s: string): Buffer => Buffer.from(s, "utf16le")

/** 확장 컨트롤 글자 (8 WCHAR, 컨트롤 id 는 디스크 순서로 뒤집어 쓴다) */
function ctrlChar(code: number, id: string): Buffer {
  const b = Buffer.alloc(16)
  b.writeUInt16LE(code, 0)
  b.write([...id].reverse().join(""), 2, "ascii")
  b.writeUInt16LE(code, 14)
  return b
}

/** 글 조각·컨트롤 글자로 문단 하나 (+ 그 문단의 컨트롤 레코드). 글자 모양은 0 하나 */
function para(level: number, parts: Array<string | Buffer>, ctrls: Buffer[] = [], mask = 0): Buffer {
  const textData = Buffer.concat([...parts.map(p => (typeof p === "string" ? utf16(p) : p)), Buffer.from([0x0d, 0x00])])
  const header = Buffer.alloc(24)
  header.writeUInt32LE(textData.length / 2, 0)
  header.writeUInt32LE(mask, 4)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(1, 16)
  return Buffer.concat([rec(0x42, level, header), rec(0x43, level + 1, textData), rec(0x44, level + 1, Buffer.alloc(8)), rec(0x45, level + 1, Buffer.alloc(36)), ...ctrls])
}

/** 머리말·꼬리말 컨트롤 (문단 하나) */
function headFoot(level: number, kind: "head" | "foot", text: string): Buffer {
  const lh = Buffer.alloc(34)
  lh.writeUInt16LE(1, 0)
  return Buffer.concat([rec(0x47, level + 1, Buffer.concat([Buffer.from([...kind].reverse().join(""), "ascii"), Buffer.alloc(8)])), rec(0x48, level + 2, lh), para(level + 2, [text])])
}

/** 표 컨트롤 (칸마다 문단 하나) */
function tableCtrl(level: number, cells: string[][], inline = false): Buffer {
  const rows = cells.length, cols = cells[0].length
  const tableData = Buffer.alloc(18 + 2 * rows + 4)
  tableData.writeUInt16LE(rows, 4)
  tableData.writeUInt16LE(cols, 6)
  for (let r = 0; r < rows; r++) tableData.writeUInt16LE(cols, 18 + 2 * r)
  const ctrlData = Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])
  if (inline) ctrlData.writeUInt32LE(1, 4) // 글자처럼 취급
  const parts = [rec(0x47, level + 1, ctrlData), rec(0x4d, level + 2, tableData)]
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const lh = Buffer.alloc(34)
    lh.writeUInt16LE(1, 0); lh.writeUInt16LE(c, 8); lh.writeUInt16LE(r, 10); lh.writeUInt16LE(1, 12); lh.writeUInt16LE(1, 14)
    parts.push(rec(0x48, level + 2, lh), para(level + 2, [cells[r][c]]))
  }
  return Buffer.concat(parts)
}

/** 표를 담은 본문 문단 */
const tableHost = (cells: string[][], before = "", after = "", inline = false): Buffer =>
  para(0, [before, ctrlChar(0x0b, "tbl "), after].filter(x => x !== ""), [tableCtrl(0, cells, inline)], 1 << 11)

function buildHwp(sectionParts: Buffer[], docInfo = Buffer.alloc(0)): Uint8Array {
  const fileHeader = Buffer.alloc(256)
  fileHeader.write("HWP Document File", 0, "ascii")
  fileHeader[35] = 5
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/FileHeader", fileHeader)
  CFB.utils.cfb_add(cfb, "/DocInfo", docInfo)
  CFB.utils.cfb_add(cfb, "/BodyText/Section0", Buffer.concat(sectionParts))
  CFB.utils.cfb_add(cfb, "/PrvText", utf16("미리보기"))
  return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
}

function hwpRecords(u8: Uint8Array, stream: string) {
  return readRecords(Buffer.from(CFB.find(CFB.read(Buffer.from(u8), { type: "buffer" }), stream).content))
}

/** 편집 마크다운: units[i] 를 바꾼 판 */
const withUnit = (md: string, i: number, raw: string): string => splitMarkdownUnits(md).map((u, k) => (k === i ? raw : u.raw)).join("\n\n")

// ─── H10 ───

describe("좌표로 못 찾은 편집은 앞뒤 원문 블록 사이에서만 글로 찾는다 (H10)", () => {
  it("HWPX: 글자처럼 놓은 표 앞 글을 고쳐도 같은 글이 든 다른 표 칸은 그대로, 못 고친 편집은 건너뜀으로 알린다", async () => {
    const body = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>추진 현황 보고</hp:t>${tbl([["가", "나"], ["1", "2"]], { inline: true })}<hp:t>이상 끝</hp:t></hp:run></hp:p>\n`
      + `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${tbl([["추진 현황 보고", "비고"], ["3", "4"]], { id: "78" })}</hp:run></hp:p>\n` + P("맺음")
    const u8 = await mkHwpx(body)
    const md = await keepMd(u8)
    assert.ok(md.includes("\n추진 현황 보고\n"), md)
    const res = await patchHwpx(u8, md.replace("\n추진 현황 보고\n", "\n추진 현황 보고서\n"))
    assert.ok(res.success)
    const after = await keepMd(res.data!)
    assert.ok(after.includes("| 추진 현황 보고 | 비고 |"), `다른 표 칸이 바뀜 (applied=${res.applied}): ${after}`)
    assert.ok(res.skipped.some(s => s.after === "추진 현황 보고서"), JSON.stringify(res.skipped))
  })

  it("HWPX·HWP: 글자처럼 놓은 표 뒤 글을 고쳐도 바로 앞 경계인 그 표의 칸은 범위 밖이다", async () => {
    const check = async (u8: Uint8Array, patch: typeof patchHwpx) => {
      const md = await keepMd(u8)
      const ui = splitMarkdownUnits(md).findIndex(u => u.raw === "이상 끝")
      assert.ok(ui > 0, md)
      const res = await patch(u8, withUnit(md, ui, "이상 끝남"))
      assert.ok(res.success)
      const after = await keepMd(res.data!)
      assert.ok(after.includes("| 이상 끝 | 나 |"), `앞 표 칸이 바뀜 (applied=${res.applied}): ${after}`)
      assert.ok(res.applied === 0 ? res.skipped.length > 0 : after.includes("\n이상 끝남\n"), JSON.stringify(res.skipped))
    }
    await check(await mkHwpx(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>추진 현황 보고</hp:t>${tbl([["이상 끝", "나"], ["1", "2"]], { inline: true })}<hp:t>이상 끝</hp:t></hp:run></hp:p>\n` + P("맺음")), patchHwpx)
    await check(buildHwp([para(0, ["머리 문단"]), tableHost([["이상 끝", "나"], ["1", "2"]], "추진 현황 보고", "이상 끝", true), para(0, ["맺음"])]), patchHwp)
  })

  it("HWP: 같은 꼴 문서에서 문단 블록이 같은 글의 표 칸과 짝지어지지 않는다", async () => {
    const u8 = buildHwp([para(0, ["머리 문단"]), tableHost([["가", "나"], ["1", "2"]], "추진 현황 보고", "이상 끝", true),
      tableHost([["추진 현황 보고", "비고"], ["3", "4"]]), para(0, ["맺음"])])
    const md = await keepMd(u8)
    assert.ok(md.includes("\n추진 현황 보고\n") && md.includes("| 추진 현황 보고 | 비고 |"), md)
    const res = await patchHwp(u8, md.replace("\n추진 현황 보고\n", "\n추진 현황 보고서\n"))
    assert.ok(res.success)
    const after = await keepMd(res.data!)
    assert.ok(after.includes("| 추진 현황 보고 | 비고 |"), `다른 표 칸이 바뀜 (applied=${res.applied}): ${after}`)
    assert.ok(res.skipped.length > 0)
  })
})

// ─── H11 ───

describe("머리말·꼬리말 블록은 같은 글의 본문 문단과 짝짓지 않는다 (H11)", () => {
  it("HWPX: 머리말 블록을 고치면 머리말에 들어가고 같은 글의 본문 문단은 그대로", async () => {
    const u8 = await mkHwpx(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>보도자료 배포</hp:t>${pageCtrl("header", "보도자료 배포")}</hp:run></hp:p>` + P("본문 내용"))
    const md = await keepMd(u8)
    assert.equal(md, "보도자료 배포\n\n머리 문단\n\n보도자료 배포\n\n본문 내용")
    const res = await patchHwpx(u8, md.replace("보도자료 배포", "보도참고자료 배포"))
    assert.ok(res.success)
    const xml = await sectionXml(res.data!)
    const head = xml.indexOf("<hp:ctrl><hp:header")
    assert.ok(xml.slice(0, head).includes("<hp:t>보도자료 배포</hp:t>"), "편집하지 않은 본문 문단이 바뀜")
    assert.ok(xml.slice(head, xml.indexOf("</hp:header>")).includes("보도참고자료 배포"), "머리말에 들어가지 않음")
  })

  it("HWPX: 꼬리말과 같은 글의 마지막 본문 문단을 고쳐도 꼬리말은 그대로, 꼬리말 블록 편집은 꼬리말에", async () => {
    const u8 = await mkHwpx(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${pageCtrl("footer", "광진구청 총무과")}<hp:t>본문 첫 줄</hp:t></hp:run></hp:p>` + P("본문 둘째 줄") + P("광진구청 총무과"))
    const md = await keepMd(u8)
    assert.equal(md, "머리 문단\n\n본문 첫 줄\n\n본문 둘째 줄\n\n광진구청 총무과\n\n광진구청 총무과")
    const footerOf = (xml: string) => xml.slice(xml.indexOf("<hp:footer"), xml.indexOf("</hp:footer>"))
    const body = await patchHwpx(u8, withUnit(md, 3, "광진구청 행정지원과"))
    assert.equal(body.applied, 1)
    assert.ok(footerOf(await sectionXml(body.data!)).includes("광진구청 총무과"), "꼬리말이 바뀜")
    assert.equal(await keepMd(body.data!), withUnit(md, 3, "광진구청 행정지원과"))
    const foot = await patchHwpx(u8, withUnit(md, 4, "광진구청 행정지원과"))
    assert.equal(foot.applied, 1)
    assert.ok(footerOf(await sectionXml(foot.data!)).includes("광진구청 행정지원과"), "꼬리말에 들어가지 않음")
    assert.equal(await keepMd(foot.data!), withUnit(md, 4, "광진구청 행정지원과"))
  })

  it("HWP: 머리말 블록 편집은 머리말에, 꼬리말 블록 편집은 꼬리말에 (같은 글의 본문 문단은 그대로)", async () => {
    const head = buildHwp([para(0, ["머리 문단"]), para(0, ["보도자료 배포", ctrlChar(0x10, "head")], [headFoot(0, "head", "보도자료 배포")], 1 << 16), para(0, ["본문 내용"])])
    const md = await keepMd(head)
    assert.equal(md, "보도자료 배포\n\n머리 문단\n\n보도자료 배포\n\n본문 내용")
    const r1 = await patchHwp(head, withUnit(md, 0, "보도참고자료 배포"))
    assert.equal(await keepMd(r1.data!), withUnit(md, 0, "보도참고자료 배포"), JSON.stringify(r1.skipped))

    const foot = buildHwp([para(0, ["머리 문단"]), para(0, [ctrlChar(0x10, "foot"), "본문 첫 줄"], [headFoot(0, "foot", "광진구청 총무과")], 1 << 16), para(0, ["광진구청 총무과"])])
    const md2 = await keepMd(foot)
    assert.equal(md2, "머리 문단\n\n본문 첫 줄\n\n광진구청 총무과\n\n광진구청 총무과")
    const r2 = await patchHwp(foot, withUnit(md2, 3, "광진구청 행정지원과"))
    assert.equal(await keepMd(r2.data!), withUnit(md2, 3, "광진구청 행정지원과"), JSON.stringify(r2.skipped))
  })
})

// ─── H12 ───

describe("거친 정렬의 수정 짝은 종류·유사도가 맞을 때만 적용한다 (H12)", () => {
  it("HWPX: 2,200 유닛 문서에서 1,000곳을 고치고 앞 문단 하나를 빼고 뒤에 하나를 넣어도 제목·본문이 서로 덮어써지지 않는다", async () => {
    const N = 2200
    const md0 = Array.from({ length: N }, (_, i) => (i % 10 === 0 ? `## 제목 ${i / 10 + 1}` : `문단 ${i + 1}번 내용입니다.`)).join("\n\n")
    const u8 = new Uint8Array(await markdownToHwpx(md0))
    const units = splitMarkdownUnits(await keepMd(u8)).map(u => u.raw)
    const ed = units.map((u, i) => (!u.startsWith("##") && i % 2 === 1 && i < 2000 ? u.replace("내용입니다", "내용이다") : u))
    ed.splice(2, 1)
    ed.splice(2100, 0, "새로 넣은 문단")
    const res = await patchHwpx(u8, ed.join("\n\n"))
    assert.ok(res.success)
    const after = splitMarkdownUnits(await keepMd(res.data!)).map(u => u.raw)
    assert.equal(after.filter(u => u.startsWith("\\##")).length, 0, `본문 문단에 "##" 가 글자째: ${after.find(u => u.startsWith("\\##"))}`)
    assert.equal(after.filter(u => /^## 문단/.test(u)).length, 0, "제목 문단에 본문 글")
    assert.ok(res.skipped.length > 0)
  })

  it("HWP: 짧은 항목과 긴 설명이 번갈아 나오는 문서에서 한 칸 밀린 짝은 건너뛴다", async () => {
    const N = 2200
    const text = (i: number) => (i % 2 === 0 ? `가. 항목 ${i}` : `이 문단은 ${i}번째 설명으로, 앞 항목의 처리 기준과 일정을 자세히 적은 긴 문장입니다.`)
    const u8 = buildHwp(Array.from({ length: N }, (_, i) => para(0, [text(i)])))
    const units = splitMarkdownUnits(await keepMd(u8)).map(u => u.raw)
    assert.equal(units.length, N)
    const ed = units.map((u, i) => (i % 2 === 1 && i < 2050 ? u.replace("긴 문장입니다", "긴 문장이다") : u))
    ed.splice(4, 1)
    ed.splice(2100, 0, "가. 새 항목")
    const res = await patchHwp(u8, ed.join("\n\n"))
    assert.ok(res.success)
    const after = splitMarkdownUnits(await keepMd(res.data!)).map(u => u.raw)
    assert.equal(after.length, N)
    // 문단 수는 그대로라 자리마다 원래 종류(항목·설명)를 지켜야 한다. 밀린 짝을 덮어쓰면 항목 자리에 설명이 들어간다
    const swapped = after.filter((u, i) => u.startsWith("가.") !== (i % 2 === 0))
    assert.equal(swapped.length, 0, `종류가 바뀐 문단 ${swapped.length}곳 (예: ${swapped[0]})`)
  })
})

// ─── M8 ───

describe("변경 추적으로 지운 문단은 편집 대상이 아니다 (M8)", () => {
  it("HWPX: 지운 문단과 같은 글의 보이는 문단을 고치면 보이는 문단이 바뀐다", async () => {
    const u8 = await mkHwpx(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t><hp:deleteBegin Id="1" TcId="1"/>회의 결과 보고<hp:deleteEnd Id="1" TcId="1" paraend="0"/></hp:t></hp:run></hp:p>` + P("회의 결과 보고") + P("끝"))
    const md = await keepMd(u8)
    assert.equal(md, "머리 문단\n\n회의 결과 보고\n\n끝")
    const edited = md.replace("회의 결과 보고", "회의 결과 알림")
    const res = await patchHwpx(u8, edited)
    assert.equal(res.applied, 1)
    assert.equal(await keepMd(res.data!), edited)
    assert.ok((await sectionXml(res.data!)).includes("<hp:deleteBegin Id=\"1\" TcId=\"1\"/>회의 결과 보고<hp:deleteEnd"), "지운 글이 바뀜")
  })
})

// ─── M9 ───

describe("1×1 표 번호 줄의 장식 ** 는 글자도 굵게도 아니다 (M9)", () => {
  it("HWPX: 번호 줄 뒤에 글을 붙여도 ** 가 문서 글에 들어가지 않는다", async () => {
    const u8 = await mkHwpx(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${tbl([["7. 제출서류"]])}</hp:run></hp:p>\n` + P("끝 문단"))
    const md = await keepMd(u8)
    assert.ok(md.includes("**7. 제출서류**"), md)
    const res = await patchHwpx(u8, md.replace("**7. 제출서류**", "**7. 제출서류** (붙임 참조)"))
    assert.equal(res.applied, 1)
    const xml = await sectionXml(res.data!)
    assert.ok(!xml.includes("**"), `문서 글에 마크다운 표지: ${xml.match(/<hp:t>[^<]*\*\*[^<]*<\/hp:t>/g)}`)
    assert.ok(xml.includes("7. 제출서류 (붙임 참조)"))
  })

  it("HWPX: 번호 줄의 낱말 하나만 고치면 새 낱말도 원래 글자 모양 그대로", async () => {
    const u8 = await mkHwpx(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${tbl([["2026. 5월호 소식 게재"]])}</hp:run></hp:p>` + P("끝 문단"))
    const md = await keepMd(u8)
    assert.ok(md.includes("**2026. 5월호 소식 게재**"), md)
    const res = await patchHwpx(u8, md.replace("소식", "알림"))
    assert.equal(res.applied, 1)
    assert.deepEqual(res.skipped, [])
    const runs = [...(await sectionXml(res.data!)).matchAll(/<hp:run charPrIDRef="(\d+)"><hp:t>([^<]*)<\/hp:t>/g)].filter(m => /알림|5월호|게재/.test(m[2]))
    assert.ok(runs.length > 0 && runs.every(m => m[1] === "0"), runs.map(m => `${m[1]}:${m[2]}`).join(" | "))
  })

  // 글자 모양 0 = 보통 (굵게 짝을 만들 수 있게 ID_MAPPINGS·CHAR_SHAPE 를 둔 DocInfo)
  const charShape = (attr: number): Buffer => { const b = Buffer.alloc(74); b.writeUInt32LE(100, 42); b.writeUInt32LE(attr, 46); return b }
  const idMappings = Buffer.alloc(72); idMappings.writeInt32LE(1, 36)
  const docInfo = Buffer.concat([rec(0x11, 0, idMappings), rec(0x15, 0, charShape(0)), rec(0x19, 0, Buffer.alloc(54))])

  it("HWP: 번호 줄의 낱말 하나를 바꿔도 굵은 글자 모양을 만들지 않는다", async () => {
    const u8 = buildHwp([para(0, ["머리 문단"]), tableHost([["1. 해당란이 부족할 때에는 별지를 이용합니다."]]), para(0, ["끝 문단"])], docInfo)
    const md = await keepMd(u8)
    assert.ok(md.includes("**1. 해당란이 부족할 때에는 별지를 이용합니다.**"), md)
    const res = await patchHwp(u8, md.replace("부족할", "모자랄"))
    assert.equal(res.applied, 1)
    assert.deepEqual(res.skipped, [])
    assert.equal(hwpRecords(res.data!, "/DocInfo").filter(r => r.tagId === 0x15).length, 1, "글자 모양을 새로 만듦")
    const recs = hwpRecords(res.data!, "/BodyText/Section0")
    const ti = recs.findIndex(r => r.tagId === TAG_PARA_TEXT && r.data.toString("utf16le").startsWith("1. 해당란이 모자랄"))
    assert.ok(ti >= 0)
    assert.equal(recs[ti + 1].data.length, 8, "칸 문단 글자 모양이 갈라짐")
  })

  it("HWP: 번호 줄 뒤에 글을 붙여도 ** 가 글자로 들어가지 않는다", async () => {
    const u8 = buildHwp([para(0, ["머리 문단"]), tableHost([["2. 담당업무"]]), para(0, ["끝 문단"])])
    const md = await keepMd(u8)
    assert.ok(md.includes("**2. 담당업무**"), md)
    const res = await patchHwp(u8, md.replace("**2. 담당업무**", "**2. 담당업무** (변경)"))
    assert.equal(res.applied, 1)
    const after = await keepMd(res.data!)
    assert.ok(after.includes("**2. 담당업무 (변경)**") && !after.includes("\\*"), after)
  })
})

// ─── M10 ───

describe("세션 문단 편집은 바뀐 자리만 고친다 (M10)", () => {
  it("굵은 run 과 보통 run 을 합치지 않는다", async () => {
    const u8 = new Uint8Array(await markdownToHwpx("첫 문단\n\n**굵은 제목** 본문 글"))
    const s = await HwpxSession.open(u8)
    const bi = s.blocks.findIndex(b => b.text === "굵은 제목 본문 글")
    assert.ok(bi >= 0)
    const res = await s.patchBlocks([{ blockIndex: bi, newText: "굵은 제목 본문 글자" }])
    assert.equal(res.applied, 1)
    assert.match(await sectionXml(res.data!), /<hp:run charPrIDRef="1"><hp:t>굵은 제목<\/hp:t><\/hp:run><hp:run charPrIDRef="0"><hp:t> 본문 글자<\/hp:t>/)
  })

  it("hp:t 안 탭 요소를 지킨다", async () => {
    const u8 = await mkHwpx(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>기간<hp:tab/>2026년</hp:t></hp:run></hp:p>`)
    const s = await HwpxSession.open(u8)
    const bi = s.blocks.findIndex(b => b.text?.startsWith("기간"))
    const res = await s.patchBlocks([{ blockIndex: bi, newText: s.blocks[bi].text!.replace("2026", "2027") }])
    assert.equal(res.applied, 1)
    assert.ok((await sectionXml(res.data!)).includes("기간<hp:tab/>2027년"))
  })
})

// ─── M5 ───

describe("표 칸 하나를 고칠 때 문서를 필요한 만큼만 다시 파싱한다 (M5)", () => {
  /** patchHwpx 한 번이 ZIP 을 연 횟수 = 패처 자신 1 + 문서 파싱 수 (파서는 파싱마다 한 번 연다) */
  async function zipOpens(u8: Uint8Array, edited: string, options?: { verify?: boolean }): Promise<number> {
    const orig = JSZip.loadAsync
    let n = 0
    JSZip.loadAsync = ((...args: Parameters<typeof orig>) => { n++; return orig.apply(JSZip, args) }) as typeof orig
    try {
      assert.equal((await patchHwpx(u8, edited, options)).applied, 1)
    } finally {
      JSZip.loadAsync = orig
    }
    return n
  }

  it("칸 글만 고친 편집은 원본 구조 파싱 1번 + 기본 출력 파싱 1번 + 패치본 재파싱 1번 (종전 5번: 끝 빈 열 보존 추출·미리보기용 기본 출력 파싱을 따로 했다)", async () => {
    const md0 = "| 번호 | 이름 | 값 |\n| --- | --- | --- |\n" + Array.from({ length: 50 }, (_, i) => `| ${i + 1} | 이름${i} | 값${i} |`).join("\n")
    const u8 = new Uint8Array(await markdownToHwpx(md0))
    assert.ok((await JSZip.loadAsync(u8)).file("Preview/PrvText.txt"), "미리보기 글이 있는 문서")
    const edited = (await keepMd(u8)).replace("| 값0 |", "| 값영 |")
    assert.equal(await zipOpens(u8, edited), 1 + 3)
    assert.equal(await zipOpens(u8, edited, { verify: false }), 1 + 3)
  })
})
