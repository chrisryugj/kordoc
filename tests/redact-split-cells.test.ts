/**
 * 표 칸에 나눠 적은 번호 가림 — 관공서 양식은 주민등록번호 앞·뒤, 전화번호 국번·번호를 칸을 나눠 받는다
 * ("| 주민등록번호 | 900101 | - | 1234567 |"). 칸마다 따로 보면 번호 모양이 아니라 본문·표 파일과 마크다운에 그대로 남았다.
 * 표 한 행의 칸을 이어 찾고, 칸 경계를 넘는 번호는 그 행에 번호 종류 라벨이 있을 때만 각 칸 자리로 되돌려 가린다.
 */
import { describe, it, before } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, hwpxToHwp, parse } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"
import { hwp5Leaks } from "./fixtures/redact-fixtures.js"
import { crossCellPii } from "../src/redact-scrub.js"

const MD = [
  "| 항목 | 앞 | 가운데 | 뒤 |",
  "| --- | --- | --- | --- |",
  "| 주민등록번호 | 900101 | - | 1234567 |",
  "| 외국인등록번호 | 850505 | - | 5234567 |",
  "| 휴대전화 | 010 | 8765 | 5678 |",
  "| 집 전화 | 02 | 555 | 1212 |",
  "| 접수 번호 | 770303 | - | 2345678 |",
].join("\n")

const rows = (md: string): string[] => md.split("\n").filter((l) => l.startsWith("|")).map((l) => l.replace(/\s+/g, " "))

async function check(r: Awaited<ReturnType<typeof redactDocument>>, data: Uint8Array): Promise<void> {
  assert.deepEqual(r.residual, [])
  const re = await parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
  assert.ok(re.success)
  for (const md of [re.markdown, r.markdown]) {
    const got = rows(md)
    assert.ok(got.includes("| 주민등록번호 | 900101 | - | ●●●●●●● |"), got.join("\n"))
    assert.ok(got.includes("| 외국인등록번호 | 850505 | - | ●●●●●●● |"), got.join("\n"))
    assert.ok(got.includes("| 휴대전화 | 010 | ●●●● | 5678 |"), got.join("\n"))
    assert.ok(got.includes("| 집 전화 | 02 | ●●● | 1212 |"), got.join("\n"))
    // 번호 종류 라벨이 없는 행은 숫자 칸이 이어져도 그대로 (통계표 오탐 방지)
    assert.ok(got.includes("| 접수 번호 | 770303 | - | 2345678 |"), got.join("\n"))
  }
}

describe("redact: 표 칸에 나눠 적은 번호", () => {
  let hwpx: Uint8Array
  before(async () => { hwpx = new Uint8Array(await markdownToHwpx(MD)) })

  it("HWPX: 칸을 넘는 주민·외국인등록번호·전화번호를 칸마다 가린다", async () => {
    const r = await redactDocument(hwpx)
    assert.ok(r.data)
    const xml = await (await JSZip.loadAsync(r.data)).file("Contents/section0.xml")!.async("string")
    for (const v of ["1234567", "5234567", "8765"]) assert.ok(!xml.includes(`>${v}<`), `section0.xml 에 ${v}`)
    assert.ok(r.fileHits.some((h) => h.part === "Contents/section0.xml" && h.where === "table" && h.rule === "rrn"))
    await check(r, r.data)
  })

  it("HWP 5.x: 같은 표를 레코드 칸 주소로 맞춰 가린다", async () => {
    const hwp = new Uint8Array(await hwpxToHwp(hwpx.buffer as ArrayBuffer))
    const r = await redactDocument(hwp)
    assert.ok(r.data)
    assert.deepEqual(hwp5Leaks(r.data, { rrn: "1234567", frn: "5234567", phone: "8765" }), [])
    await check(r, r.data)
  })
})

describe("crossCellPii: 라벨 칸 조건", () => {
  const ctx = { rules: ["rrn", "phone", "account"] as const, maskChar: "●", literals: [] }
  it("품목 이름 안 낱말(휴대용무전기)은 라벨이 아니다: 예산서 숫자 칸은 그대로", () => {
    assert.deepEqual(crossCellPii(["○ 휴대용무전기", "1,600,000원", "1600", "1600", "640"], ctx), [])
  })
  it("번호 첫 칸 앞 글의 라벨도 받는다", () => {
    assert.equal(crossCellPii(["휴대전화 010", "8765", "5678"], ctx)[0]?.masked, "010 ●●●● 5678")
  })
})
