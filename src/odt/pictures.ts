/** ODT 그림: 그림 프레임(draw:frame)의 draw:image 가 가리키는 패키지 안 그림·office:binary-data 그림과 그림 설명(imageAlt) */
import type JSZip from "jszip"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { detectImageMime } from "../hwp5/images.js"
import { cleanImageAlt } from "../shared/image-alt.js"
import { pushCapped } from "../shared/warning-cap.js"
import type { ExtractedImage, ParseWarning } from "../types.js"
import { isScriptedSvg, partExtension } from "../utils.js"
import { child, DRAW, literal, packagePath, SVG, XLINK } from "./common.js"
import { nameTable } from "../shared/name-table.js"

/** 그림 확장자 → MIME (DOCX 그림 표와 같은 형식에 WebP) */
export const IMAGE_MIME_BY_EXT: Record<string, string> = nameTable({
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", wmf: "image/wmf", emf: "image/emf",
  tif: "image/tiff", tiff: "image/tiff", svg: "image/svg+xml", webp: "image/webp",
})
/** manifest:media-type → MIME. 확장자 없는 그림 파트를 형식으로 가린다 */
const IMAGE_MIME_BY_TYPE: Record<string, string> = nameTable({
  "image/png": "image/png", "image/jpeg": "image/jpeg", "image/gif": "image/gif", "image/bmp": "image/bmp",
  "image/wmf": "image/wmf", "image/x-wmf": "image/wmf", "image/emf": "image/emf", "image/x-emf": "image/emf",
  "image/tiff": "image/tiff", "image/svg+xml": "image/svg+xml", "image/webp": "image/webp",
})
const EXT_BY_MIME: Record<string, string> = nameTable({
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/bmp": "bmp", "image/wmf": "wmf", "image/emf": "emf",
  "image/tiff": "tif", "image/svg+xml": "svg", "image/webp": "webp",
})

/** 미리 푼 그림 파트. error 가 있으면 쓸 수 없는 파트(없음·그림 아님·풀기 실패)이고 그 까닭이다 */
export interface OdtPicture { mimeType: string; ext: string; data?: Uint8Array; error?: string }

/**
 * 본문의 draw:image 가 가리키는 패키지 안 그림을 경로마다 한 번씩 푼다. 읽는 쪽(OdtReader)이 동기라 미리 풀어 두고,
 * 번호는 읽는 쪽이 실제로 고른 차례대로 매긴다(OdtImages). readBytes 가 false(images: false)면 바이트는 풀지 않고
 * 확장자·manifest 형식으로만 그림인지 가린다
 */
export async function loadPictures(zip: JSZip, text: Element, mediaTypes: Map<string, string>, readBytes: boolean): Promise<Map<string, OdtPicture>> {
  const pictures = new Map<string, OdtPicture>()
  const refs = text.getElementsByTagNameNS(DRAW, "image")
  for (let i = 0; i < refs.length; i++) {
    const path = packagePath(refs[i].getAttributeNS(XLINK, "href") ?? "")
    if (!path || pictures.has(path)) continue
    const file = zip.file(path)
    if (!file) {
      pictures.set(path, { mimeType: "", ext: "", error: "패키지에 파트가 없음" })
      continue
    }
    const pathExt = partExtension(path)
    let mimeType: string | undefined = IMAGE_MIME_BY_EXT[pathExt] ?? IMAGE_MIME_BY_TYPE[mediaTypes.get(path) ?? ""]
    let data: Uint8Array | undefined
    // 확장자·manifest 로 형식을 모르면 images: false 여도 바이트로 가린다: 자리 표시(번호·확장자)가 images: true 와 같아야 한다
    if (readBytes || !mimeType) {
      try {
        data = await readZipEntry(file, "uint8array")
      } catch (err) {
        pictures.set(path, { mimeType: "", ext: "", error: `풀기 실패: ${err instanceof Error ? err.message : String(err)}` })
        continue
      }
      mimeType ??= detectImageMime(data) ?? undefined
    }
    pictures.set(path, toPicture(mimeType, pathExt, data, readBytes))
  }
  return pictures
}

