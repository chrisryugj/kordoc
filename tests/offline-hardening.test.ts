/** 폐쇄망 하드닝 — KORDOC_OFFLINE 아웃바운드 차단 + KORDOC_ROOT 파일 접근 제한.
 *  내부망 보안성 검토 대비(v4.7.2): 두 변수 미설정 시 기존 동작이 그대로여야 한다. */

import { describe, it, afterEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, symlinkSync, renameSync, existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import {
  assertNetworkAllowed,
  assertWithinRoot,
  getAccessRoot,
  isOfflineMode,
  isWithinRoot,
} from "../src/shared/offline.js"
import { PARSE_EXTENSIONS, safePath, safeOutputPath } from "../src/mcp.js"
import { writeOutputFile } from "../src/mcp/shared.js"
import { NO_SYMLINK } from "./symlink.js"

const root = realpathSync(mkdtempSync(join(tmpdir(), "kordoc-root-")))
const inside = join(root, "doc.pdf")
writeFileSync(inside, "%PDF-1.4\n")
mkdirSync(join(root, "sub"))

// 형제 디렉토리 — 문자열 prefix 매칭이면 통과해버리는 함정 케이스
const sibling = realpathSync(mkdtempSync(join(tmpdir(), "kordoc-other-")))
const outside = join(sibling, "secret.pdf")
writeFileSync(outside, "%PDF-1.4\n")

/** 윈도우 8.3 짧은 이름 경로. 다른 플랫폼과 짧은 이름을 만들지 않는 볼륨은 받은 경로 그대로 */
function shortName(path: string): string {
  if (process.platform !== "win32") return path
  const out = execFileSync("cmd", ["/d", "/s", "/c", `"for %I in ("${path}") do @echo %~sI"`], { encoding: "utf-8", windowsVerbatimArguments: true }).trim()
  return basename(out).toLowerCase() === basename(path).toLowerCase() ? path : join(path, "..", basename(out))
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

afterEach(() => {
  delete process.env.KORDOC_OFFLINE
  delete process.env.KORDOC_ROOT
})

describe("KORDOC_OFFLINE — 아웃바운드 킬스위치", () => {
  it("미설정이면 오프라인 모드가 아니고 통신이 허용된다", () => {
    withEnv({ KORDOC_OFFLINE: undefined }, () => {
      assert.equal(isOfflineMode(), false)
      assert.doesNotThrow(() => assertNetworkAllowed("모델 다운로드"))
    })
  })

  it("1/true/yes/on(대소문자·공백 무관)은 오프라인, 0/false/빈값은 아니다", () => {
    for (const v of ["1", "true", "TRUE", " yes ", "on"]) {
      withEnv({ KORDOC_OFFLINE: v }, () => assert.equal(isOfflineMode(), true, v))
    }
    for (const v of ["0", "false", "", "no"]) {
      withEnv({ KORDOC_OFFLINE: v }, () => assert.equal(isOfflineMode(), false, JSON.stringify(v)))
    }
  })

  it("오프라인이면 차단 사유와 대안이 함께 담긴 에러로 즉시 끊는다", () => {
    withEnv({ KORDOC_OFFLINE: "1" }, () => {
      assert.throws(
        () => assertNetworkAllowed("모델 다운로드", "kordoc models --import 로 반입하세요"),
        (err: Error) => /폐쇄망 모드/.test(err.message) && /models --import/.test(err.message),
      )
    })
  })
})

describe("KORDOC_ROOT — 파일 접근 루트 제한", () => {
  it("미설정이면 루트가 없고 어떤 경로도 막지 않는다 (기존 동작 보존)", () => {
    withEnv({ KORDOC_ROOT: undefined }, () => {
      assert.equal(getAccessRoot(), null)
      assert.doesNotThrow(() => assertWithinRoot(outside))
    })
  })

  it("isWithinRoot: 루트 자신·하위는 허용, 형제 prefix 디렉토리는 거부", () => {
    assert.equal(isWithinRoot(root, root), true)
    assert.equal(isWithinRoot(join(root, "sub", "a.pdf"), root), true)
    assert.equal(isWithinRoot(`${root}x/a.pdf`, root), false)
    assert.equal(isWithinRoot(join(root, "..", "a.pdf"), root), false)
  })

  it("safePath: 루트 하위는 통과, 밖은 거부", () => {
    withEnv({ KORDOC_ROOT: root }, () => {
      assert.equal(safePath(inside, PARSE_EXTENSIONS), inside)
      assert.throws(() => safePath(outside, PARSE_EXTENSIONS), /KORDOC_ROOT/)
    })
  })

  it("safeOutputPath: 부모가 없는 신규 경로도 루트 밖이면 거부", () => {
    withEnv({ KORDOC_ROOT: root }, () => {
      const exts = new Set([".hwpx"])
      assert.equal(safeOutputPath(join(root, "out.hwpx"), exts), join(root, "out.hwpx"))
      assert.throws(() => safeOutputPath(join(sibling, "nope", "out.hwpx"), exts), /KORDOC_ROOT/)
    })
  })

  it("루트를 심볼릭 링크로 우회할 수 없다 (realpath 기준 판정)", { skip: NO_SYMLINK }, () => {
    withEnv({ KORDOC_ROOT: root }, () => {
      const link = join(root, "escape.pdf")
      symlinkSync(outside, link)
      assert.throws(() => safePath(link, PARSE_EXTENSIONS), /KORDOC_ROOT/)
    })
  })

  it("safeOutputPath: 루트 안 심볼릭 링크로 쓰기가 밖으로 새지 않는다 (v4.14.4 리뷰 재현)", { skip: NO_SYMLINK }, () => {
    withEnv({ KORDOC_ROOT: root }, () => {
      const exts = new Set([".hwpx"])
      const victim = join(sibling, "victim.hwpx")
      writeFileSync(victim, "원본")
      symlinkSync(victim, join(root, "out-link.hwpx")) // (a) 파일 링크 → 밖
      symlinkSync(sibling, join(root, "dir-link")) // (b) 디렉토리 링크 → 밖
      symlinkSync(join(sibling, "없음"), join(root, "dangling")) // (c) 끊긴 링크
      assert.throws(() => safeOutputPath(join(root, "out-link.hwpx"), exts), /심볼릭 링크/)
      assert.throws(() => safeOutputPath(join(root, "dir-link", "newdir", "out2.hwpx"), exts), /KORDOC_ROOT/)
      assert.throws(() => safeOutputPath(join(root, "dir-link", "out3.hwpx"), exts), /KORDOC_ROOT/)
      assert.throws(() => safeOutputPath(join(root, "dangling", "x", "out4.hwpx"), exts), /출력 경로 처리 오류/)
      // 루트 안의 없는 하위 경로는 그대로 허용 (저장 시 생성)
      assert.equal(safeOutputPath(join(root, "sub", "new", "out5.hwpx"), exts), join(root, "sub", "new", "out5.hwpx"))
    })
  })

  it("검사 뒤 출력 파일이 링크로 바뀌어도 외부 파일을 덮어쓰지 않는다", { skip: NO_SYMLINK }, async () => {
    process.env.KORDOC_ROOT = root
    const victim = join(sibling, "late-victim.hwpx")
    const output = join(root, "late-output.hwpx")
    writeFileSync(victim, "original")
    const checked = safeOutputPath(output, new Set([".hwpx"]))
    symlinkSync(victim, output)
    await assert.rejects(writeOutputFile(checked, "overwritten"), /ELOOP|심볼릭 링크/)
    assert.equal(readFileSync(victim, "utf-8"), "original")
  })

  it("검사 뒤 부모 디렉토리가 외부 링크로 바뀌어도 밖에 쓰지 않는다", { skip: NO_SYMLINK }, async () => {
    process.env.KORDOC_ROOT = root
    const parent = join(root, "late-parent")
    mkdirSync(parent)
    const checked = safeOutputPath(join(parent, "output.hwpx"), new Set([".hwpx"]))
    renameSync(parent, join(root, "old-parent"))
    symlinkSync(sibling, parent)
    await assert.rejects(writeOutputFile(checked, "overwritten"), /KORDOC_ROOT/)
    assert.equal(existsSync(join(sibling, "output.hwpx")), false)
  })

  // 종전엔 루트는 받은 표기로, 저장할 폴더는 디스크 표기로 풀어 견줬다. 윈도우 임시 폴더(C:\Users\RUNNER~1)에서 저장이 모두 거부
  it("루트와 경로의 표기(한글 자모·대소문자·윈도우 짧은 이름)가 달라도 같은 폴더면 읽고 쓴다", async (t) => {
    const exts = new Set([".hwpx"])
    const long = join(root, "업무 문서 모음")
    mkdirSync(long)
    const pairs = [
      ["업무 문서".normalize("NFD"), "업무 문서".normalize("NFC")],
      ["계획 문서".normalize("NFC"), "계획 문서".normalize("NFD")],
      ["Docs", "docs"],
      [basename(long), basename(shortName(long))],
    ]
    let seen = 0
    for (const [made, given] of pairs) {
      mkdirSync(join(root, made), { recursive: true })
      if (made === given || !existsSync(join(root, given))) continue // 표기가 다르면 다른 폴더인 파일 시스템
      seen++
      for (const [top, path] of [[made, given], [given, made]]) {
        process.env.KORDOC_ROOT = join(root, top)
        await writeOutputFile(safeOutputPath(join(root, path, "out.hwpx"), exts), top)
        assert.equal(readFileSync(safePath(join(root, path, "out.hwpx"), exts), "utf-8"), top)
        assert.throws(() => safeOutputPath(join(root, `${path} 밖`, "out.hwpx"), exts), /KORDOC_ROOT/)
      }
    }
    if (!seen) t.skip("이름 표기를 가리는 파일 시스템")
  })

  it("윈도우 짧은 이름(CLAUDE~1)으로 적은 숨김 폴더에도 쓰지 않는다", { skip: process.platform !== "win32" }, (t) => {
    const hidden = join(root, ".claude")
    mkdirSync(hidden)
    const short = shortName(hidden)
    if (short === hidden) return t.skip("짧은 이름을 만들지 않는 볼륨")
    assert.throws(() => safeOutputPath(join(short, "note.md"), new Set([".md"])), /숨김 경로/)
  })
})
