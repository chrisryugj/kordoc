/**
 * 한 칸에 글이 아주 긴 서식도 읽기·채우기 시간이 글 길이에 비례한다. 칸 글을 보는 정규식 여럿이 긴 묶음(빈칸·낱말·주석 표시·여는 괄호)의 글자마다
 * 다시 시작해, 4만 8천 자 칸이 든 서식 하나에 정규식마다 2~30초가 걸렸다
 */
import { it } from "node:test"
import { extractFormSchema, fillFormFields, fillHwpx } from "../src/index.js"
import { blocksOf, form, table, td } from "./helpers/form-fill.js"
import { assertGrowth, elapsed } from "./time-budget.js"
import JSZip from "jszip"

/** [이름표 칸, 값 칸]. "@" 자리에 같은 글자를 길게 넣는다. 보통 빈칸은 칸 글을 읽을 때 하나로 줄어, 줄지 않는 전각 빈칸(U+3000)을 쓴다 */
const ROWS: Array<[label: string, value: string, unit: string]> = [
  ["주소@", "", "가"],
  ["주소@끝", "", "※"],
  ["주소@", "", "(가 나"],
  ["주소", "@", "("],
  ["주소", "가@끝", "※"],
  ["주소", "□ 가@나", "\u3000"],
  ["주소", "(전화번호@)", "\u3000"],
  ["주소", "[@가", "\u3000"],
  ["□ 가@나", "", "ㆍ"],
  ["주소@끝", "", "<hp:lineBreak/>"],
  ["금액(원)", "가(@나", "\u3000"],
  ["주소", "①가@나", "\u3000"],
  ["주소 : 가,@나 전화번호 : 1", "", "\u3000"],
]

it("긴 칸 글이 든 서식: 목록과 두 채우기 경로의 시간이 글 길이에 비례한다", async () => {
  const empty = await form(table(...ROWS.map(([label, value], i) => td(label.replace("@", `긴글${i}자리`)) + td(value.replace("@", `긴글${i}자리`)))))
  const time = async (n: number) => {
    const zip = await JSZip.loadAsync(empty), xml = await zip.file("Contents/section0.xml")!.async("string")
    zip.file("Contents/section0.xml", ROWS.reduce((x, [, , unit], i) => x.replace(`긴글${i}자리`, unit.repeat(n / (unit.length > 9 ? 1 : unit.length))), xml))
    const doc = await zip.generateAsync({ type: "arraybuffer" }), values = { 주소: "갑", 전화번호: "을", 금액: "병" }
    const blocks = await blocksOf(doc)
    return elapsed(async () => {
      await fillHwpx(doc, values)
      extractFormSchema(blocks)
      fillFormFields(blocks, values)
    })
  }
  await assertGrowth(await time(6000), await time(48_000), a => Math.max(a, 20) * 20)
})

it("여러 행에 걸친 행 머리 옆 이름표 칸: 채우는 시간이 행 수에 비례한다", async () => {
  const cell = (text: string, rowSpan = 1) => ({ text, rowSpan, colSpan: 1 })
  const time = (rows: number) => {
    const cells = Array.from({ length: rows }, (_, r) => [r ? undefined : cell("신청인", rows), cell("성명"), cell("생년월일"), cell("주소")])
    return elapsed(() => fillFormFields([{ type: "table", table: { rows, cols: 4, cells, hasHeader: false } }] as never, { 성명: "갑", 생년월일: "을", 주소: "병" }))
  }
  // 행이 8배일 때 지금 8~9배, 행마다 위로 거슬러 찾으면 40배
  await assertGrowth(time(4000), time(32_000), a => Math.max(a, 20) * 20)
})

it("머리 줄과 쌓은 이름 칸이 되풀이되는 표: 채우는 시간이 행 수에 비례한다", async () => {
  const cell = (text: string) => ({ text, rowSpan: 1, colSpan: 1 }), wide = (text: string) => ({ text, rowSpan: 1, colSpan: 2 })
  const group = [["번호", "성명", "주소", "비고"].map(cell), ["1", "", "", ""].map(cell), [wide("전화번호"), undefined, wide("팩스번호")], [wide("직위"), undefined, wide("생년월일")]]
  const time = (groups: number) => {
    const cells = Array.from({ length: groups }, () => structuredClone(group)).flat(), values = new Array<string>(groups).fill("갑")
    return elapsed(() => fillFormFields([{ type: "table", table: { rows: cells.length, cols: 4, cells, hasHeader: false } }] as never, { 전화번호: values, 팩스번호: values, 직위: values, 생년월일: values }))
  }
  await assertGrowth(time(1000), time(8000), a => Math.max(a, 20) * 20)
})
