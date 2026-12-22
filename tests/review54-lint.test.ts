/**
 * 54차 리뷰 재현: 공문서 점검(lint)의 오탐·놓침과, 제곱 시간을 고치며 바꾼 정규식·훑기가 같은 것을 잡는지.
 * 큰 입력의 시간·메모리는 review54-lint-perf.test.ts(자식 프로세스)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { lintGongmunText } from "../src/hwpx/gongmun-lint.js"
import { lintBudgetText } from "../src/hwpx/budget-lint.js"
import { lintSlopText } from "../src/hwpx/slop-lint.js"
import { lintMuncheText } from "../src/hwpx/munche-lint.js"
import { runLintSuite } from "../src/hwpx/lint-suite.js"
import { lintBlocks, blocksToLines } from "../src/hwpx/lint-blocks.js"
import { checkTableNumbers } from "../src/hwpx/number-lint.js"
import { plainLine, isScheduleItem, endingKind } from "../src/hwpx/writing-profile.js"
import { markdownToHwpx, parse } from "../src/index.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const rules = (t: string, opts: Parameters<typeof lintGongmunText>[1] = { document: true }) => lintGongmunText(t, opts).map((f) => f.rule)

/** 시드 고정 난수 글. 고친 훑기가 예전 정규식과 같은 결과인지 많이 견준다 */
function randomTexts(alphabet: string[], count: number, maxLen: number): string[] {
  let seed = 54
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 2147483648
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(rnd() * maxLen) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join(""))
}

describe("54차 lint 오탐: 표기법", () => {
  it("TIME_24H: '24시간'(기간)은 시각이 아니다. '24시'·'24 시'는 그대로 잡는다", () => {
    assert.ok(!rules("민원 상담실은 24시간 운영합니다.").includes("TIME_24H"))
    assert.ok(!rules("확진 시 24시간 이내 신고").includes("TIME_24H"))
    assert.ok(!rules("정신건강 위기상담(24시간)").includes("TIME_24H"))
    assert.ok(rules("접수는 24시까지").includes("TIME_24H"))
    assert.ok(rules("마감 24 시").includes("TIME_24H"))
  })

  it("DUEUM_ERROR: '몇 년간'·'수 년간'·'50여 년간'·'십여 년간'·'n년도'의 '년'은 어두가 아니다. 어두의 '년도'·'년말'은 그대로", () => {
    for (const t of ["최근 몇 년간 민원이 늘었다", "지난 수 년간 이어 온 사업", "50여 년간 노사분규 없이", "십여 년간 운영", "공통 관심사 발굴(n-1년도) → 발표(n년도)"]) {
      assert.ok(!rules(t).includes("DUEUM_ERROR"), t)
    }
    // 명사 "수"(학생 수) 뒤 어두 '년'은 그대로 잡는다. 기간 꼴 "수 년간·년차·년내" 만 뺀다
    for (const t of ["년도별 실적", "사업 년말 정산", "올해 년간 계획", "학생 수 년도별 추이", "참여자 수 년말 집계"]) assert.ok(rules(t).includes("DUEUM_ERROR"), t)
    assert.ok(!rules("수 년차 직원").includes("DUEUM_ERROR"))
  })
})

