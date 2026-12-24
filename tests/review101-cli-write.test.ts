/**
 * 101차 리뷰: CLI 결과 파일 쓰기.
 *  가. 제자리에 바로 써서 디스크가 차면 앞서 만든 결과까지 0바이트가 되고 빈 파일·반쪽 파일이 남았다(1MB 디스크에서 재현: 있던 결과 14바이트 → 0).
 *  나. 변환의 -o 만 없는 폴더를 만들지 않아 "a.hwpx: 파일 또는 디렉토리를 찾을 수 없습니다"(FILE_NOT_FOUND)로 입력이 없는 것처럼 끝났다.
 *  다. 권한 없음·폴더를 준 경우·디스크 참이 모두 "문서 처리 중 오류" 였고, 파일을 둘 이상 받는 명령은 어느 파일이 없는지 알 수 없었다.
 */
import { after, before, describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs, { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"
import { fsErrorHint, sanitizeError } from "../src/utils.js"
import { writeResult } from "../src/shared/write-result.js"
import { NO_SYMLINK } from "./symlink.js"

const CLI = [process.execPath, "--import", "tsx", "src/cli.ts"]
const run = (args: string[]) => spawnSync(CLI[0], [...CLI.slice(1), ...args], { encoding: "utf8", timeout: 60_000 })
const WINDOWS = process.platform === "win32"
const NO_PERMS = WINDOWS || process.getuid?.() === 0 ? "권한 비트를 시험할 수 없는 환경" : false

describe("CLI 결과 쓰기", () => {
  let dir: string
  const p = (...names: string[]) => join(dir, ...names)
  const temps = (d = dir) => readdirSync(d).filter(n => n.endsWith(".tmp"))
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "kordoc-r101-write-"))
    writeFileSync(p("a.hwpx"), Buffer.from(await markdownToHwpx("# 제목\n\n본문입니다.")))
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  it("가. 다 쓰지 못하면 있던 결과가 그대로이고 임시 파일도 남지 않는다", { skip: WINDOWS }, async () => {
    // 디스크 참 대신 파일 크기 상한(ulimit -f, 512바이트 단위)으로 쓰기를 중간에 실패시킨다
    const rows = Array.from({ length: 3_000 }, (_, i) => `| ${i} | 관내 시설 안전 점검 결과 ${i} |`)
    writeFileSync(p("big.hwpx"), Buffer.from(await markdownToHwpx(`| 번호 | 내용 |\n| --- | --- |\n${rows.join("\n")}`)))
    writeFileSync(p("big.json"), "앞서 만든 결과")
    const r = spawnSync("/bin/sh", ["-c", `ulimit -f 1024; exec "$@"`, "sh", ...CLI, p("big.hwpx"), "--format", "json", "-o", p("big.json"), "--silent"], { encoding: "utf8", timeout: 60_000 })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.equal(readFileSync(p("big.json"), "utf8"), "앞서 만든 결과")
    assert.deepEqual(temps(), [])
  })

  it("가. 새 파일·있던 파일(권한 비트 유지)·링크 너머에 쓴다", { skip: NO_SYMLINK }, () => {
    writeResult(p("new.md"), "새 글")
    assert.equal(readFileSync(p("new.md"), "utf8"), "새 글")
    writeFileSync(p("old.md"), "옛 글")
    if (!WINDOWS) chmodSync(p("old.md"), 0o640)
    symlinkSync(p("old.md"), p("link.md"))
    writeResult(p("link.md"), new Uint8Array(Buffer.from("고친 글")))
    assert.equal(readFileSync(p("old.md"), "utf8"), "고친 글")
    assert.ok(lstatSync(p("link.md")).isSymbolicLink())
    if (!WINDOWS) assert.equal(statSync(p("old.md")).mode & 0o777, 0o640)
    assert.deepEqual(temps(), [])
  })

  it("가. 있던 결과는 같은 파일의 내용만 바꾼다: 맥의 확장 속성·ACL 이 남는다", () => {
    writeFileSync(p("tag.md"), "옛 글이 더 길다")
    const mac = process.platform === "darwin", before = statSync(p("tag.md"))
    const look = () => spawnSync("/bin/ls", ["-le@", p("tag.md")], { encoding: "utf8" }).stdout.match(/com\.example\.tag|everyone allow read/g)
    if (mac) {
      spawnSync("/usr/bin/xattr", ["-w", "com.example.tag", "표시", p("tag.md")])
      spawnSync("/bin/chmod", ["+a", "everyone allow read", p("tag.md")])
      assert.equal(look()?.length, 2)
    }
    writeResult(p("tag.md"), "새 글")
    assert.equal(readFileSync(p("tag.md"), "utf8"), "새 글")
    assert.equal(statSync(p("tag.md")).ino, before.ino)
    if (mac) assert.equal(look()?.length, 2)
    assert.deepEqual(temps(), [])
  })

  it("가. 있던 결과를 쓰다 디스크가 차면 다 써 둔 임시 파일로 바꿔 끼운다", () => {
    writeFileSync(p("full.md"), "옛 글")
    if (!WINDOWS) chmodSync(p("full.md"), 0o640)
    const { writeFileSync: write } = fs
    fs.writeFileSync = ((file: string, data: string, ...rest: []) => {
      if (file !== fs.realpathSync(p("full.md"))) return write(file, data, ...rest)
      write(file, data.slice(0, 1))
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" })
    }) as typeof write
    syncBuiltinESMExports()
    try { writeResult(p("full.md"), "새 글") } finally { fs.writeFileSync = write; syncBuiltinESMExports() }
    assert.equal(readFileSync(p("full.md"), "utf8"), "새 글")
    if (!WINDOWS) assert.equal(statSync(p("full.md")).mode & 0o777, 0o640)
    assert.deepEqual(temps(), [])
  })

  it("가. 하드 링크인 결과는 종전처럼 다른 이름에서도 바뀐다", () => {
    writeFileSync(p("one.md"), "옛 글")
    linkSync(p("one.md"), p("two.md"))
    writeResult(p("two.md"), "고친 글")
    assert.equal(readFileSync(p("one.md"), "utf8"), "고친 글")
  })

  it("가. 임시 파일을 바꿔 끼우지도 지우지도 못하면(백신이 잡은 윈도우) 종전처럼 바로 쓴다", () => {
    mkdirSync(p("busy"))
    writeFileSync(p("busy", "x.md"), "옛 글")
    const { renameSync, rmSync: remove } = fs
    fs.renameSync = fs.rmSync = () => { throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }) }
    syncBuiltinESMExports()
    try { for (const name of ["x.md", "처음 만드는 파일.md"]) writeResult(p("busy", name), "새 글") } finally { Object.assign(fs, { renameSync, rmSync: remove }); syncBuiltinESMExports() }
    for (const name of ["x.md", "처음 만드는 파일.md"]) assert.equal(readFileSync(p("busy", name), "utf8"), "새 글")
  })

  it("가. 읽기 전용 결과는 덮지 않고, 새 파일을 못 만드는 폴더의 있는 파일은 종전처럼 쓴다", { skip: NO_PERMS }, () => {
    writeFileSync(p("ro.md"), "지킬 글")
    chmodSync(p("ro.md"), 0o444)
    assert.throws(() => writeResult(p("ro.md"), "덮는 글"), { code: "EACCES" })
    assert.equal(readFileSync(p("ro.md"), "utf8"), "지킬 글")
    mkdirSync(p("rodir"))
    writeFileSync(p("rodir", "x.md"), "옛 글")
    chmodSync(p("rodir"), 0o555)
    try { writeResult(p("rodir", "x.md"), "새 글") } finally { chmodSync(p("rodir"), 0o755) }
    assert.equal(readFileSync(p("rodir", "x.md"), "utf8"), "새 글")
  })

  it("가. -o /dev/stdout 은 종전처럼 표준 출력에 쓴다", { skip: WINDOWS }, () => {
    // 셸 파이프로 받는다: Node 의 spawn 은 자식에게 소켓을 주는데 리눅스는 소켓인 /dev/stdout 을 다시 열지 못한다(ENXIO)
    const r = spawnSync("/bin/sh", ["-c", `"$@" | cat`, "sh", ...CLI, p("a.hwpx"), "-o", "/dev/stdout", "--silent"], { encoding: "utf8", timeout: 60_000 })
    assert.equal(r.stderr, "")
    assert.match(r.stdout, /^# 제목\n\n본문입니다\./)
  })

  it("나. 변환 -o 도 없는 폴더를 만든다", () => {
    const r = run([p("a.hwpx"), "-o", p("새 폴더", "아래", "a.md"), "--silent"])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(readFileSync(p("새 폴더", "아래", "a.md"), "utf8"), /본문입니다/)
  })

  it("다. 폴더를 결과 이름으로 주면 그렇게 알리고, 없는 파일은 이름으로 알린다", () => {
    mkdirSync(p("out"))
    const r = run([p("a.hwpx"), "-o", p("out"), "--silent"])
    assert.equal(r.status, 1)
    assert.match(JSON.parse(r.stdout).error, WINDOWS ? /out$/ : /폴더입니다.*: out$/)
    const patch = run(["patch", p("a.hwpx"), p("없는 편집본.md"), "-o", p("b.hwpx")])
    assert.equal(patch.status, 1)
    assert.match(patch.stderr, /찾을 수 없습니다: 없는 편집본\.md/)
    assert.ok(!patch.stderr.includes(dir), "폴더 경로는 넣지 않는다")
  })

  it("다. 권한 없는 입력은 권한 문제로 알린다", { skip: NO_PERMS }, () => {
    writeFileSync(p("secret.hwpx"), readFileSync(p("a.hwpx")))
    chmodSync(p("secret.hwpx"), 0)
    const r = run([p("secret.hwpx"), "--silent"])
    assert.equal(r.status, 1)
    assert.match(JSON.parse(r.stdout).error, /권한이 없습니다/)
  })

  it("다. 파일 시스템 오류 코드별 안내, 코드 없는 오류는 종전 문구", () => {
    for (const code of ["EACCES", "EPERM", "EBUSY", "EISDIR", "ENOSPC", "EROFS"]) {
      const err = Object.assign(new Error(`${code}: x, open '/secret/path'`), { code })
      assert.equal(sanitizeError(err), fsErrorHint(err))
      assert.ok(!sanitizeError(err).includes("/secret"))
      assert.doesNotMatch(sanitizeError(err), /문서 처리 중 오류/)
    }
    assert.equal(sanitizeError(new Error("EACCES: permission denied")), "문서 처리 중 오류가 발생했습니다")
    assert.equal(fsErrorHint(Object.assign(new Error("x"), { code: "constructor" })), undefined)
  })
})
