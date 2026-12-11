/**
 * 61차 리뷰: v5 기안문(법정 8단계) 항목부호 번호 매기기.
 *  가. 목록 뒤 서술 문단이 번호기를 통째로 지워(numberer.reset) 다음 장(h2 → 1. 항목)이 다시 "1." 이 되었다
 *      ("1. 개요 … 1. 성과 2. 향후 계획"). 서술 문단은 목록 번호만 재시작하고 장 번호는 잇는다(스펙 (i)).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

/** 최상위 문단마다 [부호, 내용]: 부호는 탭 앞 글(부호 run), 부호 없으면 "" */
async function items(md: string, gongmun: Record<string, unknown> = { preset: "official" }, warnings?: string[]): Promise<Array<[string, string]>> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: gongmun as never, ...(warnings ? { warnings } : {}) }))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  const out: Array<[string, string]> = []
  for (const m of sec.matchAll(/<hp:p\b[^>]*>((?:(?!<hp:p\b)[\s\S])*?)<\/hp:p>/g)) {
    const body = m[1].replace(/<hp:secPr[\s\S]*?<\/hp:secPr>/g, "").replace(/<hp:ctrl>[\s\S]*?<\/hp:ctrl>/g, "")
    const mk = body.match(/<hp:t>([^<]*)<hp:tab\b/)?.[1] ?? ""
    const text = body.replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<hp:nbSpace\/>/g, " ").replace(/<[^>]+>/g, "")
    out.push([mk, mk ? text.slice(text.indexOf("\t") + 1) : text])
  }
  return out
}
const markerOf = (list: Array<[string, string]>, needle: string) => list.find(([, t]) => t.includes(needle))?.[0]

test("가. 목록 뒤 서술 문단이 있어도 장 번호는 1. 2. 3.", async () => {
  const md = "# 기안 제목\n\n## 개요\n\n- 첫 항목\n- 둘째 항목\n\n위와 같이 보고합니다.\n\n## 성과\n\n- 성과 항목\n\n## 향후 계획\n\n- 계획 항목\n"
  const list = await items(md)
  assert.deepEqual([markerOf(list, "개요"), markerOf(list, "성과"), markerOf(list, "향후 계획")], ["1.", "2.", "3."])
})

test("가. 장이 없는 원고는 서술 문단 뒤 목록 번호를 다시 1. 부터(마크다운 의미 그대로)", async () => {
  const list = await items("# 제목\n\n1. 첫째\n2. 둘째\n\n서술 문단입니다.\n\n1. 새 첫째\n2. 새 둘째\n")
  assert.deepEqual(["첫째", "둘째", "새 첫째", "새 둘째"].map((n) => markerOf(list, n)), ["1.", "2.", "1.", "2."])
})

test("나. suppressSingle: 형제 둘은 부호, 하나뿐인 항목은 부호 없음(장 항목이 형제 집계를 밀지 않는다)", async () => {
  const md = "# 기안 제목\n\n## 개요\n\n- 하나뿐인 항목\n\n## 성과\n\n- 성과 하나\n- 성과 둘\n  - 세부 하나뿐\n"
  const list = await items(md, { preset: "official", suppressSingle: true })
  assert.deepEqual(
    ["개요", "하나뿐인 항목", "성과 하나", "성과 둘", "세부 하나뿐"].map((n) => markerOf(list, n)),
    ["1.", "", "가.", "나.", ""],
  )
})

test("나. suppressSingle: 장이 하나뿐이면 장 부호도 생략", async () => {
  const list = await items("# 제목\n\n## 유일한 장\n\n- 항목 하나\n- 항목 둘\n", { preset: "official", suppressSingle: true })
  assert.deepEqual(["유일한 장", "항목 하나", "항목 둘"].map((n) => markerOf(list, n)), ["", "가.", "나."])
})

test("다. 마크다운 번호 목록 꼴 1) 은 셋째 단계 부호(명시 부호가 단계를 정한다)", async () => {
  const flat = await items("# 제목\n\n1. 개요\n\n가. 목적\n\n1) 세부\n\n2. 둘째\n")
  assert.equal(markerOf(flat, "세부"), "1)", "문단으로 쓴 1) 세부")
  assert.equal(markerOf(flat, "둘째"), "2.", "1) 가 첫째 단계를 차지해 뒤 번호가 밀림")
  const nested = await items("# 제목\n\n1. 개요\n   가. 목적\n      1) 세부 하나\n      2) 세부 둘\n")
  assert.deepEqual([markerOf(nested, "세부 하나"), markerOf(nested, "세부 둘")], ["1)", "2)"])
})

