// 101차: compare_documents 가 바뀐 블록의 이전 글을 싣지 않고, 긴 문단은 앞 200자만 보여 뒤쪽 변경이 "(100%)" 로 보이고, 표는 "[테이블]" 만
// 냈다. 큰 문서는 같은 블록 줄이 응답 상한(200,000자)을 다 채워 뒤쪽 변경이 통째로 잘렸다. 신구대조표를 만들 수 없는 답이었다
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { markdownToHwpx } from "../src/index.js"
import { changedExcerpts } from "../src/diff/excerpt.js"
import { call, withRoot } from "./review46-mcp.js"

const long = "이 사업은 관내 어르신의 이동을 돕기 위하여 추진하는 것으로 해마다 수요가 늘고 있어 예산과 인력을 함께 늘려야 한다. ".repeat(5)
const doc = (day: string, sum: string, cell: string) =>
  `# 계획\n\n회의는 3월 ${day}일에 한다.\n\n${long}총사업비는 ${sum}억 원이다.\n\n| 항목 | 금액 |\n| --- | --- |\n| 인건비 | ${cell} |\n| 운영비 | 200 |\n\n같은 문단이다.`

async function pair(root: string, a: string, b: string): Promise<[string, string]> {
  const fa = join(root, "a.hwpx"), fb = join(root, "b.hwpx")
  await writeFile(fa, Buffer.from(await markdownToHwpx(a)))
  await writeFile(fb, Buffer.from(await markdownToHwpx(b)))
  return [fa, fb]
}

test("compare_documents: 바뀐 블록의 이전 글·긴 문단의 바뀐 자리·바뀐 표 칸을 싣는다", async () => {
  await withRoot(async root => {
    const [a, b] = await pair(root, doc("2", "1", "100"), doc("5", "2", "150"))
    const { text } = await call("compare_documents", { file_path_a: a, file_path_b: b })
    assert.match(text, /^~ 회의는 3월 5일에 한다\. \(\d+%\)\n {2}이전: 회의는 3월 2일에 한다\.$/m)
    assert.match(text, /^~ .*총사업비는 2억 원이다\..*\n {2}이전: .*총사업비는 1억 원이다\.$/m)
    assert.match(text, /^~ \[테이블\] \(\d+%\)\n {2}2행 2열: 100 → 150$/m)
    assert.doesNotMatch(text, /^~ .*\(100%\)/m, "바뀐 블록을 100% 로 적지 않는다")
    assert.match(text, /^ {2}같은 문단이다\. \(100%\)$/m, "같은 블록 줄은 종전 그대로")
  })
})

test("compare_documents: 큰 문서의 끝만 바뀌어도 바뀐 곳이 응답에 있다", async () => {
  await withRoot(async root => {
    const same = Array.from({ length: 1_900 }, (_, i) => `${i + 1}번 문단은 두 문서가 같다. ${"관내 시설의 안전 점검 결과를 적는다. ".repeat(6)}`)
    const [a, b] = await pair(root, [...same, "예산은 1억 원이다."].join("\n\n"), [...same, "예산은 3억 원이다.", "새로 넣은 문단이다."].join("\n\n"))
    const { text } = await call("compare_documents", { file_path_a: a, file_path_b: b })
    assert.ok(text.length <= 200_000)
    assert.match(text, /^~ 예산은 3억 원이다\./m)
    assert.match(text, /^ {2}이전: 예산은 1억 원이다\.$/m)
    assert.match(text, /^\+ 새로 넣은 문단이다\.$/m)
    assert.match(text, /같은 블록 1,900개/)
  })
})

test("compare_documents: 같은·더한·뺀 줄도 200자 자리에 걸린 두 자리 글자를 가르지 않는다", async () => {
  await withRoot(async root => {
    const line = (c: string) => c.repeat(199) + "😀 끝"
    const [a, b] = await pair(root, `${line("가")}\n\n${line("나")}`, `${line("가")}\n\n짧은 새 문단`)
    const { text } = await call("compare_documents", { file_path_a: a, file_path_b: b })
    assert.match(text, /^ {2}가{199} \(100%\)$/m)
    assert.match(text, /^- 나{199}$/m)
    assert.match((await call("compare_documents", { file_path_a: b, file_path_b: a })).text, /^\+ 나{199}$/m)
  })
})

test("CLI compare: 사람용 출력도 긴 문단의 바뀐 자리와 바뀐 표 칸을 보인다", async () => {
  await withRoot(async root => {
    const [a, b] = await pair(root, doc("2", "1", "100"), doc("2", "2", "150"))
    const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "compare", a, b], { encoding: "utf8" })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stdout, /~ .*총사업비는 1억 원이다\.\n {2}→ .*총사업비는 2억 원이다\.\n/)
    assert.match(r.stdout, /~ \[표\]\n {2}→ \[표\]\n {2}2행 2열: 100 → 150\n/)
  })
})

test("changedExcerpts: 짧으면 그대로, 길면 바뀐 자리 앞부터", () => {
  assert.deepEqual(changedExcerpts("가 1", "가 2", 20), ["가 1", "가 2"])
  const lead = "가나다라마바사아자차".repeat(30)
  const [x, y] = changedExcerpts(`${lead}1억 원이다`, `${lead}2억 원이다`, 100)
  assert.ok(x.startsWith("…") && x.endsWith("1억 원이다") && y.endsWith("2억 원이다"), `${x} / ${y}`)
  const [p, q] = changedExcerpts(`처음 1${lead}`, `처음 2${lead}`, 100)
  assert.ok(p.startsWith("처음 1") && p.endsWith("…") && q.startsWith("처음 2"))
})
