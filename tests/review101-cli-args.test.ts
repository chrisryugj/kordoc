/**
 * 101차 리뷰: 명령 인자.
 *  가. --max-images 0·abc, --max-image-bytes -1 이 말없이 기본 상한으로 돌았다.
 *  나. fill 의 값 JSON 이 틀리면 "문서 처리 중 오류" 였고, 배열이면 한 칸도 못 채운 문서를 만들고 성공으로 끝났다.
 *  다. patch 에 HWP 3.x·PDF 처럼 패치할 수 없는 원본을 주면 원본이 HWPX 라며 .hwpx 로 저장하라고 했다.
 *  라. redact --json 이 여러 파일 가운데 실패한 파일을 배열에서 말없이 뺐다.
 */
import { after, before, describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"

describe("CLI 인자", () => {
  let dir: string
  const p = (name: string) => join(dir, name)
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { encoding: "utf8", timeout: 20_000 })
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "kordoc-r101-args-"))
    writeFileSync(p("a.hwpx"), Buffer.from(await markdownToHwpx("담당 홍길동 010-1234-5678\n\n| 성명 | |\n| --- | --- |\n| 전화 | |")))
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  it("가. 그림 상한은 1 이상의 정수만 받는다", () => {
    for (const args of [["--max-images", "0"], ["--max-images", "abc"], ["--max-image-bytes", "-1"], ["--max-images", "1.5"]]) {
      const r = run(p("a.hwpx"), ...args)
      assert.equal(r.status, 1, args.join(" "))
      assert.match(r.stderr, new RegExp(`${args[0]} 는 1 이상의 정수`))
    }
    assert.equal(run(p("a.hwpx"), "--max-images", "2", "--silent").status, 0)
  })

  it("나. fill: 틀린 JSON·배열은 이유를 알리고 파일을 만들지 않는다", () => {
    writeFileSync(p("bad.json"), "{성명:홍길동}")
    writeFileSync(p("list.json"), '["홍길동"]')
    for (const [args, message] of [
      [["-j", p("bad.json")], /값 파일\(bad\.json\): 올바른 JSON 이 아닙니다/], [["-f", "{성명:홍길동}"], /-f: 올바른 JSON 이 아닙니다\. .*-j 값\.json/],
      [["-j", p("list.json")], /\{라벨: 값\} JSON 객체/], [["-f", "성명=홍길동", "--formats", "[1]"], /--formats: \{라벨: 값\} JSON 객체/],
    ] as [string[], RegExp][]) {
      const r = run("fill", p("a.hwpx"), ...args, "-o", p("out.hwpx"))
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, message)
      assert.ok(!existsSync(p("out.hwpx")))
    }
  })

  it("다. patch: 패치할 수 없는 형식은 그렇게 알리고 --json 도 실패 객체를 낸다", () => {
    writeFileSync(p("a.pdf"), "%PDF-1.4\n")
    writeFileSync(p("e.md"), "# 제목\n")
    const r = run("patch", p("a.pdf"), p("e.md"), "-o", p("b.pdf"), "--json")
    assert.equal(r.status, 1)
    assert.match(JSON.parse(r.stdout).error, /HWPX·HWP 5\.x 문서만 지원합니다 \(감지된 포맷: pdf\)/)
    assert.doesNotMatch(r.stderr, /\.hwpx 로 저장하세요/)
  })

  it("라. redact --json: 여러 파일이면 실패한 파일도 error·code 로 남고, 한 파일 실패는 종전처럼 null", () => {
    const many = run("redact", p("a.hwpx"), p("없는파일.hwpx"), "--dry-run", "--json", "--silent")
    assert.equal(many.status, 1)
    const list = JSON.parse(many.stdout)
    assert.equal(list.length, 2)
    assert.ok(list[0].fileHits.length > 0 && list[0].error === undefined)
    assert.match(list[1].file, /없는파일\.hwpx$/)
    assert.equal(list[1].output, null)
    assert.equal(list[1].code, "FILE_NOT_FOUND")
    assert.match(list[1].error, /찾을 수 없습니다/)
    const one = run("redact", p("없는파일.hwpx"), "--json")
    assert.equal(one.status, 1)
    assert.equal(JSON.parse(one.stdout), null)
  })
})
