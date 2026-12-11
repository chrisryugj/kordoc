/**
 * 61차 리뷰: 통지(notice) 공고 두문·결문(noticeHead)이 v5 엔진에서 깨졌다.
 *  가. 날짜·발신명의 문단이 구 생성기 정적 paraPr 번호(GONGMUN_RIGHT=17)를 썼다. v5 는 레지스트리가 paraPr 8번부터 발급해
 *      17 은 없는 번호(작은 문서)이거나 다른 문단 서식(큰 문서)이었다. 스펙 (h): 날짜 RIGHT → 발신명의 bold RIGHT, 공고번호 본문 크기 bold.
 *  나. endMark 를 켜면 "끝." 이 발신명의(결문) 뒤에 붙었다. 끝 표시는 본문 마지막 단락 뒤(스펙 (d)).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

async function gen(md: string, gongmun: Record<string, unknown>): Promise<{ sec: string; head: string }> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: gongmun as never }))
  return { sec: await zip.file("Contents/section0.xml")!.async("string"), head: await zip.file("Contents/header.xml")!.async("string") }
}

/** 글 needle 이 든 최상위 문단의 paraPrIDRef·마지막 run 의 charPrIDRef */
function idsOf(sec: string, needle: string): { para: string; char: string } | null {
  for (const m of sec.matchAll(/<hp:p\b([^>]*)>((?:(?!<hp:p\b)[\s\S])*?)<\/hp:p>/g)) {
    if (!m[2].includes(needle)) continue
    const runs = [...m[2].matchAll(/<hp:run charPrIDRef="(\d+)"/g)]
    return { para: m[1].match(/paraPrIDRef="(\d+)"/)![1], char: runs[runs.length - 1][1] }
  }
  return null
}
const alignOf = (head: string, id: string) => head.match(new RegExp(`<hh:paraPr id="${id}"[\\s\\S]*?</hh:paraPr>`))?.[0].match(/horizontal="(\w+)"/)?.[1] ?? null
const charOf = (head: string, id: string) => head.match(new RegExp(`<hh:charPr id="${id}"[\\s\\S]*?</hh:charPr>`))?.[0] ?? ""

const NOTICE = { no: "공고 제2026-1호", date: "2026. 12. 11.", sender: "광진구청장" }

test("가. 작은 통지: 발신명의 문단 paraPr 가 header 에 있고 오른쪽 정렬", async () => {
  const { sec, head } = await gen("# 공고 제목\n\n1. 사업 개요\n2. 신청 방법\n", { preset: "notice", noticeHead: NOTICE })
  const ids = idsOf(sec, "광진구청장")
  assert.ok(ids, "발신명의 문단 없음")
  assert.equal(alignOf(head, ids!.para), "RIGHT", `발신명의 paraPrIDRef=${ids!.para} 가 header 에 없거나 RIGHT 가 아님`)
})

test("가. 큰 통지: 날짜 문단이 다른 문단 서식(번호 충돌)을 빌리지 않고 오른쪽 정렬", async () => {
  const body = Array.from({ length: 6 }, (_, i) => `## 장 ${i + 1}\n\n- 항목 ${i}\n  - 세부 ${i}\n    - 더 세부 ${i}\n\n※ 참고 ${i}\n`).join("\n")
  const { sec, head } = await gen(`# 공고 제목\n\n${body}\n붙임  신청서 1부.\n`, { preset: "notice", noticeHead: NOTICE })
  const ids = idsOf(sec, "2026.")
  assert.ok(ids)
  assert.equal(alignOf(head, ids!.para), "RIGHT", `날짜 paraPrIDRef=${ids!.para} 정렬`)
})

test("가. 공고번호·날짜·발신명의는 본문 글꼴·크기(번호·발신명의 굵게)", async () => {
  const { sec, head } = await gen("# 공고 제목\n\n1. 사업 개요\n2. 신청 방법\n", { preset: "notice", noticeHead: NOTICE })
  const body = charOf(head, idsOf(sec, "사업 개요")!.char)
  const h = body.match(/height="(\d+)"/)![1]
  const face = body.match(/<hh:fontRef hangul="(\d+)"/)![1]
  for (const [needle, bold] of [["공고 제2026-1호", true], ["2026. 12. 11.", false], ["광진구청장", true]] as const) {
    const c = charOf(head, idsOf(sec, needle)!.char)
    assert.equal(c.match(/height="(\d+)"/)![1], h, `${needle} 크기`)
    assert.equal(c.match(/<hh:fontRef hangul="(\d+)"/)![1], face, `${needle} 글꼴`)
    assert.equal(/<hh:bold\/>/.test(c), bold, `${needle} 굵기`)
  }
})

