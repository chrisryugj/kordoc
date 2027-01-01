/**
 * patchHwp 안전 게이트·실파일: no-op 실파일 바이트 동일, 빈 표 visual 무수정, 탭·암호화·변경 추적, 행·문단 더하기·빼기, 비수정 스트림 보존.
 * 합성 빌더는 fixtures/hwp5-patch-fixture.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { patchHwp } from "../src/roundtrip/hwp5-patch.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { FLAG_ENCRYPTED, readRecords } from "../src/hwp5/record.js"
import { FLAG_TRACK_CHANGES } from "../src/hwp5/record.js"
import { CFB, rec, utf16, paragraph, paragraphWithTab, table2x2, tableMerged, buildHwp } from "./fixtures/hwp5-patch-fixture.js"

// ─── 실파일 스윕 (bench/corpus/hwp5 — gitignore, 존재할 때만 실행) ───

const HWP5_CORPUS = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "hwp5")

describe("patchHwp e2e: 실파일 (.hwp)", { skip: !existsSync(HWP5_CORPUS) }, () => {
  it("no-op 패치는 전 실파일 바이트 동일", async () => {
    const files = readdirSync(HWP5_CORPUS).filter(f => f.endsWith(".hwp"))
    for (const f of files) {
      const buf = readFileSync(join(HWP5_CORPUS, f))
      let md: string
      try { md = parseHwp5Document(buf).markdown } catch { continue }
      const r = await patchHwp(new Uint8Array(buf), md)
      assert.equal(r.success, true, `${f}: ${r.error}`)
      assert.equal(r.applied, 0, f)
      assert.deepEqual(Buffer.from(r.data!), buf, `${f}: no-op 바이트 불일치`)
    }
  })

  it("셀 비우기 → 재채움 왕복 — 실제 한컴 빈 문단 구조에서 채우기 검증", async () => {
    const path = join(HWP5_CORPUS, "merging-cell.hwp")
    if (!existsSync(path)) return
    const buf = readFileSync(path)
    const md = parseHwp5Document(buf).markdown
    assert.ok(md.includes("| 1,1 |"), `표 셀 렌더 확인: ${md.slice(0, 120)}`)

    const r1 = await patchHwp(new Uint8Array(buf), md.replace("| 1,1 |", "|  |"))
    assert.equal(r1.applied, 1, `비우기: ${JSON.stringify(r1.skipped)}`)
    const md1 = parseHwp5Document(Buffer.from(r1.data!)).markdown
    assert.ok(md1.includes("|  |"), "비운 셀이 재파싱에 반영")

    const r2 = await patchHwp(new Uint8Array(Buffer.from(r1.data!)), md1.replace("|  |", "| 재채움 |"))
    assert.equal(r2.applied, 1, `재채움: ${JSON.stringify(r2.skipped)}`)
    assert.equal(r2.skipped.length, 0)
    const md2 = parseHwp5Document(Buffer.from(r2.data!)).markdown
    assert.ok(md2.includes("| 재채움 |"), "재채움이 재파싱에 반영")
    assert.equal(r2.verification?.stats.modified, 0)
  })
})

describe("patchHwp — 빈 표 visual 무수정", () => {
  const fill = Buffer.alloc(26)
  for (let k = 0; k < 4; k++) fill[2 + 6 * k] = 1
  const table = Buffer.concat(readRecords(table2x2([["", ""], ["", ""]])).map(r => {
    if (r.tagId === 0x48) r.data.writeUInt16LE(1, 32)
    return rec(r.tagId, r.level, r.data)
  }))
  const hwp = buildHwp([paragraph("첫 안내"), table, paragraph("끝 안내")], 0, rec(0x14, 0, fill))
  const visual = parseHwp5Document(Buffer.from(hwp)).markdown
  const keep = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown

  it("HTML 빈 표를 포함한 동일 visual 출력은 바이트 보존과 잔차 없는 검증", async () => {
    assert.notEqual(keep, visual)
    assert.ok(visual.includes("<table>"), visual)
    const r = await patchHwp(hwp, visual)
    assert.equal(r.success, true, r.error)
    assert.equal(r.applied, 0)
    assert.deepEqual(r.skipped, [])
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
    assert.equal(r.verification?.stats.added, 0)
    assert.equal(r.verification?.stats.removed, 0)
    assert.equal(r.verification?.stats.modified, 0)
  })

  it("verify:false도 바이트를 보존하고 검증 필드는 생략", async () => {
    const r = await patchHwp(hwp, visual, { verify: false })
    assert.equal(r.success, true, r.error)
    assert.equal(r.applied, 0)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
    assert.equal(r.verification, undefined)
  })

  it("기본 출력에서 고친 본문은 원본에 들어가고, 옮길 수 없는 편집(두 출력에서 모양이 다른 빈 표 채우기)은 원본 구조 출력을 요구한다", async () => {
    const edited = visual.replace("첫 안내", "바꾼 안내"), ok = await patchHwp(hwp, edited)
    assert.deepEqual([ok.success, ok.applied, ok.skipped], [true, 1, []], ok.error)
    assert.equal(parseHwp5Document(Buffer.from(ok.data!)).markdown, edited)
    const r = await patchHwp(hwp, edited.replace("<th></th>", "<th>값</th>"))
    assert.equal(r.success, false)
    assert.equal(r.applied, 0)
    assert.equal(r.data, undefined)
    assert.match(r.error!, /keep-layout-tables/)
  })
})

describe("patchHwp — 안전 게이트", () => {
  it("컨트롤 문자(탭) 포함 문단 — 바뀐 자리가 글자만 덮으면 그 바이트만 바꾸고 탭은 그대로 둔다", async () => {
    const hwp = buildHwp([paragraphWithTab("탭이 있는 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("탭이 있는 문단", "탭이 없는 문단"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/BodyText/Section0")!.content))
    const text = recs.find(x => x.tagId === 0x43)!.data
    assert.equal(text.readUInt16LE(0), 0x09, "앞 탭 보존")
    assert.equal(text.subarray(16).toString("utf16le"), "탭이 없는 문단\r")
    assert.equal(recs.find(x => x.tagId === 0x42)!.data.readUInt32LE(0), text.length / 2, "nChars")
  })

  it("편집이 제어 문자에 걸치면 graceful skip — 파일은 그대로", async () => {
    const tab = Buffer.alloc(16); tab.writeUInt16LE(0x09, 0)
    const textData = Buffer.concat([utf16("앞글"), tab, utf16("뒤글"), Buffer.from([0x0d, 0x00])])
    const header = Buffer.alloc(24)
    header.writeUInt32LE(textData.length / 2, 0)
    header.writeUInt32LE(1 << 9, 4)
    header.writeUInt16LE(1, 12)
    header.writeUInt16LE(1, 16)
    const hwp = buildHwp([Buffer.concat([rec(0x42, 0, header), rec(0x43, 1, textData), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, Buffer.alloc(36))])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const target = md.split("\n\n").find(u => u.includes("앞글"))!
    const r = await patchHwp(hwp, md.replace(target, "앞글바꿈뒤글"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 0)
    assert.ok(r.skipped.length >= 1)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
  })

  /** 배포 일시 칸처럼 낱말 사이에 고정폭 빈칸·비분리 빈칸·탭이 낀 문단 */
  const ctrlPara = (parts: Array<string | number>, mask: number): Buffer => {
    const textData = Buffer.concat([...parts.map(p => {
      if (typeof p === "string") return utf16(p)
      const b = Buffer.alloc(p === 0x09 ? 16 : 2); b.writeUInt16LE(p, 0)
      return b
    }), Buffer.from([0x0d, 0x00])])
    const header = Buffer.alloc(24)
    header.writeUInt32LE(textData.length / 2, 0)
    header.writeUInt32LE(mask, 4)
    header.writeUInt16LE(1, 12)
    header.writeUInt16LE(1, 16)
    return Buffer.concat([rec(0x42, 0, header), rec(0x43, 1, textData), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, Buffer.alloc(36))])
  }
  const textOf = (hwp: Uint8Array): Buffer => readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(hwp)), "/BodyText/Section0")!.content)).find(x => x.tagId === 0x43)!.data

  it("잇단 낱말을 바꿀 때 그 사이 특수 공백은 바이트째 남긴다", async () => {
    for (const sep of [0x1f, 0x1e]) {
      const hwp = buildHwp([ctrlPara(["2026.", sep, "8.", sep, "27.(목)", sep, "10:00 배포"], (1 << sep) >>> 0)])
      const md = parseHwp5Document(Buffer.from(hwp)).markdown
      const to = md.replace(/8\.(\s)27\.\(목\)(\s)10:00/, "9.$13.(금)$211:30")
      assert.notEqual(to, md)
      const r = await patchHwp(hwp, to)
      assert.equal(r.applied, 1, JSON.stringify(r.skipped))
      const text = textOf(r.data!), gap = String.fromCharCode(sep)
      assert.equal(text.toString("utf16le"), `2026.${gap}9.${gap}3.(금)${gap}11:30 배포\r`)
    }
  })

  it("강제 줄바꿈과 특수 공백이 같이 든 문단도 고친다", async () => {
    const hwp = buildHwp([ctrlPara(["2026.", 0x1f, "8. 30.(일) 12:00\n< 8. 31.(월) 조간 >"], (1 << 31) >>> 0)])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("30.(일)", "29.(토)").replace("31.(월)", "30.(일)"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.equal(textOf(r.data!).toString("utf16le"), "2026.\u001f8. 29.(토) 12:00\n< 8. 30.(일) 조간 >\r")
  })

  it("낱말 수가 달라져도 특수 공백은 앞에서부터 짝지어 남긴다", async () => {
    const hwp = buildHwp([ctrlPara(["주의 : 8월", 0x1f, "30일 (일요일)", 0x1f, "낮 12시부터 보도가능"], (1 << 31) >>> 0)])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    for (const [to, want] of [["7월 15일 (수요일) 오전 11시 20분부터", "7월\u001f15일 (수요일)\u001f오전 11시 20분부터"], ["7월 15일(수) 낮부터", "7월\u001f15일(수)\u001f낮부터"]]) {
      const r = await patchHwp(hwp, md.replace(/8월\s30일 \(일요일\)\s낮 12시부터/, to))
      assert.equal(r.applied, 1, JSON.stringify(r.skipped))
      assert.equal(textOf(r.data!).toString("utf16le"), `주의 : ${want} 보도가능\r`)
    }
  })

  it("낱말 수가 달라져 특수 공백 자리를 못 정하면 건너뛴다", async () => {
    const hwp = buildHwp([ctrlPara(["가을", 0x1f, "행사", 0x1f, "안내"], (1 << 31) >>> 0)])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace(/가을\s행사\s안내/, "봄맞이대청소"))
    assert.equal(r.applied, 0)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
  })

  it("암호화 문서는 전체 거부", async () => {
    const hwp = buildHwp([paragraph("본문")], FLAG_ENCRYPTED)
    const r = await patchHwp(hwp, "아무 마크다운")
    assert.equal(r.success, false)
    // 열기 암호 문서는 파서와 같은 암호 안내로 거절한다
    assert.match(r.error!, /암호로 보호된 HWP 문서입니다/)
  })

  it("변경 추적 문서는 고친 본문이 한글에 보이도록 추적 표시를 끄고 알린다", async () => {
    const hwp = buildHwp([paragraph("고칠 문단"), paragraph("그대로")], FLAG_TRACK_CHANGES)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("고칠 문단", "고친 문단"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const flags = Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/FileHeader").content).readUInt32LE(36)
    assert.equal(flags & FLAG_TRACK_CHANGES, 0)
    assert.match(r.warnings?.[0] ?? "", /변경 내용 추적/)
    // 고친 것이 없으면 원본 그대로(추적 표시 유지)
    const noop = await patchHwp(hwp, md)
    assert.deepEqual(Buffer.from(noop.data!), Buffer.from(hwp))
    assert.equal(noop.warnings, undefined)
  })

  it("표 행 더하기·빼기 — 앞 행 칸을 본떠 끼우고, 행 주소·TABLE 행 수를 맞춘다, 짝지어진 행의 칸 고침도 함께", async () => {
    const hwp = buildHwp([table2x2([["항목", "값"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    const tableInfo = (data: Uint8Array) => {
      const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(data)), "/BodyText/Section0").content))
      const t = recs.find(x => x.tagId === 0x4d)!
      return { rows: t.data.readUInt16LE(4), rowAddrs: recs.filter(x => x.tagId === 0x48).map(x => x.data.readUInt16LE(10)) }
    }
    for (const [edited, want, rows, label] of [
      [md.replace("| 점수 | 80 |", "| 점수 | 80 |\n| 등급 | 우수 |"), "| 점수 | 80 |\n| 등급 | 우수 |", 3, "끝에 행 더하기"],
      [md.replace("| 점수 | 80 |", "| 등급 | 우수 |\n| 점수 | 80 |"), "| 등급 | 우수 |\n| 점수 | 80 |", 3, "가운데 행 넣기"],
      [md.replace("| 점수 | 80 |", "| 점수 | 90 |\n| 등급 | 우수 |"), "| 점수 | 90 |\n| 등급 | 우수 |", 3, "더하며 칸 고치기"],
    ] as const) {
      const r = await patchHwp(hwp, edited)
      assert.ok(r.applied >= 1, `${label}: ${r.applied} ${JSON.stringify(r.skipped)}`)
      assert.deepEqual(r.skipped, [], label)
      const out = parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown
      assert.ok(out.includes(want), `${label}: ${JSON.stringify(md)} → ${JSON.stringify(out)}`)
      const t = tableInfo(r.data!)
      assert.equal(t.rows, rows, `${label}: TABLE 행 수`)
      assert.deepEqual(t.rowAddrs, Array.from({ length: rows * 2 }, (_, k) => Math.floor(k / 2)), `${label}: 행 주소`)
    }
    const three = await patchHwp(hwp, md.replace("| 점수 | 80 |", "| 점수 | 80 |\n| 등급 | 우수 |"))
    const md3 = parseHwp5Document(Buffer.from(three.data!), { layoutTables: "keep" }).markdown
    const del = await patchHwp(three.data!, md3.replace("| 점수 | 80 |\n", ""))
    assert.equal(del.applied, 1)
    assert.doesNotMatch(parseHwp5Document(Buffer.from(del.data!), { layoutTables: "keep" }).markdown, /점수/)
    assert.equal(tableInfo(del.data!).rows, 2)
  })

  it("병합 표(HTML) 행 더하기·빼기 — 머리 행 병합은 그대로, 합친 칸 없는 행을 본뜬다", async () => {
    const hwp = buildHwp([tableMerged("머리글", "왼쪽", "오른쪽")])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.match(md, /<tr><td>왼쪽<\/td><td>오른쪽<\/td><\/tr>/)
    const add = await patchHwp(hwp, md.replace("<tr><td>왼쪽</td><td>오른쪽</td></tr>", "<tr><td>왼쪽</td><td>오른쪽</td></tr>\n<tr><td>새 왼쪽</td><td>새 오른쪽</td></tr>"))
    assert.equal(add.applied, 1, JSON.stringify(add.skipped))
    const out = parseHwp5Document(Buffer.from(add.data!), { layoutTables: "keep" }).markdown
    assert.match(out, /<th colspan="2">머리글<\/th>/)
    assert.match(out, /<tr><td>왼쪽<\/td><td>오른쪽<\/td><\/tr>\n<tr><td>새 왼쪽<\/td><td>새 오른쪽<\/td><\/tr>/)
    const del = await patchHwp(add.data!, out.replace("<tr><td>왼쪽</td><td>오른쪽</td></tr>\n", ""))
    assert.equal(del.applied, 1, JSON.stringify(del.skipped))
    assert.doesNotMatch(parseHwp5Document(Buffer.from(del.data!), { layoutTables: "keep" }).markdown, /<td>왼쪽<\/td>/)
  })

  it("강제 줄바꿈 든 칸 문단 — 문단 안 두 줄 사이는 그 문단 줄로, 문단 사이는 새 문단, 줄이 다 빠진 문단은 지운다 (#249)", async () => {
    const hwp = buildHwp([table2x2([["항목", "경과"], ["기록", ["첫 줄\n둘째 줄", "셋째 줄"]]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.match(md, /첫 줄<br>둘째 줄<br>셋째 줄/)
    const heads = (data: Uint8Array) => {
      const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(data)), "/BodyText/Section0").content))
      const li = recs.map(x => x.tagId).lastIndexOf(0x48)
      return { count: recs[li].data.readUInt16LE(0), paras: recs.slice(li + 1).filter(x => x.tagId === 0x42 && x.level === recs[li].level).length }
    }
    for (const [cell, paras, label] of [
      ["첫 줄<br>사이 줄<br>둘째 줄<br>셋째 줄", 2, "문단 안 두 줄 사이"],
      ["첫 줄<br>둘째 줄<br>새 문단<br>셋째 줄", 3, "문단 사이"],
      ["첫 줄<br>둘째 줄", 1, "문단째 지우기"],
      ["첫 줄 고침<br>둘째 줄<br>셋째 줄", 2, "같은 줄 수 고치기"],
    ] as const) {
      const r = await patchHwp(hwp, md.replace("첫 줄<br>둘째 줄<br>셋째 줄", cell))
      assert.equal(r.applied, 1, label)
      assert.deepEqual(r.skipped, [], label)
      assert.match(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown, new RegExp(`\\| ${cell} \\|`), label)
      const h = heads(r.data!)
      assert.equal(h.paras, paras, `${label}: 칸 문단 수`)
      assert.equal(h.count, paras, `${label}: 칸 머리 문단 수`)
    }
  })

  it("본문 문단 더하기·빼기 — 평문 새 문단은 앞 문단 모양으로, 맨 문단은 지운다, 서식 든 새 블록은 건너뜀", async () => {
    const hwp = buildHwp([paragraph("첫째 문단입니다"), paragraph("둘째 문단입니다"), paragraph("셋째 문단입니다")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const topHeads = (data: Uint8Array) => readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(data)), "/BodyText/Section0").content))
      .filter(x => x.tagId === 0x42 && x.level === 0)
    for (const [edited, label] of [
      [md.replace("둘째 문단입니다", "둘째 문단입니다\n\n새로 넣은 문단입니다"), "가운데 더하기"],
      [md + "\n\n끝에 넣은 문단입니다", "끝에 더하기"],
      [md.replace("\n\n둘째 문단입니다", ""), "가운데 빼기"],
      [md.replace("\n\n셋째 문단입니다", ""), "끝 빼기"],
      [md.replace("둘째 문단입니다", "둘째 문단입니다\n\n[붙임 1] 사업 계획서"), "대괄호 든 평문 더하기"],
      [md.replace("둘째 문단입니다", "둘째 문단입니다\n\n**굵은** 새 문단입니다"), "굵은 조각 든 새 문단"],
    ] as const) {
      const r = await patchHwp(hwp, edited)
      assert.ok(r.applied >= 1, label)
      // 합성 문서는 DocInfo 글자 모양이 없어 굵은 짝을 못 만든다 — 글만 넣고 부분 적용으로 알린다(서식은 실제 문서 시험에서)
      assert.deepEqual(r.skipped.filter(x => !x.partial), [], label)
      assert.equal(parseHwp5Document(Buffer.from(r.data!)).markdown.trim().replace(/\*\*/g, ""), edited.trim().replace(/\*\*/g, ""), label)
      const heads = topHeads(r.data!)
      assert.deepEqual(heads.map(h => h.data.readUInt32LE(0) >>> 31), heads.map((_, k) => (k === heads.length - 1 ? 1 : 0)), `${label}: 마지막 문단 표시`)
    }
    const fmt = await patchHwp(hwp, md + "\n\n## 새 제목")
    assert.ok(fmt.skipped.some(s => s.reason.includes("추가")), "서식 든 새 블록은 건너뜀")
  })

  it("칸 줄(문단) 더하기·빼기 — 새 줄은 제 문단으로, 칸 문단 수·마지막 문단 표시를 맞춘다 (#249)", async () => {
    const hwp = buildHwp([table2x2([["항목", "경과"], ["기록", ["첫째 줄", "둘째 줄", "셋째 줄"]]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.match(md, /첫째 줄<br>둘째 줄<br>셋째 줄/)
    const cases: Array<[string, string]> = [
      ["첫째 줄<br>추가 줄<br>둘째 줄<br>셋째 줄", "가운데 더하기"],
      ["첫째 줄<br>둘째 줄<br>셋째 줄<br>넷째 줄", "끝에 더하기"],
      ["영째 줄<br>첫째 줄<br>둘째 줄<br>셋째 줄", "앞에 더하기"],
      ["첫째 줄<br>셋째 줄", "가운데 빼기"],
      ["첫째 줄<br>둘째 줄", "끝 빼기"],
      ["첫째 줄 고침<br>새 줄<br>둘째 줄<br>셋째 줄", "고치며 더하기"],
    ]
    for (const [cell, label] of cases) {
      const r = await patchHwp(hwp, md.replace("첫째 줄<br>둘째 줄<br>셋째 줄", cell))
      assert.equal(r.applied, 1, label)
      assert.deepEqual(r.skipped, [], label)
      assert.match(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown, new RegExp(`\\| ${cell} \\|`), label)
      // 레코드: 칸 머리 문단 수 = 문단 수, 마지막 문단에만 끝 표시
      const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/BodyText/Section0").content))  // buildHwp 는 압축 안 함
      const li = recs.map(x => x.tagId).lastIndexOf(0x48)
      const heads = recs.slice(li + 1).filter(x => x.tagId === 0x42 && x.level === recs[li].level)
      assert.equal(recs[li].data.readUInt16LE(0), heads.length, label)
      assert.deepEqual(heads.map(h => h.data.readUInt32LE(0) >>> 31), heads.map((_, k) => (k === heads.length - 1 ? 1 : 0)), label)
    }
  })

  it("비수정 스트림(FileHeader·DocInfo)은 바이트 보존, 미리보기 글(PrvText)은 고친 본문으로 (#248)", async () => {
    const hwp = buildHwp([paragraph("수정될 문단"), paragraph("고정 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("수정될 문단", "바뀐 문단"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const c1 = CFB.parse(Buffer.from(hwp))
    const c2 = CFB.parse(Buffer.from(r.data!))
    for (const p of ["/FileHeader", "/DocInfo"]) {
      const a = Buffer.from(CFB.find(c1, p).content)
      const b = Buffer.from(CFB.find(c2, p).content)
      assert.deepEqual(b, a, `${p} 스트림이 변경됨`)
    }
    const prv = Buffer.from(CFB.find(c2, "/PrvText").content).toString("utf16le")
    assert.match(prv, /바뀐 문단/)
    assert.doesNotMatch(prv, /수정될 문단|미리보기/)
    // 이물질 엔트리 미주입 — 원본에 없던 엔트리가 패치본에 생기면 안 됨
    // (합성 원본은 테스트 빌더의 CFB.write가 넣은 Sh33tJ5를 이미 포함 — 그 이상 금지)
    const names1 = new Set<string>(c1.FullPaths)
    for (const p of c2.FullPaths as string[]) {
      assert.ok(names1.has(p), `원본에 없던 엔트리 주입됨: ${JSON.stringify(p)}`)
    }
  })
})
