/** 결과 파일 쓰기 공용: CLI 명령·watch (MCP 쓰기 도구는 mcp/shared.ts writeOutputFile) */

import { randomBytes } from "node:crypto"
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { detectImageMime } from "../hwp5/images.js"
import type { ImageFormat } from "../image/format.js"
import type { ExtractedImage } from "../types.js"

/**
 * 결과 파일 쓰기: 같은 폴더의 임시 파일에 먼저 다 쓴다. 종전 제자리 쓰기는 디스크가 차면 앞서 만든 결과까지 0바이트로 만들고 빈 파일·반쪽 파일을 남겼다.
 * 새 결과는 임시 파일의 이름을 바꾼다. 있던 결과는 쓸 자리가 있는 것을 확인했으니 내용만 제자리에 쓴다: 이름을 바꿔 끼우면 다른 파일이 되어 맥의 확장 속성(태그 등)·ACL 과
 * 소유자가 사라지고 하드 링크인 다른 이름은 옛 내용으로 남는다. 제자리 쓰기가 막히면(그 사이 디스크가 참) 다 써 둔 임시 파일로 바꿔 끼운다. 링크는 가리키는 파일에 쓴다.
 * 임시 파일을 쓸 수 없는 자리(/dev/stdout·FIFO, 새 파일을 못 만드는 폴더, 백신이 임시 파일을 잡은 윈도우)는 종전처럼 바로 쓰되, 디스크가 찬 때는 있던 결과를
 * 지키고 실패한다
 */
export function writeResult(path: string, data: string | Uint8Array): void {
  const old = statSync(path, { throwIfNoEntry: false })
  if (old ? !old.isFile() : lstatSync(path, { throwIfNoEntry: false })) return writeFileSync(path, data)
  const target = old ? realpathSync(path) : path
  if (old) accessSync(target, constants.W_OK) // 읽기 전용 결과는 이름 바꾸기로도 덮지 않는다
  const temp = join(dirname(target), `.kordoc-${randomBytes(8).toString("hex")}.tmp`)
  const drop = (): void => { try { rmSync(temp, { force: true }) } catch { /* 백신이 잡고 있는 임시 파일: 결과 쓰기가 먼저다 */ } }
  try {
    writeFileSync(temp, data, { flag: "wx", mode: old ? 0o600 : 0o666 })
    if (old) try { writeFileSync(target, data); return drop() } catch { chmodSync(temp, old.mode & 0o777) }
    renameSync(temp, target)
  } catch (err) {
    drop()
    const { code } = err as NodeJS.ErrnoException
    if (code !== "ENOSPC" && code !== "EDQUOT" && code !== "EFBIG") return writeFileSync(target, data)
    throw Object.assign(err as Error, { path }) // 임시 이름이 아니라 결과 이름으로 알린다
  }
}