describe("54차 lint 놓침: 파싱한 글의 마크다운 이스케이프", () => {
  it("HWPX 로 읽은 '2026. 6. 1.(월) \\~ 6. 5.(목)' 도 기간 끝 요일 불일치를 잡고, 위치·지적 글은 파싱 마크다운 그대로", async () => {
    const raw = "기간: 2026. 6. 1.(월) ~ 6. 5.(목)" // 2026. 6. 5. 은 금요일
    assert.ok(rules(raw).includes("WEEKDAY_MISMATCH"), "원고에서는 잡힘(대조군)")
    const p = await parse(await markdownToHwpx(raw))
    assert.ok(p.success)
    assert.match(p.markdown, /\\~/)
    const f = runLintSuite(p.markdown, { parsed: true }).findings.find((x) => x.rule === "WEEKDAY_MISMATCH")
    assert.ok(f, "파싱 글에서 놓침")
    const line = p.markdown.split("\n")[f.line - 1]
    assert.equal(line.slice(f.column! - 1, f.column! - 1 + f.match.length), f.match)
    assert.equal(f.match, "2026. 6. 1.(월) \\~ 6. 5.(목)")
    assert.match(f.suggest ?? "", /6\. 5\.\(금\)/)
  })

  it("물결표 앞만 띄운 '2026. 5. 1. \\~5. 31.' 도 TILDE_SPACE, 앞뒤 띄운 것은 예전처럼 한 건", () => {
    const one = lintGongmunText("나. 기 간: 2026. 5. 1. \\~5. 31.", { parsed: true }).filter((f) => f.rule === "TILDE_SPACE")
    assert.equal(one.length, 1)
    assert.equal(one[0].match, "~")
    assert.equal(one[0].column, "나. 기 간: 2026. 5. 1. \\~".length)
    const both = lintGongmunText("가. 기 간: 2026. 5. 28.(목) \\~ 6. 3.(수)", { parsed: true }).filter((f) => f.rule === "TILDE_SPACE")
    assert.deepEqual(both.map((f) => [f.match, f.column]), [["~", "가. 기 간: 2026. 5. 28.(목) \\~".length]])
  })

  it("원고 글(parsed 아님)의 역슬래시는 그대로 글자로 본다", () => {
    assert.ok(!rules("2026. 6. 1.(월) \\~ 6. 5.(목)").includes("WEEKDAY_MISMATCH"))
  })

  it("글자 '\\|' 로 시작하는 문단은 표 줄로 보지 않는다(표 칸 예외 없이 쉬운 말 지적)", () => {
    assert.ok(rules("\\| 금번 회의 결과", { document: true, parsed: true }).includes("PLAIN_LANGUAGE"))
  })

  it("강조 문법 글자(\\* \\_)는 풀지 않는다: 가림 글자 '연장기한:\\*\\*\\*' 의 쌍점 띄어쓰기는 예전처럼 잡는다", () => {
    const f = lintGongmunText("마. 연장기한:\\*\\*\\*\\*", { parsed: true }).filter((x) => x.rule === "COLON_SPACE")
    assert.deepEqual(f.map((x) => [x.match, x.column]), [["한:\\", 7]])
  })

  it("목록 머리로 이스케이프된 날짜 '2026\\. 6. 1.(목)' 도 요일을 대조하고 위치는 원래 줄", () => {
    const f = lintGongmunText("- 2026\\. 6. 1.(목) 회의", { parsed: true }).find((x) => x.rule === "WEEKDAY_MISMATCH")
    assert.deepEqual([f?.match, f?.column], ["2026\\. 6. 1.(목)", 3])
  })
})

describe("54차 lint 오탐: 예산 합계", () => {
  it("합계 행과 비율 행뿐인 표는 더할 행이 없어 합계를 대조하지 않는다", () => {
    const md = "| 구 분 | 계 | 중국 | 베트남 |\n| --- | --- | --- | --- |\n| 합 계 | 190,559 | 60,341 | 44,215 |\n| 비 율 | 100 | 31.7 | 23.2 |\n"
    assert.deepEqual(lintBudgetText(md).filter((f) => f.rule === "BUDGET_TOTAL_MISMATCH"), [])
  })
  it("더할 행이 있으면 틀린 합계는 그대로 error", () => {
    const md = "| 구 분 | 계 |\n| --- | --- |\n| 합 계 | 300 |\n| 가 | 100 |\n| 나 | 100 |\n| 비 율 | 100 |\n"
    const f = lintBudgetText(md).filter((x) => x.rule === "BUDGET_TOTAL_MISMATCH")
    assert.deepEqual(f.map((x) => x.suggest), ["300 → 200"])
  })
})

describe("54차 lint: 윤문 연도 약칭 따옴표 섞임의 지적 글", () => {
  it("지적 글은 원문에 있는 실제 글(덜 쓴 따옴표가 처음 걸린 것), 블록 검수가 그 블록·위치를 찾는다", () => {
    const text = "- 설립('74. 11.)\n- 계획(’25. 1.)\n- 시행(’25. 3.)\n- 점검(’25. 6.)"
    const f = lintSlopText(text).find((x) => x.rule === "SLOP_YEAR_QUOTE_MIX")
    assert.ok(f)
    assert.deepEqual([f.line, f.match, f.suggest], [1, "'74", "한 가지로: ’74"])
    assert.ok(text.split("\n")[f.line - 1].includes(f.match))
    const blocks = text.split("\n").map((t, i) => ({ id: `p${i}`, text: t }))
    const b = lintBlocks(blocks, { slop: true }).findings.find((x) => x.rule === "SLOP_YEAR_QUOTE_MIX")
    assert.deepEqual([b?.block, b?.offset, b?.length], ["p0", 5, 3])
  })
})