test("다. 개조식(보고서) 원고의 1) 목록은 종전처럼 단계 부호(□ㅇ-)로", async () => {
  const list = await items("# 제목\n\n> 요약하고자 함\n\n## 장\n\n- 대항목\n  1) 첫째\n  2) 둘째\n", { preset: "report" })
  assert.deepEqual([markerOf(list, "첫째"), markerOf(list, "둘째")], ["ㅇ", "ㅇ"])
})

test("라. 기안문 h3 는 h2 장(1.) 아래 가. 단계, 그 아래 목록은 1)", async () => {
  const list = await items("# 제목\n\n## 장 제목\n\n### 절 제목\n\n- 항목\n\n### 둘째 절\n\n- 항목 둘\n\n## 둘째 장\n\n### 셋째 절\n")
  assert.deepEqual(["장 제목", "절 제목", "항목", "둘째 절", "항목 둘", "둘째 장", "셋째 절"].map((n) => markerOf(list, n)), ["1.", "가.", "1)", "나.", "1)", "2.", "가."])
})

test("라. h2 없는 기안문의 h3 는 종전처럼 1. 단계", async () => {
  const list = await items("# 제목\n\n### 첫 절\n\n- 항목\n\n### 둘째 절\n")
  assert.deepEqual(["첫 절", "항목", "둘째 절"].map((n) => markerOf(list, n)), ["1.", "가.", "2."])
})

/** 마. (의심 확인) 8단계(㉮)보다 깊은 항목은 ㉮ 로 맞추면서 경고가 없었다. 시행규칙 제2조의 항목은 8단계까지라 알린다 */
test("마. 8단계를 넘는 항목은 ㉮ 로 맞추고 경고", async () => {
  const deep = Array.from({ length: 10 }, (_, d) => `${"  ".repeat(d)}- 단계${d + 1}\n${"  ".repeat(d)}- 단계${d + 1}둘\n`).join("")
  const warnings: string[] = []
  const list = await items(`# 제목\n\n${deep}`, { preset: "official" }, warnings)
  // 9·10단계는 8단계 형제로 이어 매긴다(㉮ ㉯ | ㉰ ㉱ | ㉲ ㉳)
  assert.deepEqual(["단계8", "단계9", "단계10"].map((n) => markerOf(list, n)), ["㉮", "㉰", "㉲"])
  assert.ok(warnings.some((w) => /8단계/.test(w)), warnings.join(" / "))
  const ok: string[] = []
  await items("# 제목\n\n- 하나\n  - 둘\n", { preset: "official" }, ok)
  assert.ok(!ok.some((w) => /8단계/.test(w)))
})

/**
 * 바. (의심 확인) 개조식 문서 안 법정 부호 소제목의 들여쓰기 단계를 gen-gongmun 의 따로 둔 함수(legalDepthOf)로 셌는데 ㉮ 를 ① 과 같은
 *     일곱째(6)로 보아 여덟째 ㉮ 소제목이 ① 과 같은 12타에 섰다. 아웃라인의 legalMarkerDepth(㉮ = 7) 하나로 센다
 */
test("바. 개조식 문서의 ㉮ 소제목은 ① 보다 2타 깊다", async () => {
  const zip = await JSZip.loadAsync(await markdownToHwpx("# 보고\n\n> 보고하고자 함\n\n## 장\n\n- 대항목\n\n① 원숫자 소제목\n\n㉮ 원한글 소제목\n", { gongmun: { preset: "report" } }))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  const head = await zip.file("Contents/header.xml")!.async("string")
  const leftOf = (needle: string) => {
    const at = sec.indexOf(needle)
    const pid = sec.slice(sec.lastIndexOf("<hp:p ", at)).match(/paraPrIDRef="(\d+)"/)![1]
    return Number(head.match(new RegExp(`<hh:paraPr id="${pid}"[\\s\\S]*?<hc:left value="(-?\\d+)"`))![1])
  }
  const a = leftOf("원숫자 소제목"), b = leftOf("원한글 소제목")
  assert.ok(a > 0 && b > a, `① ${a} · ㉮ ${b}`)
})

test("가. 장 안 목록 뒤 서술 문단 다음 목록은 가. 부터, 장 번호는 이어짐", async () => {
  const list = await items("# 제목\n\n## 개요\n\n- 하나\n- 둘\n\n설명 문단.\n\n- 셋\n- 넷\n\n## 성과\n\n- 다섯\n- 여섯\n")
  assert.deepEqual(["개요", "하나", "둘", "셋", "넷", "성과", "다섯"].map((n) => markerOf(list, n)), ["1.", "가.", "나.", "가.", "나.", "2.", "가."])
})
