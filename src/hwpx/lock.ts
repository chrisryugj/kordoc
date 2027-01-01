/**
 * HWPX 에 열기 암호를 걸고 푼다. 방식은 crypto.ts 와 같다(OASIS OpenDocument v1.2 §3.4): 파트마다 raw deflate → 0 으로 16바이트 맞춤 → AES-256-CBC.
 *
 * 무엇을 잠그는지는 한/글이 암호를 걸어 저장한 문서를 따른다(tests/fixtures/password 의 암호본·평문본 짝, 공개된 암호 HWPX 2건):
 * mimetype·version.xml·META-INF·content.hpf 는 그대로 두고 나머지를 모두 잠그며, 첫 쪽이 그대로 보이는 Preview/PrvImage 는 뺀다.
 * content.hpf 의 제목·작성자는 한/글이 저장한 암호 문서에서도 암호 없이 보인다
 */

import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from "crypto"
import { deflateRawSync } from "zlib"
import JSZip from "jszip"
import { KordocError, precheckZipSize } from "../utils.js"
import { AES256_CBC, CHECKSUM_PREFIX_BYTES, decryptHwpxInPlace, isDistributionHwpx, isEncryptedManifest, lockedHwpxError, ODF_MANIFEST, START_KEY_SHA256 } from "./crypto.js"
import { escapeXml } from "./gen-ids.js"
import { readZipEntry } from "./parser-shared.js"
import { resolveSectionPaths } from "./zip-sections.js"

const MANIFEST = "META-INF/manifest.xml"
const XML_HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>`
/** 한/글 저장본의 값 */
const ITERATIONS = 1024
/** 암호 없이 읽혀야 문서를 여는 파트 */
const OPEN_PART = /^(?:mimetype|version\.xml|META-INF\/.*|Contents\/content\.hpf)$/
const PREVIEW_IMAGE = /^Preview\/PrvImage\./i
/** 한컴 도움말 "문서 암호": 최소 5글자, 최대 44글자이고 한글은 글자가 아니라 누른 글쇠로 센다. 한글 암호를 어떤 값으로 바꿔 쓰는지는 확인하지 못해 받지 않는다 */
const PASSWORD = /^[\x20-\x7e]{5,44}$/

async function openHwpx(buffer: ArrayBuffer | Uint8Array): Promise<{ zip: JSZip; manifest: string }> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  precheckZipSize(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
  const zip = await JSZip.loadAsync(bytes).catch(() => null)
  if (!zip || (await resolveSectionPaths(zip)).length === 0) throw new KordocError("HWPX 문서가 아니거나 파일이 손상되었습니다")
  const file = zip.file(MANIFEST)
  return { zip, manifest: file ? await readZipEntry(file, "text") : "" }
}

/** mimetype 을 압축 없이 맨 앞에 둔다. locked 는 이미 압축해 잠근 파트라 그대로 담는다 */
function writeHwpx(parts: Map<string, Uint8Array | string>, locked: Set<string>): Promise<Uint8Array> {
  const zip = new JSZip()
  const order = [...parts.keys()].sort((a, b) => Number(b === "mimetype") - Number(a === "mimetype"))
  for (const path of order) {
    zip.file(path, parts.get(path)!, { compression: path === "mimetype" || locked.has(path) ? "STORE" : "DEFLATE", createFolders: false })
  }
  return zip.generateAsync({ type: "uint8array" })
}

/** HWPX 에 열기 암호를 건 사본. 암호를 잊으면 풀 수 없다 */
export async function lockHwpx(buffer: ArrayBuffer | Uint8Array, password: string): Promise<Uint8Array> {
  if (!PASSWORD.test(password)) throw new KordocError("암호는 영문·숫자·기호 5~44자로 넣으세요. 한글 암호는 지원하지 않습니다")
  const { zip, manifest } = await openHwpx(buffer)
  if (isEncryptedManifest(manifest)) {
    throw await isDistributionHwpx(zip) ? await lockedHwpxError(zip) : new KordocError("이미 암호가 걸린 문서입니다. 암호를 바꾸려면 먼저 암호를 푸세요")
  }
  const hpf = zip.file("Contents/content.hpf")
  const types = new Map([...(hpf ? await readZipEntry(hpf, "text") : "").matchAll(/<[^<>]*:item\b[^<>]*>/g)].map(([tag]) =>
    [/\bhref="([^"]*)"/.exec(tag)?.[1], /\bmedia-type="([^"]*)"/.exec(tag)?.[1]] as const))
  const startKey = createHash("sha256").update(password, "utf8").digest()
  const parts = new Map<string, Uint8Array | string>(), locked = new Set<string>(), entries: string[] = []
  let used = 0
  for (const file of Object.values(zip.files)) {
    if (file.dir || PREVIEW_IMAGE.test(file.name)) continue
    const plain = await readZipEntry(file, "uint8array", used)
    used += plain.length
    if (OPEN_PART.test(file.name)) { parts.set(file.name, plain); continue }
    const salt = randomBytes(16), iv = randomBytes(16)
    const packed = deflateRawSync(plain)
    const cipher = createCipheriv("aes-256-cbc", pbkdf2Sync(startKey, salt, ITERATIONS, 32, "sha1"), iv).setAutoPadding(false)
    parts.set(file.name, Buffer.concat([cipher.update(packed), cipher.update(Buffer.alloc(-packed.length & 15)), cipher.final()]))
    locked.add(file.name)
    const type = /^(?:BinData|Contents)\//.test(file.name) ? types.get(file.name) ?? "application/xml" : "text/xml"
    entries.push(`<odf:file-entry full-path="${escapeXml(file.name)}" media-type="${type}" size="${plain.length}">` +
      `<odf:encryption-data checksum-type="${ODF_MANIFEST}#sha256-1k" checksum="${createHash("sha256").update(plain.subarray(0, CHECKSUM_PREFIX_BYTES)).digest("base64")}">` +
      `<odf:algorithm algorithm-name="${AES256_CBC}" initialisation-vector="${iv.toString("base64")}"/>` +
      `<odf:key-derivation key-derivation-name="${ODF_MANIFEST}#pbkdf2" key-size="32" iteration-count="${ITERATIONS}" salt="${salt.toString("base64")}"/>` +
      `<odf:start-key-generation start-key-generation-name="${START_KEY_SHA256}" key-size="32"/></odf:encryption-data></odf:file-entry>`)
  }
  parts.set(MANIFEST, `${XML_HEAD}<odf:manifest xmlns:odf="${ODF_MANIFEST}">${entries.join("")}</odf:manifest>`)
  return writeHwpx(parts, locked)
}

/** 열기 암호를 푼 사본. 암호를 모르면 풀 수 없다 */
export async function unlockHwpx(buffer: ArrayBuffer | Uint8Array, password: string): Promise<Uint8Array> {
  const { zip, manifest } = await openHwpx(buffer)
  if (!isEncryptedManifest(manifest)) throw new KordocError("열기 암호가 걸려 있지 않은 문서입니다")
  if (await isDistributionHwpx(zip)) throw await lockedHwpxError(zip)
  await decryptHwpxInPlace(zip, manifest, password)
  const parts = new Map<string, Uint8Array | string>()
  let used = 0
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue
    const bytes = await readZipEntry(file, "uint8array", used)
    used += bytes.length
    parts.set(file.name, bytes)
  }
  parts.set(MANIFEST, `${XML_HEAD}<odf:manifest xmlns:odf="${ODF_MANIFEST}"/>`)
  return writeHwpx(parts, new Set())
}