describe("54차 lint: 블록 검수 큰 표", () => {
  it("펼칠 칸이 상한을 넘는 띄엄띄엄 표(대각선 400칸)는 칸마다 본문 줄로 검수하고 지적은 그 칸으로", () => {
    const blocks = Array.from({ length: 400 }, (_, i) => ({ id: `c${i}`, text: "금번 회의", table: { id: "t", row: i, col: i } }))
    const lines = blocksToLines(blocks)
    assert.equal(lines.length, 400)
    assert.ok(lines.every((l) => l.text === "금번 회의"))
    const f = lintBlocks(blocks).findings.filter((x) => x.rule === "PLAIN_LANGUAGE")
    assert.deepEqual(f.map((x) => [x.block, x.offset]), blocks.map((b) => [b.id, 0]))
  })
  it("상한 안 띄엄띄엄 표(행·열 두 개)는 종전처럼 표로", () => {
    const lines = blocksToLines([
      { id: "a", text: "구분", table: { id: "t", row: 0, col: 0 } },
      { id: "b", text: "값", table: { id: "t", row: 10_000, col: 1_000 } },
    ])
    assert.deepEqual(lines.map((l) => l.text), ["", "| 구분 |  |", "| --- | --- |", "|  | 값 |", ""])
  })
  it("넓은 행에서도 칸 글 지적은 칸 id·칸 안 위치로", () => {
    const blocks = Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, text: i % 7 ? "값" : "기존 컨텐츠", table: { id: "t", row: 1, col: i } }))
    const f = lintBlocks([{ id: "h", text: "구분", table: { id: "t", row: 0, col: 0 } }, ...blocks]).findings.filter((x) => x.rule === "LOANWORD_ERROR")
    assert.deepEqual(f.map((x) => [x.block, x.offset, x.length]), blocks.filter((_, i) => i % 7 === 0).map((b) => [b.id, 3, 3]))
  })
})

describe("54차 lint: 수치 대조", () => {
  it("단위 표기 칸이 있는 표의 수는 그 단위로 찾고, 문맥은 문단 앞 80자(공백 접음)", () => {
    const table = { type: "table" as const, rows: [["구분", "예산(억원)"], ["가", "218"], ["나", "240"], ["다", "300"], ["라", "410"], ["마", "520"]] }
    const para = "예산은   218억원에서 250억원으로, " + "늘었다 ".repeat(30)
    const r = checkTableNumbers([table, { type: "text", text: para }])
    assert.equal(r.checked, 2)
    assert.deepEqual(r.review, [{ match: "250억원", context: para.replace(/\s+/g, " ").trim().slice(0, 80) }])
  })
})

