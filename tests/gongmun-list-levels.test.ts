/**
 * 공문서 생성에서 마크다운 목록의 단계. 들여 쓰지 않은 원고에서는 부호가 단계를 나눈다: "1. 하나" 다음 줄 "- 둘" 은 그 번호에 딸린 항목이고
 * "ㅇ 둘" 다음 줄 "- 셋" 은 한 단계 아래다. 종전엔 들여쓰기만 봐서 "- 셋" 이 □ 로 올라가고, 기안문에서는 "- 둘" 이 "2. 둘" 이 되어
 * 원고의 "2." 가 "3." 으로 밀렸다. 업무보고·방침서는 "가. … / - … / 나. …" 의 "나." 가 "- …" 단계로 내려가 계단처럼 깊어졌다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { buildOutline } from "../src/hwpx/outline.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { assertGrowth, elapsed } from "./time-budget.js"

const REPORT = { gaejosik: true, consumeTitle: true, summaryFromQuote: false }
const OFFICIAL = { ...REPORT, gaejosik: false }
const MINISTRY = { ...REPORT, summaryFromQuote: true, quoteBox: true, headingFrames: true, keepMarkers: true }
const levels = (md: string, o: object) => buildOutline(parseMarkdownToBlocks(md), o as never).nodes.flatMap((n) => n.kind === "item" ? [n.depth] : []).join("")

async function lines(md: string, preset: string): Promise<string[]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: { preset: preset as never }, warnings: [] }))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  return sec.replace(/<hp:nbSpace\/>/g, " ").replace(/<hp:tab\b[^>]*\/>/g, " ").split("</hp:p>").map((p) => p.replace(/^[^<]+/, "").replace(/<[^>]+>/g, "")).filter((t) => t.trim())
}

/** 원고 → 보고서 단계, 기안문 단계, 업무보고 단계(적지 않으면 보고서와 같다) */
const TABLE = "\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n"
const SHAPES: Array<[name: string, md: string, report: string, official: string, ministry?: string]> = [
  ["번호에 딸린 글머리", "1. 하나\n- 둘\n- 셋\n2. 넷\n- 다섯", "01101", "01101"],
  ["ㅇ 에 딸린 글머리와 그 아래", "ㅇ 하나\n- 둘\n  - 셋\n- 넷\nㅇ 다섯", "12321", "12321"],
  ["글머리 아래 들여 쓴 번호", "ㅇ 하나\n- 둘\n  1. 셋\n  2. 넷\n- 다섯", "12332", "12332"],
  ["글머리 사이의 번호는 형제", "1. 하나\n- 둘\n  - 셋\n  1. 넷\n- 다섯", "01221", "01221"],
  ["갈래가 다른 번호", "1. 하나\n1) 둘\n- 셋\n2) 넷\n2. 다섯", "01210", "02320"],
  ["□·ㅇ 아래 번호 (기안문의 1. 은 첫 단계)", "□ 하나\n1. 둘\n2. 셋\n□ 넷\nㅇ 다섯\n1. 여섯", "011012", "000010"],
  ["서술 문단 뒤 글머리는 앞 글머리와 같은 단계", "1. 하나\n2. 둘\n- 셋\n\n설명\n\n- 넷\n3. 다섯\n\n설명\n\n- 여섯", "001101", "001101"],
  ["□ 와 서술 문단 뒤 글머리", "□ 하나\n\n설명\n\n- 둘\n- 셋\n\n□ 넷\n\n설명\n\n- 다섯", "01101", "01101"],
  ["끝난 번호 목록 뒤 글머리는 새 목록", "1. 하나\n2. 둘\n\n마무리\n\n- 셋\n- 넷", "0000", "0000"],
  ["서술 문단 뒤 번호는 새 묶음", "□ 하나\nㅇ 둘\n\n설명\n\n1. 셋\n2. 넷", "0100", "0100"],
  ["표는 목록을 끊지 않는다", `1. 하나${TABLE}- 둘\n- 셋\n2. 넷`, "0110", "0110"],
  ["그림과 설명 줄도 목록을 끊지 않는다", "□ 하나\n\n![그림](a.png)\n\n[그림 1] 설명\n\n1. 둘\n2. 셋", "011", "000"],
  ["바로 아래 □ 가 오는 번호는 묶음 제목", "ㅇ 목적\n1. 하나\n□ 둘\nㅇ 셋\n2. 넷\n- 다섯\nㅇ 여섯", "1001011", "1001011"],
  ["소제목 가. 나. 다. 는 같은 단계", "가. 하나\n- 둘\n\n나. 셋\n- 넷\n\n다. 다섯\n- 여섯", "010101", "121212"],
  ["굵은 문단 1. 다음의 2. 는 나. 에 딸리지 않는다", "**1. 시설기준**\n\n가. 둘\n\n나. 셋\n\n2. 넷", "000", "110"],
  ["나. 글 안에 쓴 1) 다음의 2)", "가. 관계법령: 생략\n\n나. 기타: 1) 신구조문대비표\n\n2) 입법예고\n3) 행정규제", "0011", "1122"],
  ["글자로 적은 - 와 목록 - 는 형제", "ㅇ 하나\n\n\\- 둘\n\n- 셋", "122", "122"],
  ["### 제목 아래 (업무보고의 제목은 서식 틀)", "### 하나\n- 둘\n\n설명\n\n- 셋\n\n### 넷\n- 다섯", "01101", "01101", "000"],
  ["장이 바뀌면 새로 센다", "## 장\n\n1. 하나\n- 둘\n2. 셋\n\n## 다음 장\n\n- 넷", "0100", "1211"],
  ["들여 쓴 원고는 들여쓰기 그대로", "- 하나\n  - 둘\n    - 셋\n  - 넷\n- 다섯", "01210", "01210"],
]

