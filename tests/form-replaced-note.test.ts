/**
 * 채우기가 이미 글이 있던 자리를 값으로 바꾸면 그 글을 결과(filled[].replaced)에 남기고 명령줄과 fill_form 이 한 줄로 알린다. 종전엔 이름으로
 * 알아보지 못한 옆 칸 이름("국내 판매" 옆 "국외 판매")을 덮고도 말이 없어, 채운 문서를 원본과 비교해야 알 수 있었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { fillFormFields, fillHwpx } from "../src/index.js"
import { replacedNote } from "../src/form/keep.js"
import type { FillInput } from "../src/form/match.js"
import { blocksOf, form, table, td } from "./helpers/form-fill.js"

/** 두 경로가 남긴 "이름 행,열 있던 글" 이 같은지 보고 그 목록을 준다 */
async function replaced(md: string, values: Record<string, FillInput>): Promise<string[]> {
  const doc = await form(md)
  const list = (filled: Awaited<ReturnType<typeof fillHwpx>>["filled"]) =>
    filled.flatMap(f => (f.replaced === undefined ? [] : [`${f.label}${f.target ? ` ${f.target.row},${f.target.col}` : ""} ${f.replaced}`])).sort()
  const hx = list((await fillHwpx(doc, values)).filled)
  assert.deepEqual(list(fillFormFields(await blocksOf(doc), values).filled), hx, "두 경로가 남긴 글이 다르다")
  return hx
}

describe("값으로 바꾼 자리에 있던 글", () => {
  it("옆 칸, 여러 줄 칸, 칸 안 이름표 줄, 표 밖 줄에 있던 글을 남긴다", async () => {
    assert.deepEqual(await replaced(table(td("국내 판매") + td("국외 판매"), td("성명") + td("김<br>철수") + td("전화번호") + td()), { "국내 판매": "120", 성명: "홍길동", 전화번호: "02-120" }),
      ["국내 판매 0,1 국외 판매", "성명 1,1 김 철수"])
    assert.deepEqual(await replaced(table(td("성명(한글): 김철수") + td("생년월일(양력):")), { "성명(한글)": "홍길동", "생년월일(양력)": "2000. 1. 1." }), ["성명(한글) 0,0 김철수"])
    assert.deepEqual(await replaced("성명: 김철수", { 성명: "홍길동" }), ["성명 김철수"])
  })

  it("첨자와 $ 가 든 글은 문서에 보이는 글자로 남긴다", async () => {
    assert.deepEqual(await replaced(table(td("금액") + td("$1,000 이상"), td("면적") + td("10m<sup>2</sup>")), { 금액: "5", 면적: "7" }), ["금액 0,1 $1,000 이상", "면적 1,1 10m2"])
    assert.deepEqual(await replaced("면적: 10m<sup>2</sup>", { 면적: "7" }), ["면적 10m2"])
  })

  it("같은 칸에 두 번 쓰면 앞 값이 아니라 원래 글을 남긴다", async () => {
    // 행 이름 "합계" 로 적은 칸에 열 머리 "소계" 로 다시 적는다
    assert.deepEqual(await replaced(table(td("구분") + td("소계"), td("합계") + td("미정")), { 합계: "10", 소계: "20" }), ["소계 1,1 미정"])
  })

  it("빈칸, 날짜 자리, 날인 표시, 단위, 본보기 글자에 적은 것과 같은 글을 다시 적은 것은 남기지 않는다", async () => {
    for (const blank of ["", "________", "년 월 일", "20 . . .", "(서명 또는 인)", "원", "○○○", "000-0000-0000", "1"]) {
      assert.deepEqual(await replaced(table(td("신청일") + td(blank)), { 신청일: "1" }), [], blank)
    }
    assert.deepEqual(await replaced("성명:           (서명 또는 인)", { 성명: "홍길동" }), [])
  })
})

describe("있던 글을 바꾼 자리 알림 줄", () => {
  const item = (i: number, replaced?: string) => ({ label: `항목 ${i}`, value: "값", row: i, col: 1, target: { table: 0, row: i, col: 1 }, ...(replaced === undefined ? {} : { replaced }) })

  it("이름, 칸 자리, 있던 글을 한 줄에 적고 없으면 아무것도 내지 않는다", () => {
    assert.deepEqual(replacedNote([item(0), item(1, "국외 판매"), { label: "성명", value: "값", row: -1, col: -1, replaced: "가".repeat(40) }]),
      [`이미 글이 있던 자리 2곳을 값으로 바꿨습니다: "항목 1"(표 0·행 1·열 1, 글 "국외 판매"), "성명"(글 "${"가".repeat(30)}…"). 다른 칸의 이름을 덮지 않았는지 보세요`])
    assert.deepEqual(replacedNote([item(0)]), [])
  })

  it("값을 가릴 때는 있던 글도 싣지 않고, 열 곳이 넘으면 나머지는 수로 적는다", () => {
    const [note] = replacedNote(Array.from({ length: 12 }, (_, i) => item(i, `글${i}`)), true)
    assert.match(note, /자리 12곳을/)
    assert.match(note, /"항목 9"\(표 0·행 9·열 1\) 외 2곳\. /)
    assert.doesNotMatch(note, /글\d|항목 10/)
  })

  it("fill 은 알림 한 줄을 내고, --dry-run 은 replaced 로 낸다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-replaced-"))
    try {
      const file = join(dir, "서식.hwpx"), cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
      writeFileSync(file, Buffer.from(await form(table(td("국내 판매") + td("국외 판매"), td("성명") + td()))))
      const run = (...args: string[]) => {
        const r = spawnSync(process.execPath, ["--import", "tsx", cli, "fill", file, "-f", "국내 판매=120, 성명=홍길동", ...args], { encoding: "utf8" })
        assert.equal(r.status, 0, r.stderr)
        return r
      }
      const line = '⚠️ 이미 글이 있던 자리 1곳을 값으로 바꿨습니다: "국내 판매"(표 0·행 0·열 1'
      assert.ok(run("-o", join(dir, "a.hwpx")).stderr.includes(`${line}, 글 "국외 판매"). `))
      assert.ok(run("-o", join(dir, "b.hwpx"), "--mask").stderr.includes(`${line}). `))
      const { targets } = JSON.parse(run("--dry-run").stdout) as { targets: Array<{ key: string; replaced?: string }> }
      assert.deepEqual(targets.map(t => [t.key, t.replaced]), [["국내 판매", "국외 판매"], ["성명", undefined]])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
