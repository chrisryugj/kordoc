// 101차: "kordoc 원본.hwpx -o 편집.md" 는 그림 링크를 저장 폴더(images/편집/image_001.png)로 바꾸는데 patch 는 원본의 "image_001.png" 와 다르다고 보아,
// 한 글자도 고치지 않은 편집본도 그림마다 건너뛰고(exit 2) 대체본을 만들었다. 실문서 HWPX 15건 가운데 그림이 있는 14건이 모두 그랬다
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markdownToHwpx, parse } from "../src/index.js"
import { encodePng } from "../src/image/transcode.js"
import { linkSavedImages, unlinkSavedImages } from "../src/shared/write-result.js"

/** 색만 다른 1×1 그림. 바이트 수는 모두 같다 */
const png = (n: number) => Buffer.from(encodePng(1, 1, new Uint8Array([n * 25, 0, 0, 255])))

test("unlinkSavedImages: 원본과 같은 차례·같은 번호인 저장 그림의 폴더만 뗀다", async () => {
  const md = '![image](image_001.png)\n\n<table><tr><td><img src="image_002.jpg" alt="image"></td></tr></table>\n\n![image](image_003.png)'
  const unlink = async (text: string, stems: string[], original = md) => (await unlinkSavedImages(text, stems, async () => ({ markdown: original }), async () => undefined)).markdown
  for (const stem of ["편집", "내 문서 (1)", "50% #1", "a.b+c$&"]) {
    const linked = linkSavedImages(md, stem)
    assert.notEqual(linked, md)
    assert.equal(await unlink(linked, ["다른 이름", stem]), md, stem)
  }
  const linked = linkSavedImages(md, "편집"), own = (n: number) => `images/편집/image_00${n}.png`
  assert.equal(await unlink(linkSavedImages(md, "편집".normalize("NFD")), ["편집"]), md, "자모가 갈라진 이름")
  // 바꾼 그림은 적힌 경로 그대로, 맨 이름은 ./ 를 붙여 원본 그림과 가른다
  for (const url of ["images/B/image_001.png", "images/편집/새그림.png", own(2), own(3)]) assert.equal(await unlink(linked.replace(own(1), url), ["편집"]), md.replace("image_001.png", url))
  assert.equal(await unlink(linked.replace(own(1), "image_001.png"), ["편집"]), md.replace("image_001.png", "./image_001.png"))
  assert.equal(await unlink(linked.replace(own(1), "@").replace(own(3), own(1)).replace("@", own(3)), ["편집"]), md.replace("image_001.png", own(3)).replace("(image_003.png", `(${own(1)}`), "서로 바꾼 그림")
  assert.equal(await unlink(linked.replace(`![image](${own(1)})\n\n`, ""), ["편집"]), md.replace("![image](image_001.png)\n\n", ""), "그림을 지운 편집본")
  for (const text of [linked.replace(own(1), own(2)), linked.replace(own(1), "@").replace(own(3), own(1)).replace("@", own(3))].map(t => `${t}\n\n![image](images/B/image_009.png)`)) assert.equal(await unlink(text, ["편집"]), text, "그림을 더하면서 자리도 바꾼 편집본은 그대로")
  assert.equal(await unlink(linked, ["편집"], ""), linked, "원본을 읽지 못하면 그대로")
  // 표준 출력으로 뽑은 편집본의 맨 이름은 원본 그림이다. 저장한 그림을 바꿔 넣거나 더해도 건드리지 않는다. 제자리인 그림이 없는 편집본(마지막)도 그대로 둔다
  const moved = md.replace("image_001.png", own(2)).replace("image_002.jpg", own(3)).replace("(image_003.png", "(image_001.png")
  for (const text of [md.replace("image_001.png", own(2)), md.replace("image_003.png", own(1)), `${md}\n\n![image](${own(2)})`, moved]) assert.equal(await unlink(text, ["편집"]), text)
  for (const text of [md, "본문의 images/편집/image_001.png 글자"]) assert.equal((await unlinkSavedImages(text, ["편집"], () => assert.fail("원본을 읽을 일이 없다"), async () => undefined)).markdown, text)
})

