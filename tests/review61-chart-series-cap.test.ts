/**
 * 61차 리뷰: 차트(charts 옵션, shared/chart-xml.ts: HWPX·HWP5 OLE 차트·DOCX·PPTX·XLSX 공용)에 계열 수 상한이 없었다.
 * chartBlock 이 (항목 수 × 계열 수) 칸을 표 빌더의 열 상한(200) 전에 다 만들어, 빈 계열 "<c:ser/>" 3천 개 + 항목 1만 개 차트
 * (차트 XML 412KB, HWPX 53KB)가 RSS 2.5GB 를 넘었다(항목 2천 개에 계열 3천 개는 641MB).
 * 이제 계열을 표 열 상한 안(MAX_COLS − 항목 열 1)에서 자르고 TRUNCATED_TABLE 로 알린다.
 * 이 시험은 힙 256MB 자식 프로세스에서 항목 2천 × 계열 3천을 돌린다(고치기 전: 힙 초과로 abort).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { MAX_COLS } from "../src/table/builder.js"

const C = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`
const pts = (vals: string[]) => `<c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}`

async function chartDoc(chartXml: string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("MARKERTEXT"))
  let xml: string = await zip.file("Contents/section0.xml")!.async("string")
  xml = xml.replace("<hp:t>MARKERTEXT</hp:t>", () => `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart"><hp:chart id="1" chartIDRef="Chart/chart1.xml"><hp:sz width="30000" height="18000"/><hp:pos treatAsChar="1"/></hp:chart></hp:case></hp:switch>`)
  zip.file("Contents/section0.xml", xml)
  zip.file("Chart/chart1.xml", chartXml)
  const u: Uint8Array = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
}

/** 항목 cats 개 계열 하나 + 빈 계열 empties 개 */
const wideChart = (cats: number, empties: number) => {
  const names = Array.from({ length: cats }, (_, i) => String(i))
  return `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace ${C}><c:chart><c:plotArea><c:barChart><c:barDir val="col"/>`
    + `<c:ser><c:cat><c:strRef><c:strCache>${pts(names)}</c:strCache></c:strRef></c:cat></c:ser>` + "<c:ser/>".repeat(empties)
    + `</c:barChart></c:plotArea></c:chart></c:chartSpace>`
}

if (process.env.REVIEW61_CHART_CHILD) {
  void (async () => {
    const r = await parse(await chartDoc(wideChart(2000, 3000)), { charts: true })
    // 빈 계열 차트는 격자가 글 있는 칸의 64배를 넘어 문서 표 칸 예산이 표 대신 글 문단으로 낸다(review61-docx-ragged-grid)
    const names = r.blocks.flatMap(b => b.type === "table" ? b.table!.cells[0].map(c => c.text) : (b.text ?? "").split(/ (?=계열 \d)/))
    process.stdout.write(JSON.stringify({ ok: r.success, last: names.includes("계열 199"), over: names.includes("계열 200"), cut: r.warnings?.filter(w => w.code === "TRUNCATED_TABLE" && /차트 계열/.test(w.message)).length }) + "\n")
    process.exit(0)
  })()
} else {
  test("계열 3천 개 차트를 힙 256MB 안에서 읽고 계열을 표 열 상한 안으로 자른다", () => {
    const res = spawnSync(process.execPath, ["--max-old-space-size=256", "--import", "tsx", fileURLToPath(import.meta.url)], {
      env: { ...process.env, REVIEW61_CHART_CHILD: "1" }, encoding: "utf8", timeout: 120_000,
    })
    assert.equal(res.status, 0, `자식 종료 status=${res.status} signal=${res.signal} (힙 초과면 SIGABRT)`)
    const out = JSON.parse(res.stdout.trim().split("\n").pop()!) as { ok: boolean; last: boolean; over: boolean; cut: number }
    assert.equal(out.ok, true)
    assert.equal(out.last, true, `계열 ${MAX_COLS - 1}개까지 읽는다`)
    assert.equal(out.over, false, "그 뒤 계열은 읽지 않는다")
    assert.equal(out.cut, 1, "계열을 잘랐다고 알린다")
  })

  test("계열이 상한 안이면 그대로(경고 없음)", async () => {
    const r = await parse(await chartDoc(wideChart(3, 4)), { charts: true })
    const table = r.blocks.find(b => b.type === "table")?.table
    assert.equal(table?.cols, 6)
    assert.equal(r.warnings?.some(w => /차트 계열/.test(w.message)) ?? false, false)
  })
}
