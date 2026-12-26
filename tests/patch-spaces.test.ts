/**
 * 편집한 글의 빈칸 (patch, HWPX·HWP 같은 시험).
 * 낱말을 지우면 빈칸이 두 개 남고, "발 표 자" 처럼 띄어 쓴 글은 다시 읽으면 "발표자" 가 된다. 파서가 빈칸을 정리한다는 까닭으로 이런 편집을
 * 모두 건너뛰었다: 칸 하나, 새 행 하나가 통째로 빠졌다. 글자는 같으므로 쓴 대로 넣는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { docOf, edit, FORMATS, table } from "./fixtures/patch-doc.js"
import { B, headDoc } from "./fixtures/head-doc.js"

const tidy = (md: string): string => md.replace(/(\S) {2,}(?=\S)/g, "$1 ").replace("발 표 자", "발표자")

for (const format of FORMATS) describe(`patch: 편집한 글의 빈칸 (${format})`, () => {
  const same = async (src: Uint8Array, change: (md: string) => string) => {
    const r = await edit(format, src, change)
    assert.deepEqual([r.applied > 0, r.notes, r.back], [true, [], tidy(r.want)])
  }

  it("낱말을 지워 빈칸이 겹친 문단과 칸", async () => {
    await same(await docOf(format, "앞 문단\n\n현장 안전 점검 실시"), md => md.replace("안전", ""))
    await same(await docOf(format, table("현장 안전 점검 실시")), md => md.replace("안전", ""))
    await same(await docOf(format, table("현장 안전 점검 실시<br>둘째 줄의 글")), md => md.replace("안전", "").replace("둘째", "고친"))
    await same(await headDoc(format, `<table><tr><td>${B}현장 안전 점검 실시<br>${B}둘째 줄의 글</td></tr></table>`), md => md.replace("안전", ""))
  })
  it("띄어 쓴 글로 고친 칸과 그런 글이 든 새 행", async () => {
    const src = await docOf(format, table("업무협약 체결"))
    await same(src, md => md.replace("업무협약 체결", "발 표 자"))
    await same(src, md => `${md}\n| 다라 | 발 표 자 |`)
    await same(src, md => `${md}\n| 다라 | 현장  점검 실시 |`)
  })
})