test("unlinkSavedImages: 이름이 다른 폴더는 그림이 모두 원본의 같은 번호와 같을 때만 이 문서를 저장한 폴더로 본다", async () => {
  const md = '![image](image_001.png)\n\n<table><tr><td><img src="image_002.png" alt="image"></td></tr></table>', linked = linkSavedImages(md, "뽑은 글")
  const images = [1, 2].map(n => ({ filename: `image_00${n}.png`, data: new Uint8Array(png(n)), mimeType: "image/png" })), url = (n: number) => `images/뽑은%20글/image_00${n}.png`
  const unlink = async (text: string, files: Record<string, Buffer>) => (await unlinkSavedImages(text, ["고친 글", "원본"], async () => ({ markdown: md, images }), async u => files[u])).markdown
  assert.equal(await unlink(linked, { [url(1)]: png(1), [url(2)]: png(2) }), md)
  for (const files of [{ [url(1)]: png(1), [url(2)]: png(9) }, { [url(1)]: png(1) }, {}]) assert.equal(await unlink(linked, files), linked, "한 장이라도 다르거나 읽지 못하면 그대로")
})

test("unlinkSavedImages: 저장한 뒤 새 그림으로 덮어쓴 그림은 크기가 같아도, manifest.json 이 없어도 그대로 둔다", async () => {
  const md = "![image](image_001.png)\n\n![image](image_002.png)", folder = "images/편집/", images = [1, 2].map(n => ({ filename: `image_00${n}.png`, data: new Uint8Array(png(n)), mimeType: "image/png" }))
  const list = Buffer.from(JSON.stringify([1, 2].map(n => ({ name: `image_00${n}.png`, bytes: png(n).length }))))
  const unlink = async (files: Record<string, Buffer>, name = "image_002.png") =>
    (await unlinkSavedImages(linkSavedImages(md, "편집").replace("image_002.png", name), ["편집"], async () => ({ markdown: md, images }), async u => files[u.replace(folder, "")])).markdown
  const kept = (name: string) => md.replace("image_002.png", folder + name), first = { "image_001.png": png(1) }
  assert.equal(png(9).length, png(2).length)
  for (const manifest of [{ "manifest.json": list }, {}] as Record<string, Buffer>[]) {
    assert.equal(await unlink({ ...first, "image_002.png": png(2), ...manifest }), md)
    assert.equal(await unlink({ ...first, "image_002.png": png(9), ...manifest }), kept("image_002.png"))
    assert.equal(await unlink({ ...first, "image_002.jpg": png(9), ...manifest }, "image_002.jpg"), kept("image_002.jpg"), "그 자리에 둔 확장자가 다른 새 그림")
    assert.equal(await unlink({ ...first, ...manifest }), md, "파일을 지우거나 옮겼으면 원본 그림이다")
  }
  assert.equal(await unlink({ ...first, "manifest.json": list }, "image_002.jpg"), kept("image_002.jpg"), "저장한 적 없는 이름인데 파일도 없으면 patch 가 읽지 못했다고 알린다")
})