describe("54차 lint: 제곱을 고친 정규식·훑기는 예전과 같은 것을 잡는다", () => {
  it("금액 한글 대조: '원' 앞뒤 공백·괄호 꼴", () => {
    const hit = (t: string) => lintGongmunText(t).some((f) => f.rule === "MONEY_HANGUL_MISMATCH")
    assert.ok(hit("금113,560원(금일십일만삼천오백원)"))
    assert.ok(hit("금113,560원(금일십일만삼천오백 원 )"))
    assert.ok(hit("금113,560원( 일십일만삼천오백 원）"))
    assert.ok(!hit("금113,560원(금일십일만삼천오백육십 원)"))
    assert.ok(!hit("금113,560원(금일십일만삼천오백육십원"))
  })

  it("문체 링크 껍데기 걷기: 예전 정규식 /!?\\[([^\\]]*)\\]\\([^)]*\\)/g 와 같은 알맹이(난수 글 3천 개)", () => {
    const old = (s: string) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|~~|`)/g, "").trim()
    for (const body of randomTexts(["[", "]", "(", ")", "!", "가", " ", "](", "[a](b)"], 3000, 24)) {
      const line = `○ 가${body}했다`
      const f = lintMuncheText(line).find((x) => x.rule === "DA_ENDING")
      assert.ok(f, line)
      assert.equal(f.match, old(`가${body}했다`).slice(0, 60), line)
    }
  })

  it("문체 NOT_A_BUT: 쉼표·공백 꼴마다 예전과 같은 지적 글", () => {
    const got = (t: string) => lintMuncheText(`○ ${t} 마련`).filter((f) => f.rule === "CONTRAST_CHECK" || f.rule === "RHETORIC_CONTRAST").map((f) => [f.rule, f.match])
    assert.deepEqual(got("규제가 아니라 지원"), [["CONTRAST_CHECK", "아니라 지원"]])
    assert.deepEqual(got("규제가 아니라, 문화"), [["RHETORIC_CONTRAST", "아니라, 문화"]])
    assert.deepEqual(got("규제가 아니라 ,  제도"), [["CONTRAST_CHECK", "아니라 ,  제도"]])
    assert.deepEqual(got("규제가 아니라,제도"), [["CONTRAST_CHECK", "아니라,제도"]])
    assert.deepEqual(got("규제가 아니라 , , 제도"), [])
  })

  it("견본 견주기: 줄 공백·끝 마침표 걷기, 일정 줄 날짜, 끝맺음이 예전 정규식과 같다(난수 글 3천 개)", () => {
    // 고치기 전 판정을 그대로 옮긴 것(견줄 기준)
    const oldPlainTail = (s: string) => s.replace(/^[\s　]+|[\s　]+$/g, "")
    const oldTrimEnd = (s: string) => s.replace(/[.。\s]+$/, "")
    const oldSchedule = (text: string): boolean => {
      const t = oldTrimEnd(text).trim()
      const words = t.split(/[\s　]+/)
      if (words.length < 2) return false
      if (/(?:\d{4}\s*[.년]?\s*(?:\d{1,2}\s*[.월]?\s*(?:\d{1,2}\s*\.?)?)?(?:\([월화수목금토일]\))?|월\s*중|상반기|하반기|분기|연중|까지|중순|월말|월초)$/.test(t)) return true
      const last = words[words.length - 1]
      return /^[가-힣○]{1,10}과$/.test(last) && !/^(?:효과|결과|성과|교과|사과|역효과|기대효과)$/.test(last) || /^(?:소관\s*부서|각\s*부서|부서|전\s*부서)$/.test(last)
    }
    // 부호 떼기(body)는 원본에서 반각 줄표 글자만 뺐다: 아래 난수 글에 그 글자가 없어 결과는 같다
    const oldEnding = (text: string): string => {
      const t = oldTrimEnd(text.replace(/^[□■○●ㅇ◦❍\-·ㆍ•▪▸※*\d.)]+[\s　]*/u, "").trim())
      if (!t) return "other"
      if (/다$/.test(t)) return "da"
      if (/(?:함|음|됨|임|드림|바람|요망)$/.test(t)) return "ham"
      if (/\d/.test(t.slice(-12)) && /(?:[\d)%~.]|월|일|년|분기|중|까지|말|초|건|명|개|회|원|억|천|만|㎡|시간)$/.test(t)) return "num"
      if (/[가-힣A-Za-z)]$/.test(t)) return "noun"
      return "other"
    }
    for (const s of randomTexts(["2026", "1", " ", "　", "\t", ".", "。", "년", "월", "중", "(화)", "가", "다", "함", "과", "부서", "○ "], 3000, 12)) {
      assert.equal(plainLine(s), oldPlainTail(s), JSON.stringify(s))
      assert.equal(isScheduleItem(s), oldSchedule(s), JSON.stringify(s))
      assert.equal(endingKind(s), oldEnding(s), JSON.stringify(s))
    }
  })
})

describe("54차 lint: CLI lint-blocks 입력 검사", () => {
  const run = (blocks: object[]) => spawnSync(process.execPath, ["--import", "tsx", CLI, "lint-blocks", "-"], { input: JSON.stringify({ blocks }), encoding: "utf8", timeout: 60_000 })
  it("음수 행 번호는 MCP·워커처럼 거절한다(exit 2)", () => {
    const r = run([{ id: "a", text: "컨텐츠 기획", table: { id: "t", row: -1, col: 0 } }, { id: "b", text: "메세지 전달", table: { id: "t", row: -1, col: 1 } }])
    assert.equal(r.status, 2, r.stdout)
    assert.match(r.stderr, /blocks\.0\.table\.row/)
  })
  it("범위 안 블록은 그대로 검수한다", () => {
    const r = run([{ id: "a", text: "컨텐츠 기획", table: { id: "t", row: 0, col: 0 } }, { id: "b", text: "메세지 전달", table: { id: "t", row: 0, col: 1 } }])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout).findings.map((f: { block: string; rule: string }) => [f.block, f.rule]), [["a", "LOANWORD_ERROR"], ["b", "LOANWORD_ERROR"]])
  })
})
