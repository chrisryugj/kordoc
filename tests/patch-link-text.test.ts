/**
 * 링크가 든 문단·칸의 글 고치기 (patch, HWPX·HWP 같은 시험).
 * 마크다운의 "[글](주소)" 는 문서에 글만 있고 주소는 필드에 있다. 그대로 맞대 링크가 하나라도 든 문단은 다른 낱말도 고칠 수 없었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { docOf, edit, FORMATS, markdownOf, table } from "./fixtures/patch-doc.js"

const A = "[구청](https://a.kr/b)", C = "[시청 누리집](https://a.kr/c_d?x=1&y=2)"

for (const format of FORMATS) describe(`patch: 링크가 든 글 (${format})`, () => {
  const body = (line: string) => docOf(format, `앞 문단의 글\n\n${line}\n\n뒤 문단의 글`)
  const same = async (src: Uint8Array, change: (md: string) => string) => {
    const r = await edit(format, src, change)
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
  }
  const kept = async (src: Uint8Array, change: (md: string) => string) => {
    const r = await edit(format, src, change)
    assert.deepEqual([r.applied, r.notes.length, r.back], [0, 1, await markdownOf(src)])
  }

  it("링크 앞뒤의 낱말을 고친다", async () => {
    const src = await body(`9월 1일 누리집 ${A} 에서 2025. 1. 7. 공고한 글`)
    assert.match(await markdownOf(src), /\[구청\]\(https:\/\/a\.kr\/b\)/)
    await same(src, md => md.replace("2025. 1. 7.", "2025. 7. 15."))
    await same(src, md => md.replace("9월 1일", "10월 2일"))
    await same(src, md => md.replace("9월 1일", "10월 2일").replace("공고한 글", "알린 글"))
  })

  it("링크의 글을 고치고 주소는 그대로 둔다", async () => {
    const src = await body(`누리집 ${A} 와 ${C} 에서 공고한 글`)
    await same(src, md => md.replace("[구청]", "[광진구청]"))
    await same(src, md => md.replace("[구청]", "[구청 새소식]").replace("[시청 누리집]", "[시청 새 누리집]").replace("공고한", "알린"))
  })

  it("링크 바로 앞뒤에 넣은 글이 링크 안으로 들어가지 않는다", async () => {
    const src = await body(`누리집 ${A} 와 ${C}에서 공고한 글`)
    await same(src, md => md.replace("누리집 [구청]", "누리집 광진 [구청]"))
    await same(src, md => md.replace("](https://a.kr/b)", "](https://a.kr/b)의 새소식"))
    await same(src, md => md.replace("y=2)에서", "y=2)에 가서"))
    await same(src, md => md.replace("y=2)에서", "y=2)으로"))
  })

  it("문단 맨 앞·맨 뒤의 링크", async () => {
    await same(await body(`${A} 에서 2025. 1. 7. 공고`), md => md.replace("1. 7.", "7. 15."))
    await same(await body(`2025. 1. 7. 공고는 ${A}`), md => md.replace("1. 7.", "7. 15."))
  })

  it("주소를 바꾸거나 링크를 빼면 그대로 두고 알린다", async () => {
    const src = await body(`누리집 ${A} 에서 2025. 1. 7. 공고`)
    await kept(src, md => md.replace("a.kr/b", "a.kr/z").replace("1. 7.", "7. 15."))
    await kept(src, md => md.replace(A, "구청").replace("1. 7.", "7. 15."))
  })

  it("같은 글이 두 번이면 그 자리의 문단만 고친다", async () => {
    const line = `누리집 ${A} 에서 2025. 1. 7. 공고`
    const src = await docOf(format, `첫째 글\n\n${line}\n\n둘째 글\n\n${line}\n\n셋째 글`)
    await same(src, md => md.replace(/(둘째 글[\s\S]*)1\. 7\./, "$17. 15."))
  })

  it("강조가 든 문단", async () => {
    await same(await body(`**중요** 누리집 ${A} 에서 **2025. 1. 7.** 공고`), md => md.replace("1. 7.", "7. 15."))
  })

  it("표 칸의 링크 든 줄", async () => {
    await same(await docOf(format, table(`누리집 ${A} 에서 2025. 1. 7. 공고`)), md => md.replace("1. 7.", "7. 15."))
    const src = await docOf(format, table(`첫 줄의 글<br>누리집 ${A} 에서 2025. 1. 7. 공고<br>끝 줄의 글`, "일시 9월"))
    await same(src, md => md.replace("1. 7.", "7. 15."))
    await same(src, md => md.replace("1. 7.", "7. 15.").replace("끝 줄", "마지막 줄"))
    // 같은 표의 다른 칸도 함께
    const two = await edit(format, src, md => md.replace("1. 7.", "7. 15.").replace("일시 9월", "일시 10월"))
    assert.deepEqual([two.applied, two.notes, two.back], [2, [], two.want])
  })

  it("병합 칸이 든 표", async () => {
    const src = await docOf(format, `<table><tr><td rowspan="2">구분</td><td>누리집 ${A} 에서 2025. 1. 7. 공고</td></tr><tr><td>아래 칸</td></tr></table>`)
    await same(src, md => md.replace("1. 7.", "7. 15."))
  })
})