describe("공문서 목록 단계", () => {
  for (const [name, md, report, official, ministry = report] of SHAPES) it(name, () => {
    assert.deepEqual({ report: levels(md, REPORT), official: levels(md, OFFICIAL), ministry: levels(md, MINISTRY) }, { report, official, ministry })
  })

  it("기안문: 번호에 딸린 줄이 번호로 세어져 뒤 번호를 밀지 않는다", async () => {
    const t = await lines("# 제목\n\n1. 건명: 임금 지급\n2. 지급금액\n- 급여: 가나다\n- 원천징수: 라마바\n3. 예산과목\n\n아래와 같습니다.\n\n4. 지급방법\n", "official")
    assert.deepEqual(t.map((l) => l.trim()).filter((l) => /^(\d+|[가-하])\. /.test(l)),
      ["1. 건명: 임금 지급", "2. 지급금액", "가. 급여: 가나다", "나. 원천징수: 라마바", "3. 예산과목", "4. 지급방법"])
  })

  it("보도자료·개조식 경로도 아웃라인과 같은 단계다", async () => {
    for (const [name, md, report] of SHAPES) {
      if (/^(가\.|\*\*|#)/.test(md)) continue // "가." 는 이 경로에서 둘째 단계(ㅇ)다
      const marks = (await lines(`# 제목\n\n${md}\n`, "gaejosik")).flatMap((l) => /^\s*([□○ㅇ\-ㆍ·])\s/.exec(l)?.[1] ?? [])
      assert.equal(marks.map((m) => ({ "□": 0, "○": 1, "ㅇ": 1, "-": 2 })[m] ?? 3).join(""), report, name)
    }
  })
})

describe("빈 줄로 띄운 붙임 목록", () => {
  const md = "# 제목\n\n- 항목\n\n붙임 1. 계획서 1부.\n\n2. 예산서 1부.\n\n\n3. 명단 1부.  끝.\n\n1. 본문 첫째\n"
  it("둘째 줄부터도 붙임 줄이다: 첫 줄의 1. 을 지우지 않고 번호를 맞춘다", async () => {
    for (const preset of ["official", "report", "ministry"]) {
      const t = await lines(md, preset), at = t.findIndex((l) => l.startsWith("붙임"))
      assert.deepEqual(t.slice(at, at + 3), ["붙임  1. 계획서 1부.", "      2. 예산서 1부.", "      3. 명단 1부.  끝."], preset)
    }
  })
  it("다음 번호가 아니거나 끝. 으로 맺었으면 본문이다", async () => {
    const t = (await lines("# 제목\n\n1. 가\n\n붙임 1. 계획서 1부.  끝.\n\n2. 나\n", "official")).map((l) => l.trim())
    assert.ok(t.includes("붙임  계획서 1부.  끝.") && t.includes("2. 나"), t.join(" / "))
  })
  it("긴 빈칸이 든 붙임 줄도 길이에 비례하는 시간에 만든다", () => {
    const make = (n: number) => elapsed(() => lines(`# 제목\n\n붙임${" ".repeat(n)}가\n\n붙임 1. 가\n2. 나${" ".repeat(n)}다\n`, "report"))
    return assertGrowth(make(5000), make(40_000), a => Math.max(a, 20) * 10)
  })
})