/**
 * 다. (의심 확인) 스펙 (e) 는 통지 끝 표시 자동(✅)인데 코드는 기안문만 켰다. 통지 꼴 실결재(알림·안내·통지 시행문 21건)는 20건이
 *     본문 끝에 "끝." 을 쓴다(19건이 2타). 공고문 꼴(noticeHead, 코퍼스 공고·공모안내 2건)은 쓰지 않는다 → 통지는 공고 두문이 없으면 기본 켬.
 */
test("다. 통지는 끝 표시 기본 켬(공고 두문이 있으면 끔), 명시 옵션이 이긴다", async () => {
  const md = "# 알림 제목\n\n1. 관련: 행정업무규정\n2. 아래와 같이 알려 드립니다.\n"
  const count = (sec: string) => (sec.match(/끝\./g) ?? []).length
  assert.equal(count((await gen(md, { preset: "notice" })).sec), 1, "통지 기본")
  assert.equal(count((await gen(md, { preset: "notice", noticeHead: NOTICE })).sec), 0, "공고문 꼴")
  assert.equal(count((await gen(md, { preset: "notice", endMark: false })).sec), 0, "명시 끔")
  assert.equal(count((await gen(md, { preset: "minutes" })).sec), 0, "회의록은 그대로 끔")
})

/**
 * 라. (의심 확인) 스펙 (d)·(e): 날짜 정규화는 결문·두문 같은 구조 자리에 자동. 공고 날짜·시행·접수·표지 날짜·결재일자에 "2026-12-11" 을
 *     주면 그대로 찍혔다. 편람 표기 "2026. 12. 11." 로 맞춘다(본문 글은 그대로).
 */
test("라. 구조 자리 날짜 2026-12-11·2026.12.11·2026/12/11 은 2026. 12. 11.", async () => {
  const text = (sec: string) => sec.replace(/<hp:nbSpace\/>/g, " ").replace(/<[^>]+>/g, "")
  const n = text((await gen("# 공고\n\n1. 개요\n2. 방법\n", { preset: "notice", noticeHead: { ...NOTICE, date: "2026-12-11" } })).sec)
  assert.ok(n.includes("2026. 12. 11."), "공고 날짜")
  const o = text((await gen("# 기안\n\n- 본문 2026-01-05 그대로\n", { preset: "official", docHead: { org: "광진구", to: "내부결재", title: "기안" }, docFoot: { sender: "광진구청장", docNum: "스마트도시과-1(2026.12.11.)", receive: "(2026/1/5)" } })).sec)
  assert.ok(o.includes("스마트도시과-1(2026. 12. 11.)") && o.includes("(2026. 1. 5.)"), "시행·접수")
  assert.ok(o.includes("본문 2026-01-05 그대로"), "본문 날짜는 그대로")
  const r = text((await gen("# 보고\n\n> 보고하고자 함\n\n- 항목\n", { preset: "report", cover: { date: "2026-12-11", org: "광진구" }, docInfo: { date: "2026-12-11" } })).sec)
  assert.equal((r.match(/2026\. 12\. 11\./g) ?? []).length, 2, "표지 날짜·결재일자")
  assert.ok(!r.includes("2026-12-11"))
})

test("나. 통지 + endMark: 끝. 은 발신명의(결문)보다 앞", async () => {
  const { sec } = await gen("# 공고 제목\n\n1. 사업 개요\n2. 신청 방법\n", { preset: "notice", endMark: true, noticeHead: NOTICE })
  const end = sec.indexOf("  끝.")
  const date = sec.indexOf("2026.")
  const sender = sec.indexOf("광진구청장")
  assert.ok(end >= 0 && sender >= 0 && date >= 0)
  assert.ok(end < date && end < sender, "끝. 이 날짜·발신명의 뒤에 있다")
})