/** 링크에 쓰는 images/<문서 이름>/ 폴더 */
const savedFolder = (docStem: string): string => "images/" + docStem
  .replace(/[\s"#%&<>?[\]\\`|\x00-\x1f\x7f]/g, encodeURIComponent)
  .replace(/\(/g, "%28").replace(/\)/g, "%29") + "/"

/** 저장한 그림을 가리키는 링크: 마크다운 옆 images/<문서 이름>/ 아래. <img src> 는 병합·중첩 표 칸(table/builder.ts)의 그림이다 */
export function linkSavedImages(markdown: string, docStem: string): string {
  return markdown.replace(/(!\[image\]\(|<img\b[^<>]*\bsrc=")image_/g, (_match, prefix: string) => `${prefix}${savedFolder(docStem)}image_`)
}

/** 그림 참조의 주소 앞부분과 주소: ![..](주소), 병합 칸의 <img src="주소"> */
const IMAGE_REF = /(!\[[^[\]\n]*\]\(|<img\s[^<>]*?\bsrc=")([^\s()"]+)/g

/**
 * linkSavedImages 의 역(patch 입구). patch 는 "image_001.png" 인 원본 추출과 견주므로, "kordoc 원본.hwpx -o 편집.md" 로 뽑은 편집본은 글을 하나도
 * 고치지 않아도 그림마다 "이미지 변경은 미지원" 으로 건너뛰고 대체본까지 만들었다. 편집본·원본 이름(docStems)으로 저장한 폴더의 그림이 원본 추출과 같은
 * 차례·같은 번호일 때만 폴더를 뗀다. 자리를 바꾼 그림까지 떼면 원본의 다른 그림과 이름이 같아져, 붙어 있는 두 그림을 서로 바꾼 편집이 추가·삭제로 짝지어졌다.
 * 다른 문서에서 뽑은 images/다른문서/image_001.png 와 사람이 적은 맨 image_001.png(./ 를 붙인다)는 바꿔 넣은 그림이다. 제자리인 그림에 맨 이름이 더
 * 많으면 표준 출력으로 뽑은 편집본(맨 이름이 원본 그림)이라 건드리지 않는다. written 은 폴더를 뗀 그림마다 적혀 있던 주소: 그림을 지우고 남은 자리에
 * 그 그림을 넣은 편집이면 patch 가 뗀 이름으로 새 그림을 찾는데, 편집본 옆의 같은 이름은 다른 그림이다.
 * 뽑은 파일을 두고 다른 이름에 고쳐 쓴 편집본은 폴더 이름으로 알 수 없다. 폴더의 그림(load)이 모두 원본의 같은 이름 그림과 바이트까지 같으면 이 문서를
 * 저장한 폴더로 본다. --image-format 으로 뽑은 폴더는 바이트가 달라, 원본도 그 형식으로 뽑아 견준다
 */
export async function unlinkSavedImages(
  markdown: string, docStems: string[],
  original: (images: boolean, imageFormat?: ImageFormat) => Promise<{ markdown: string; images?: ExtractedImage[] }>, load: (url: string) => Promise<Uint8Array | undefined>,
): Promise<{ markdown: string; written: Map<string, string> }> {
  const written = new Map<string, string>()
  // 맥은 같은 파일 이름을 NFC·NFD 어느 쪽으로도 준다
  const folders = docStems.flatMap(s => [s, s.normalize("NFC"), s.normalize("NFD")]).map(savedFolder)
  const savedIn = (url: string): string | undefined => folders.find(f => url.startsWith(`${f}image_`))
  const urls = (md: string): string[] => Array.from(md.matchAll(IMAGE_REF), m => m[2])
  const stemOf = (url: string): string => url.slice(url.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "")
  const edited = urls(markdown)
  const others = new Set(edited.flatMap(url => (savedIn(url) ? [] : /^images\/[^/]+\/(?=image_)/.exec(url) ?? [])))
  if (!edited.some(savedIn) && !others.size) return { markdown, written }
  const extracted = await original(others.size > 0)
  const sameAs = async (images: ExtractedImage[] | undefined, saved: Set<string>): Promise<boolean> => {
    for (const url of saved) {
      const image = images?.find(i => url.endsWith(`/${i.filename}`)), data = image && await load(url)
      if (!data || Buffer.compare(data, image.data) !== 0) return false
    }
    return true
  }
  const converted: Partial<Record<ImageFormat, ExtractedImage[]>> = {}
  for (const folder of others) {
    const saved = new Set(edited.filter(u => u.startsWith(folder)))
    const format = Array.from(saved, u => /\.(png|webp)$/.exec(u)?.[1] as ImageFormat | undefined).find(Boolean)
    if (await sameAs(extracted.images, saved) || format && await sameAs(converted[format] ??= (await original(true, format)).images, saved)) folders.push(folder)
  }
  const source = urls(extracted.markdown).map(stemOf), isBare = (url: string): boolean => url.startsWith("image_")
  /** 원본 추출과 같은 차례·같은 번호인 그림들. 그림을 더하거나 지워 수가 다르면 앞에서 짝지은 그림 뒤의 같은 번호와 짝짓는다 */
  const inPlace = (picked: (url: string) => unknown): Set<number> => {
    const found = new Set<number>()
    let last = -1
    edited.forEach((url, k) => {
      if (!picked(url)) return
      const at = edited.length !== source.length ? source.indexOf(stemOf(url), last + 1) : source[k] === stemOf(url) ? k : -1
      if (at >= 0) { found.add(k); last = at }
    })
    return found
  }
  const saved = inPlace(savedIn)
  if (!saved.size || saved.size < inPlace(isBare).size) return { markdown, written }
  // 그림을 더하거나 지우면서 저장한 그림을 다른 자리에도 쓴 편집은 무엇이 제자리인지 알 수 없다
  if (edited.length !== source.length && saved.size < edited.filter(savedIn).length) return { markdown, written }
  // 저장한 파일을 같은 이름의 새 그림으로 덮어쓴 편집은 폴더를 떼면 바뀐 것이 없다며 성공으로 끝난다. 저장할 때 manifest.json 에 적은 크기와 다른 그림은 그대로
  // 두어 건너뛰었다고 알린다. 원본의 그림과 바이트로 견주지 않는 것은 PNG 로 바꿔 저장한 그림이 Node·sharp 판마다 다를 수 있어서다
  for (const folder of new Set(Array.from(saved, k => savedIn(edited[k])!))) {
    const sizes = await load(`${folder}manifest.json`).then(list => new Map((JSON.parse(Buffer.from(list!).toString()) as { name: string; bytes: number }[])
      .map(({ name, bytes }) => [folder + name, bytes]))).catch(() => undefined) // 목록이 없으면 견주지 않는다
    if (sizes?.size) for (const k of saved) {
      // 목록에 없는 이름은 확장자가 다른 새 그림이다(뽑은 image_001.png 자리에 둔 image_001.jpg)
      const size = sizes.get(edited[k]), data = size === undefined ? undefined : await load(edited[k])
      if (size === undefined || data && data.length !== size) saved.delete(k)
    }
  }
  let k = 0
  const unlinked = markdown.replace(IMAGE_REF, (all, lead: string, url: string) => {
    if (!saved.has(k++)) return isBare(url) ? `${lead}./${url}` : all
    written.set(stemOf(url), url)
    return lead + url.slice(savedIn(url)!.length)
  })
  return { markdown: unlinked, written }
}

/** dir/images/<문서 이름>/ 에 그림과 manifest.json 을 쓰고 그 폴더를 돌려준다 */
export function saveImageFiles(dir: string, docStem: string, images: ExtractedImage[]): string {
  const imgDir = resolve(dir, "images", docStem)
  mkdirSync(imgDir, { recursive: true })
  for (const img of images) writeResult(resolve(imgDir, img.filename), img.data)
  // 소비자가 확장자·매직바이트 추측 없이 형식 분기(#70). mimeType 은 매직바이트로 잰 값이 먼저다: 확장자에서 온 선언값은 실데이터와 어긋날 수 있다
  const manifest = images.map(img => ({
    name: img.filename,
    mimeType: detectImageMime(img.data) ?? img.mimeType,
    bytes: img.data.length,
    ...(img.source ? { source: img.source } : {}),
  }))
  writeResult(resolve(imgDir, "manifest.json"), JSON.stringify(manifest, null, 2))
  return imgDir
}