/** 가린 형식·바이트 → 그림. keep 이 false(images: false)면 바이트는 담지 않는다 (XLSX 그림도 쓴다) */
export function toPicture(mimeType: string | undefined, pathExt: string, data: Uint8Array | undefined, keep: boolean): OdtPicture {
  // 그림이 아닌 파트: LibreOffice 가 개체(차트 등) 미리보기로 넣는 ObjectReplacements 의 메타파일 등
  if (!mimeType) return { mimeType: "", ext: "", error: "그림 형식을 알 수 없음" }
  const ext = IMAGE_MIME_BY_EXT[pathExt] === mimeType ? pathExt : EXT_BY_MIME[mimeType] ?? "bin"
  // 스크립트·이벤트 속성이 든 SVG 는 그림으로 내지 않는다(DOCX·HWPX 와 같다): 이름도 .bin
  if (data && mimeType === "image/svg+xml" && isScriptedSvg(data)) return { mimeType: "application/octet-stream", ext: "bin", data: keep ? data : undefined }
  return { mimeType, ext, data: keep ? data : undefined }
}

/**
 * 그림 프레임의 설명(imageAlt). ODF 의 svg:desc 는 접근성용 설명 글, svg:title 은 짧은 이름이다(둘 다 프레임의 자식).
 * 설명을 먼저, 없으면 제목을 쓴다. 다른 형식과 같이 cleanImageAlt 로 경로·파일 이름·자동 이름을 뺀다
 */
export function frameAlt(frame: Element): string | null {
  for (const local of ["desc", "title"]) {
    const alt = cleanImageAlt(child(frame, SVG, local)?.textContent)
    // 리터럴 $·첨자 태그 모양 글자는 본문 글처럼(DOCX·PPTX 그림 설명과 같다)
    if (alt) return literal(alt)
  }
  return null
}

/** 읽는 쪽이 고른 그림에 파일 이름(image_001.png)을 매기고 결과 images 를 모은다. 쓸 수 없는 그림은 번호를 차지하지 않는다 */
export class OdtImages {
  readonly images: ExtractedImage[] = []
  private readonly names = new Map<string, string>()
  private readonly warned = new Set<string>()
  private count = 0

  constructor(private readonly pictures: Map<string, OdtPicture>, private readonly warnings: ParseWarning[], private readonly readBytes: boolean) {}

  /** 파트(key)마다 한 번, 같은 사유(why)는 문서마다 처음 몇 건 뒤 한 줄로(없는 파트 수만큼 경고가 쏟아졌다) */
  private warn(key: string, why: string, message: string): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    pushCapped(this.warnings, "ODT 그림", why, { code: "SKIPPED_IMAGE", message })
  }

  private assign(picture: OdtPicture, source: string): string {
    const filename = `image_${String(++this.count).padStart(3, "0")}.${picture.ext}`
    if (picture.data) this.images.push({ filename, data: picture.data, mimeType: picture.mimeType, source })
    return filename
  }

  /**
   * 패키지 파트 대신 draw:image 가 품은 office:binary-data(base64, ODF 1.3 §10.4.4)의 파일 이름. 그림마다 따로 번호를 매긴다.
   * 글은 이미 content.xml 안에 있어 images: false 여도 풀어서 형식을 가린다
   */
  embedded(binary: Element): string | undefined {
    const data = new Uint8Array(Buffer.from((binary.textContent ?? "").replace(/\s+/g, ""), "base64"))
    const picture = toPicture(data.length ? detectImageMime(data) ?? undefined : undefined, "", data, this.readBytes)
    if (picture.error !== undefined) {
      this.warn("office:binary-data", picture.error, `ODT 그림을 읽지 못함 (office:binary-data): ${picture.error}`)
      return undefined
    }
    return this.assign(picture, "office:binary-data")
  }

  /** href 가 가리키는 그림의 파일 이름. 쓸 수 없으면 경고를 한 번 남기고 undefined (프레임은 다음 대체 표현을 읽는다) */
  name(href: string): string | undefined {
    const path = packagePath(href)
    const picture = path === undefined ? undefined : this.pictures.get(path)
    if (!path || !picture || picture.error !== undefined) {
      const why = path ? picture?.error ?? "패키지에 파트가 없음" : "패키지 밖 그림(링크)은 읽지 않음"
      this.warn(path ?? href, why, `ODT 그림을 읽지 못함 (${path ?? "링크"}): ${why}`)
      return undefined
    }
    const known = this.names.get(path)
    if (known) return known
    const filename = this.assign(picture, path)
    this.names.set(path, filename)
    return filename
  }
}
