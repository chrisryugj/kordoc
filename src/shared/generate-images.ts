/** CLI/MCP image references share Unicode handling and filesystem confinement. */
import { constants } from "fs"
import { open, realpath } from "fs/promises"
import { isAbsolute, relative, resolve, sep } from "path"
import { inlineReferenceLinks } from "../hwpx/md-link-refs.js"
import { imageRefUrls } from "./image-ref.js"

/** 그림 한 장·전체 읽기 상한 — 문서가 가리키는 폴더 안 큰 파일을 통째 메모리에 올리지 않는다 */
const MAX_IMAGE_BYTES = 50 * 1024 * 1024
const MAX_TOTAL_IMAGE_BYTES = 256 * 1024 * 1024

function isChild(directory: string, target: string): boolean {
  const rel = relative(directory, target)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** 파일 이름이 아닌 주소(https: · data: …). 윈도우 드라이브 문자는 아니다 */
const isRemote = (url: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[a-z]:[\\/]/i.test(url)

/** 그림 폴더(option)를 주지 않은 생성에서 빠지는 그림 안내. 종전엔 그림 자리가 "image" 글자나 빈 그림으로 남는데 아무 말이 없었다 */
export function missingImageDirWarning(markdown: string, option: string): string | undefined {
  const files = [...new Set(imageRefUrls(inlineReferenceLinks(markdown)))].filter(url => !isRemote(url) && /\.(?:png|jpe?g|gif|bmp|emf|wmf|webp|tiff?|svg)$/i.test(url))
  return files.length ? `그림 ${files.length}개를 넣지 않았습니다(${files[0]}${files.length > 1 ? " …" : ""}). 넣으려면 ${option} 에 그 경로가 시작하는 폴더를 주세요` : undefined
}

export async function loadGenerationImages(
  markdown: string,
  imageDir: string,
  assertPath?: (path: string) => void,
): Promise<{ images: Record<string, Uint8Array>; warnings: string[] }> {
  const directory = await realpath(resolve(imageDir))
  assertPath?.(directory)
  const images: Record<string, Uint8Array> = Object.create(null)
  const warnings: string[] = []
  const seen = new Set<string>()
  let total = 0
  for (const url of imageRefUrls(inlineReferenceLinks(markdown))) {
    // Remote URLs are not fetched; inline data is handled by the generator.
    if (seen.has(url) || isRemote(url)) continue
    seen.add(url)
    let name = url
    try { name = decodeURIComponent(url) } catch { /* Keep literal malformed percent sequences. */ }
    const candidate = resolve(directory, name)
    const skip = (reason: string) => warnings.push(`이미지 건너뜀: ${url} (${reason})`)
    if (isAbsolute(name) || name.includes("\\") || name.includes("\0") || /^[a-z][a-z0-9+.-]*:/i.test(name) || !isChild(directory, candidate)) {
      skip("이미지 폴더 밖")
      continue
    }
    try {
      // Check the file, not just its directory: leaf and ancestor symlinks can escape.
      const target = await realpath(candidate)
      if (!isChild(directory, target)) {
        skip("이미지 폴더 밖")
        continue
      }
      assertPath?.(target)
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const st = await file.stat()
        if (!st.isFile()) {
          skip("일반 파일 아님")
          continue
        }
        if (st.size > MAX_IMAGE_BYTES || total + st.size > MAX_TOTAL_IMAGE_BYTES) {
          skip("파일이 너무 큼")
          continue
        }
        total += st.size
        images[url] = new Uint8Array(await file.readFile())
      } finally {
        await file.close()
      }
    } catch (err) {
      skip((err as NodeJS.ErrnoException)?.code === "ENOENT" ? "파일 없음" : "파일 접근 불가")
    }
  }
  return { images, warnings }
}

/**
 * patch 그림 교체용 읽기 함수 (#271): 경로 하나씩, loadGenerationImages 와 같은 폴더 안·실경로·크기 검사로 읽는다.
 * 바뀐 그림만 읽도록 패처가 부른다(편집본의 그림 줄 전부를 미리 읽지 않음).
 * 패처는 편집본의 image_002.png 를 원본 추출의 이름(원본 그림이 BMP 면 image_002.bmp)으로 맞춘 뒤 부른다(alignImageNames). 종전엔 그 이름의 파일만
 * 찾아, 다른 문서에서 뽑은 그림으로 바꾸면 "새 그림 파일을 읽지 못함" 으로 건너뛰었다. 편집본에 적힌 이름의 파일을 먼저 읽는다
 */
export function patchImageLoader(markdown: string, imageDir: string, assertPath?: (path: string) => void): (url: string) => Promise<Uint8Array | undefined> {
  const stem = (url: string): string => url.replace(/\.\w+$/, "")
  const refs = imageRefUrls(markdown)
  return async (url) => {
    const written = new Set(refs.filter(ref => stem(ref) === stem(url)))
    for (const name of written.size === 1 ? [...written, url] : [url]) {
      const data = (await loadGenerationImages(`![](${name})`, imageDir, assertPath)).images[name]
      if (data) return data
    }
  }
}