test("CLI: -o 로 뽑아 글만 고친 편집본은 그대로 반영되고, 바꿔 넣은 그림은 적힌 경로의 그림이 들어간다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r101-saved-"))
  const p = (n: string) => join(dir, n)
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { encoding: "utf8", timeout: 60_000 })
  const make = async (name: string, ...n: number[]) => writeFileSync(p(name), Buffer.from(await markdownToHwpx(
    "# 제목\n\n첫 문단\n\n![image](0.png)\n\n![image](1.png)\n\n가운데 문단\n\n![image](2.png)\n\n끝 문단", { images: Object.fromEntries(n.map((x, i) => [`${i}.png`, new Uint8Array(png(x))])) })))
  try {
    await make("원본.hwpx", 1, 2, 3)
    await make("다른.hwpx", 4, 5, 6)
    assert.equal(run(p("원본.hwpx"), "--keep-layout-tables", "-o", p("내 편집 (1).md"), "--silent").status, 0)
    assert.equal(run(p("다른.hwpx"), "-d", dir, "--silent").status, 0)
    for (const [n, x] of [[1, 7], [2, 8]]) writeFileSync(p(`image_00${n}.png`), png(x))
    const md = readFileSync(p("내 편집 (1).md"), "utf8"), own = (n: number) => `images/내%20편집%20%281%29/image_00${n}.png`
    const patch = async (text: string, name = "내 편집 (1).md", ...options: string[]) => {
      writeFileSync(p(name), text)
      rmSync(p("결과.rewrite.hwpx"), { force: true })
      const r = run("patch", p("원본.hwpx"), p(name), "-o", p("결과.hwpx"), "--json", "--silent", ...options), report = JSON.parse(r.stdout)
      const again = await parse(readFileSync(p("결과.hwpx")))
      assert.ok(again.success)
      return { status: r.status, applied: report.applied, skipped: report.skipped.length, rewrite: existsSync(p("결과.rewrite.hwpx")), images: again.images!.map(i => [1, 2, 3, 4, 5, 6, 7, 8].find(n => png(n).equals(Buffer.from(i.data)))) }
    }
    const done = (applied: number, ...images: number[]) => ({ status: 0, applied, skipped: 0, rewrite: false, images })
    assert.deepEqual(await patch(md.replace("끝 문단", "끝 문단 고침")), done(1, 1, 2, 3))
    assert.deepEqual(await patch(md.replace(own(1), "images/다른/image_002.png")), done(1, 5, 2, 3), "다른 문서에서 뽑은 그림")
    assert.deepEqual(await patch(md.replace(own(1), "image_002.png")), done(1, 8, 2, 3), "편집본 옆에 둔 새 그림")
    assert.deepEqual(await patch(md.replace(own(1), "@").replace(own(2), own(1)).replace("@", own(2))), done(2, 2, 1, 3), "붙어 있는 두 그림을 서로 바꿈")
    // 뽑은 파일을 두고 다른 이름에 고쳐 쓴 편집본
    assert.deepEqual(await patch(md.replace("끝 문단", "끝 문단 고침"), "고친 글.md"), done(1, 1, 2, 3))
    assert.deepEqual(await patch(md.replace(own(1), "images/다른/image_002.png").replace(own(3), own(2)), "고친 글.md"), done(2, 5, 2, 2))
    mkdirSync(p("새 폴더"))
    writeFileSync(p("새 폴더/새.png"), png(7))
    assert.deepEqual(await patch(md.replace(own(1), "새.png"), "고친 글.md", "--image-dir", p("새 폴더")), done(1, 7, 2, 3), "새 그림 폴더를 따로 줘도 저장한 그림은 편집본 옆에서 찾는다")
    assert.deepEqual(await patch(md.replace("끝 문단", "끝 문단 고침"), "새 폴더/고친 글.md", "--image-dir", dir), done(1, 1, 2, 3), "다른 폴더에 고쳐 쓰고 뽑은 폴더를 줌")
    const bare = md.replaceAll(own(1).replace("image_001.png", ""), "")
    assert.deepEqual(await patch(bare.replace("image_001.png", own(2)).replace("끝 문단", "끝 문단 고침")), done(2, 2, 2, 3), "표준 출력으로 뽑은 편집본에 저장한 그림을 바꿔 넣음")
    // 둘째 그림을 지우고 셋째 자리에 넣은 편집: 옆에 둔 같은 이름의 새 그림이 아니라 저장한 그림이 들어간다(지우기는 제자리 미지원이라 대체본이 나온다)
    assert.deepEqual(await patch(md.replace(`![image](${own(2)})\n\n`, "").replace(own(3), own(2))), { status: 2, applied: 1, skipped: 1, rewrite: true, images: [1, 2, 2] })
    const other = await patch(md.replaceAll("images/내%20편집%20%281%29/", "images/다른/"), "고친 글.md")
    assert.deepEqual([other.status, other.applied, other.skipped], [2, 0, 3], "모두 다른 문서의 그림이면 바뀐 그림이다")
    // 저장한 그림 파일을 크기까지 같은 새 그림으로 덮어쓴 편집: 그 그림만 건너뛰었다고 알린다
    writeFileSync(p("images/내 편집 (1)/image_002.png"), png(8))
    const over = await patch(md.replace("끝 문단", "끝 문단 고침"))
    assert.deepEqual([over.status, over.applied, over.skipped], [2, 1, 1])
    writeFileSync(p("images/내 편집 (1)/image_002.png"), png(2))
    // 번호까지 같은 새 그림은 종전처럼 건너뛰었다고 알린다(말없이 성공으로 끝나지 않는다)
    for (const url of ["images/다른/image_001.png", "image_001.png"]) {
      const { status, applied, skipped } = await patch(md.replace(own(1), url))
      assert.deepEqual([status, applied, skipped], [2, 0, 1], url)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
