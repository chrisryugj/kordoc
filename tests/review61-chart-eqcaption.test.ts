/**
 * 61차 리뷰: 차트 글과 수식 캡션.
 * - 차트 글(항목·계열 이름·제목)에 리터럴 $ 표지를 걸지 않아 "$10 ~ $20" 항목이 마크다운 수식이 됐다(본문·XLSX 칸·PPTX 글은 \$)
 * - 차트 제목 문단(a:p) 여럿을 빈칸 없이 붙였다: "2026년" + "예산 현황" → "2026년예산 현황"
 * - 수식 캡션: HWPX hp:equation 은 script 만 읽고 hp:caption 을 버렸다(HWP5 수식 컨트롤도 캡션 문단을 버렸다). 차트·OLE 캡션은 나온다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { parseSection } from "../src/hwp5/body.js"
import { TAG_CTRL_HEADER, TAG_EQEDIT, TAG_LIST_HEADER, TAG_PARA_HEADER, TAG_PARA_TEXT, type HwpRecord } from "../src/hwp5/record.js"
import { blocksToMarkdown } from "../src/table/builder.js"

const C = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`
const pts = (vals: string[]) => `<c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}`
const barChart = (title: string, sers: string) => `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace ${C}><c:chart>${title}<c:plotArea><c:barChart><c:barDir val="col"/>${sers}</c:barChart></c:plotArea></c:chart></c:chartSpace>`
const ser = (name: string, cats: string[], vals: string[]) => `<c:ser><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache>${pts([name])}</c:strCache></c:strRef></c:tx>` +
  `<c:cat><c:strRef><c:f>x</c:f><c:strCache>${pts(cats)}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>y</c:f><c:numCache>${pts(vals)}</c:numCache></c:numRef></c:val></c:ser>`

async function hwpx(runInner: string, extra?: Record<string, string>): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("MARKERTEXT"))
  const xml = (await zip.file("Contents/section0.xml")!.async("string")).replace("<hp:t>MARKERTEXT</hp:t>", () => runInner)
  zip.file("Contents/section0.xml", xml)
  for (const [k, v] of Object.entries(extra ?? {})) zip.file(k, v)
  return zip.generateAsync({ type: "arraybuffer" })
}
const chartRun = `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart"><hp:chart id="1" chartIDRef="Chart/chart1.xml"><hp:sz width="30000" height="18000"/><hp:pos treatAsChar="1"/></hp:chart></hp:case></hp:switch>`

test("차트 글의 리터럴 $ 는 수식이 되지 않는다", async () => {
  const r = await parse(await hwpx(chartRun, { "Chart/chart1.xml": barChart("", ser("금액 $", ["$10 ~ $20", "$30 이상"], ["1", "2"])) }), { charts: true })
  assert.ok(r.success)
  assert.match(r.markdown, /\\\$10 \\?~ \\\$20/, r.markdown)
  assert.doesNotMatch(r.markdown, /(?<!\\)\$/, r.markdown)
  assert.match(r.markdown, /금액 \\\$/, r.markdown)
})

test("차트 제목 여러 문단은 빈칸으로 나뉜다", async () => {
  const title = `<c:title><c:tx><c:rich><a:p><a:r><a:t>2026년</a:t></a:r></a:p><a:p><a:r><a:t>예산 </a:t></a:r><a:r><a:t>현황</a:t></a:r></a:p></c:rich></c:tx></c:title>`
  const r = await parse(await hwpx(chartRun, { "Chart/chart1.xml": barChart(title, ser("계열", ["가"], ["1"])) }), { charts: true })
  assert.ok(r.success)
  assert.match(r.markdown, /차트: 2026년 예산 현황/, r.markdown)
})

const cap = (side: string, s: string) => `<hp:caption side="${side}" fullSz="0" width="8504" gap="850" lastWidth="8504"><hp:subList><hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${s}</hp:t></hp:run></hp:p></hp:subList></hp:caption>`

test("HWPX 수식 캡션 글이 나온다 (아래 캡션은 수식 뒤, 위 캡션은 앞)", async () => {
  const eq = (c: string) => `<hp:equation id="1"><hp:sz width="1000" height="1000"/><hp:pos treatAsChar="0"/>${c}<hp:script>F = ma</hp:script></hp:equation>`
  const below = await parse(await hwpx(eq(cap("BOTTOM", "식 (1) 운동 방정식"))))
  assert.match(below.markdown, /\$F = ma\$ 식 \(1\) 운동 방정식/, below.markdown)
  const above = await parse(await hwpx(eq(cap("TOP", "식 (2)"))))
  assert.match(above.markdown, /식 \(2\) \$F = ma\$/, above.markdown)
})

test("HWP 수식 캡션 글이 나온다", () => {
  const rec = (tagId: number, level: number, data: Buffer): HwpRecord => ({ tagId, level, size: data.length, data })
  const script = "F = ma"
  const eqedit = Buffer.alloc(6 + script.length * 2)
  eqedit.writeUInt16LE(script.length, 4)
  eqedit.write(script, 6, "utf16le")
  // 문단 글: 확장 컨트롤 자리 0x0B(8 WCHAR) + 문단 끝
  const ctrlChar = Buffer.alloc(16)
  ctrlChar.writeUInt16LE(0x0b, 0); ctrlChar.write("deqe", 2, "latin1"); ctrlChar.writeUInt16LE(0x0b, 14)
  const capHeader = Buffer.alloc(12)
  capHeader.writeUInt16LE(1, 0); capHeader.writeUInt32LE(3, 8) // 문단 1개, 아래 캡션
  const records = [
    rec(TAG_PARA_HEADER, 0, Buffer.alloc(12)), rec(TAG_PARA_TEXT, 1, Buffer.concat([ctrlChar, Buffer.from("\r", "utf16le")])),
    rec(TAG_CTRL_HEADER, 1, Buffer.concat([Buffer.from("deqe", "latin1"), Buffer.alloc(40)])),
    rec(TAG_LIST_HEADER, 2, capHeader), rec(TAG_PARA_HEADER, 2, Buffer.alloc(12)), rec(TAG_PARA_TEXT, 3, Buffer.from("식 (1) 운동 방정식\r", "utf16le")),
    rec(TAG_EQEDIT, 2, eqedit),
  ]
  const md = blocksToMarkdown(parseSection(records, null, [], 1))
  assert.match(md, /F = ma/, "전제: 수식은 나온다")
  assert.match(md, /운동 방정식/, JSON.stringify(md))
})
