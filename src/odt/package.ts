/** ODT 패키지 열기와 meta.xml 읽기 (parser.ts 에서 나눔) */

import JSZip from "jszip"
import { ODT_MIME_TYPE, readZipMimeType } from "../detect.js"
import { elementChildren } from "../shared/xml.js"
import type { DocumentMetadata } from "../types.js"
import { KordocError, precheckZipSize, unzipLimitBytes } from "../utils.js"
import { child, NS, OdtCorruptError, OFFICE, readXml } from "./common.js"

const META = NS + "meta:1.0"
const MANIFEST = NS + "manifest:1.0"
export const DC = "http://purl.org/dc/elements/1.1/"

const MAX_DECOMPRESS_SIZE = unzipLimitBytes(100 * 1024 * 1024)
const MAX_ZIP_ENTRIES = 10_000

/** 패키지를 열고 manifest 의 파트별 형식(manifest:media-type)을 함께 돌려준다 */
export async function openPackage(buffer: ArrayBuffer): Promise<{ zip: JSZip; mediaTypes: Map<string, string> }> {
  precheckZipSize(buffer, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES)
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch (err) {
    if (err instanceof Error && /encrypted zip/i.test(err.message)) throw new KordocError("암호화된 ODT는 지원하지 않습니다")
    throw new OdtCorruptError("ODT ZIP을 열 수 없습니다")
  }
  const mime = zip.file("mimetype")
  if (!mime || await readZipMimeType(mime) !== ODT_MIME_TYPE) {
    throw new OdtCorruptError("ODT의 mimetype이 올바르지 않습니다")
  }
  const manifest = await readXml(zip, "META-INF/manifest.xml")
  const mediaTypes = new Map<string, string>()
  if (manifest?.namespaceURI === MANIFEST && manifest.localName === "manifest") {
    for (const entry of elementChildren(manifest)) {
      if (entry.namespaceURI !== MANIFEST || entry.localName !== "file-entry") continue
      const path = entry.getAttributeNS(MANIFEST, "full-path")
      if ((path === "content.xml" || path === "encrypted-package") && child(entry, MANIFEST, "encryption-data")) {
        throw new KordocError("암호화된 ODT는 지원하지 않습니다")
      }
      const type = entry.getAttributeNS(MANIFEST, "media-type")
      if (path && type) mediaTypes.set(path, type.trim().toLowerCase())
    }
  }
  return { zip, mediaTypes }
}

export function readMetadata(root: Element | undefined, version: string | null): DocumentMetadata | undefined {
  const meta = root?.namespaceURI === OFFICE && root.localName === "document-meta" ? child(root, OFFICE, "meta") : undefined
  const get = (ns: string, name: string) => meta && child(meta, ns, name)?.textContent?.trim() || undefined
  const fields: DocumentMetadata = {
    title: get(DC, "title"),
    author: get(META, "initial-creator") ?? get(DC, "creator"),
    creator: get(META, "generator"),
    createdAt: get(META, "creation-date"),
    modifiedAt: get(DC, "date"),
    description: get(DC, "description") ?? get(DC, "subject"),
    version: version || undefined,
  }
  const keywords = meta ? elementChildren(meta)
    .filter(el => el.namespaceURI === META && el.localName === "keyword")
    .map(el => el.textContent?.trim() ?? "").filter(Boolean) : []
  if (keywords.length) fields.keywords = keywords
  const present = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
  return Object.keys(present).length ? present : undefined
}
