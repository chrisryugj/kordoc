/**
 * 띄어 친 이름표 붙이기(joinSpacedLabels): 표 칸 전부와 줄 머리 + 쌍점 자리의 한 글자씩 띄운 한글만 붙인다.
 * 문장 속 한 글자 낱말·기입 빈칸·영문·숫자는 그대로, 옵션을 끄면 출력 불변
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { joinSpacedLabels } from "../src/spaced-labels.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

describe("joinSpacedLabels", () => {
  it("줄 머리의 띄어 친 이름표는 쌍점 앞에서만 붙인다", () => {
    assert.equal(joinSpacedLabels("○ 사 업 비 : 3억원"), "○ 사업비 : 3억원")
    assert.equal(joinSpacedLabels("가. 사 업 명 : 도로 정비"), "가. 사업명 : 도로 정비")
    assert.equal(joinSpacedLabels("- 일 시: 2026. 12. 24."), "- 일시: 2026. 12. 24.")
    assert.equal(joinSpacedLabels("  2) 대 상：전 직원"), "  2) 대상：전 직원")
    assert.equal(joinSpacedLabels("장 소 : 3층 회의실"), "장소 : 3층 회의실")
    // 쌍점이 없으면 한 글자 낱말일 수 있다
    assert.equal(joinSpacedLabels("○ 일 때 이므로"), "○ 일 때 이므로")
    assert.equal(joinSpacedLabels("그 외 가족 구성원"), "그 외 가족 구성원")
  })

  it("굵게·밑줄 표기가 낀 이름표와 묶음 빈칸으로 띄운 이름표도 붙인다: HWPX 와 PDF 글이 같이 붙게", () => {
    for (const [from, to] of [
      ["ㅇ **주 제** : 역할 강화방안", "ㅇ **주제** : 역할 강화방안"],
      ["**▪ 일  시 :** 2026. 8. 28.", "**▪ 일시 :** 2026. 8. 28."],
      ["**ㅇ 주    제 :** 생활 속 목재 이용", "**ㅇ 주제 :** 생활 속 목재 이용"],
      [" **○ 목   적**: 상호 협업", " **○ 목적**: 상호 협업"],
      ["<u>※ 개 막 식 : 19:00</u>", "<u>※ 개막식 : 19:00</u>"],
      ["- **<u>장 소</u>** : 3층", "- **<u>장소</u>** : 3층"],
      ["| 연 \u00a0도 | **비 고** | 금\u00a0원 |", "| 연도 | **비고** | 금원 |"],
    ]) assert.equal(joinSpacedLabels(from), to)
    // 표기가 끼어도 쌍점이 없거나 문장이면 그대로
    for (const s of ["**일 때** 이므로", "ㅇ **할 수** 있는 일", "*".repeat(3000) + "일 시"]) assert.equal(joinSpacedLabels(s), s)
  })

  it("글머리표는 어떤 기호든 하나, 마크다운이 이스케이프한 번호·별표 뒤에서도 붙인다", () => {
    for (const [from, to] of [
      ["￭ 위 치: 고흥군 관내", "￭ 위치: 고흥군 관내"],
      ["🙶 주 체 : 선거운동을 할 수 있는 사람", "🙶 주체 : 선거운동을 할 수 있는 사람"],
      ["․기 간 : 2022. ∼ 2027.", "․기간 : 2022. ∼ 2027."],
      ["❷ 대 상 : 전 직원", "❷ 대상 : 전 직원"],
      ["ㆍ위 치: 고흥읍", "ㆍ위치: 고흥읍"],
      ["- 2\\) 해 양 경 찰 청: 기획조정관", "- 2\\) 해양경찰청: 기획조정관"],
      ["- 1\\. 사 업 명 : 도로 정비", "- 1\\. 사업명 : 도로 정비"],
      ["\\* 장 소 : 3층", "\\* 장소 : 3층"],
    ]) assert.equal(joinSpacedLabels(from), to)
    // 기호가 둘이거나 글자·숫자 뒤면 줄 머리가 아니다
    for (const s of ["\\*\\*\\* 30만 원 : 상한액", "민원 처 리 : 완료", "제2 조 항 : 삭제"]) assert.equal(joinSpacedLabels(s), s)
  })

  it("문장 속 한 글자 낱말과 기입 빈칸은 그대로 둔다", () => {
    for (const s of ["등기를 할 때 그 신청서류", "실시 한 후 그 결과: 양호", "더 볼 수 있어요", "년 월 일 : ", "제 호 : ", "- 그 외 : 3건", "| 그 외 | 26 |", "A B C : 등급", "1 2 3 : 순서"]) assert.equal(joinSpacedLabels(s), s)
  })

  it("표 칸은 칸(칸 안 줄) 전부가 띄운 무리일 때 붙인다", () => {
    assert.equal(joinSpacedLabels("| 성 명 | 홍 길 동 | 비 고 |\n| --- | --- | --- |\n| 주 소 | 서울 광진구 | 할 수 있음 |"),
      "| 성명 | 홍길동 | 비고 |\n| --- | --- | --- |\n| 주소 | 서울 광진구 | 할 수 있음 |")
    assert.equal(joinSpacedLabels("| 학 생<br>인 적<br>사 항 | ❍ 사 업 비 : 1,264백만원 | 년 월 일 |"), "| 학생<br>인적<br>사항 | ❍ 사업비 : 1,264백만원 | 년 월 일 |")
    assert.equal(joinSpacedLabels('<tr><td rowspan="2">구 분</td><td>가 나 다 라 마 바 사</td><th>일 시</th></tr>'), '<tr><td rowspan="2">구분</td><td>가 나 다 라 마 바 사</td><th>일시</th></tr>')
    // 칸에 밑줄·그림·표가 함께 들어도 나머지 줄은 붙는다
    assert.equal(joinSpacedLabels('<tr><td>성 명<br><u>홍길동</u></td><td><u>비 고</u></td><td><img src="a.png" alt="image"><br>과 장</td></tr>'),
      '<tr><td>성명<br><u>홍길동</u></td><td><u>비고</u></td><td><img src="a.png" alt="image"><br>과장</td></tr>')
    assert.equal(joinSpacedLabels("<tr><td>구 분<br><table>\n<tr><td>성 명</td><td>할 수 있음</td></tr>\n</table><br>비 고</td></tr>"),
      "<tr><td>구분<br><table>\n<tr><td>성명</td><td>할 수 있음</td></tr>\n</table><br>비고</td></tr>")
    // 이스케이프한 세로줄은 칸을 나누지 않는다
    assert.equal(joinSpacedLabels("| 가 \\| 나 | 과 장 |"), "| 가 \\| 나 | 과장 |")
  })

  it("빈칸을 둘씩 띈 자르는 선도, 닫지 않은 칸 태그가 이어진 줄도 바로 끝난다", () => {
    const cut = "-  ".repeat(5000) + "자 르 는 선" + "  -".repeat(5000), t = performance.now()
    assert.equal(joinSpacedLabels(cut), cut)
    assert.equal(joinSpacedLabels("-  ".repeat(40) + "일 시 : 오늘"), "-  ".repeat(40) + "일시 : 오늘")
    const open = "<td ".repeat(60000) + "가 나"
    assert.equal(joinSpacedLabels(open), open)
    assert.ok(performance.now() - t < budget(1000))
  })

  it("코드 울타리 안과 붙일 것이 없는 글은 그대로", () => {
    const code = "```\n장 소 : 원문\n```"
    assert.equal(joinSpacedLabels(code), code)
    const plain = "# 제목\n\n본문입니다."
    assert.equal(joinSpacedLabels(plain), plain)
  })
})

describe("parse joinSpacedLabels 옵션", () => {
  it("끄면 출력 불변, 켜면 마크다운만 붙고 블록은 원문 그대로", async () => {
    const hwpx = await markdownToHwpx("○ 사 업 비 : 3억원\n\n야외활동을 할 때 긴 옷 착용\n\n| 성 명 | 연 락 처 |\n| --- | --- |\n| 홍길동 | 02-000-0000 |\n")
    const off = await parse(hwpx)
    const on = await parse(hwpx, { joinSpacedLabels: true })
    assert.ok(off.success && on.success)
    if (!off.success || !on.success) return
    assert.match(off.markdown, /사 업 비 : 3억원/)
    assert.match(on.markdown, /사업비 : 3억원/)
    assert.match(on.markdown, /할 때 긴 옷/)
    assert.match(on.markdown, /\| 성명 \| 연락처 \|/)
    assert.deepEqual(on.blocks, off.blocks)
  })
})
