/** 50차 리뷰 렌더 시험 공용: 최소 HWPX 합성(바이트는 모두 시험 안에서 만든다)과 자식 프로세스 렌더(걸린 시간·최대 RSS) */
import JSZip from "jszip"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync, crc32 } from "node:zlib"

export const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
export const HEAD = `<hh:head ${NS}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:head>`

/** A4, 여백 20mm. extra 는 secPr 안(각주 모양 등) */
export const SECPR = (extra = ""): string =>
  `<hp:secPr>${extra}<hp:pagePr width="59528" height="84188"><hp:margin left="5669" right="5669" top="5669" bottom="5669" header="0" footer="0" gutter="0"/></hp:pagePr></hp:secPr>`

/** 첫 문단에 secPr 를 둔 구역 XML. body 는 첫 문단 뒤 문단들 */
export function section(firstRunInner: string, body = "", secPr = SECPR()): string {
  return `<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${firstRunInner}<hp:t/></hp:run></hp:p>${body}</hs:sec>`
}

export const para = (text: string): string => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>`

export async function hwpx(sec: string, extra: Record<string, string | Uint8Array> = {}): Promise<Uint8Array> {
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  z.file("Contents/header.xml", HEAD)
  z.file("Contents/section0.xml", sec)
  for (const [k, v] of Object.entries(extra)) z.file(k, v)
  return z.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 9 } })
}

/** 칸 하나(조판 캐시가 없어 렌더가 다시 짠다) */
export const tc = (col: number, row: number, text = "", w = 2000, h = 1000, cs = 1, rs = 1, attrs = ""): string =>
  `<hp:tc${attrs}><hp:subList vertAlign="TOP"><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${cs}" rowSpan="${rs}"/><hp:cellSz width="${w}" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`

/** 떠 있는 표. rows 는 행마다 칸 XML 목록 */
export const tbl = (rows: string[][], w: number, h: number, attrs = ""): string =>
  `<hp:tbl rowCnt="${rows.length}" colCnt="1"${attrs}><hp:sz width="${w}" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>${rows.map(r => `<hp:tr>${r.join("")}</hp:tr>`).join("")}</hp:tbl>`

/** 글자처럼 놓은 그림 */
export const pic = (ref: string, w = 10000, h = 10000): string =>
  `<hp:pic id="p" textWrap="TOP_AND_BOTTOM"><hp:sz width="${w}" height="${h}"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="${ref}"/></hp:pic>`

/** 쪽 나누기 문단 */
export const pagePara = (inner: string): string => `<hp:p paraPrIDRef="0" pageBreak="1"><hp:run charPrIDRef="0">${inner}<hp:t>x</hp:t></hp:run></hp:p>`

/** PNG 머리 + 0 채움(렌더는 그림을 풀지 않고 base64 로만 싣는다) */
export const fakePng = (bytes: number): Uint8Array => { const b = new Uint8Array(bytes); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b }

/** 가로 w × 세로 h 를 적은 1비트 회색 PNG(화소는 모두 0). 압축본은 작고 풀면 화소 수만큼 */
export function bigPng(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, "latin1"), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 1
  const raw = Buffer.alloc((1 + Math.ceil(w / 8)) * h)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))])
}

export interface ChildOut { ok: boolean; error?: string; ms: number; cpuMs: number; baseRssMB: number; maxRssMB: number; pages?: number; warnings?: string[]; len?: number; dataUrls?: number; crash?: string }

const child = join(dirname(fileURLToPath(import.meta.url)), "review50-render-child.ts")
let dir: string | undefined

/** 자식 프로세스에서 그린다(mode: scene|html|png). 비정상 종료(힙 한도 등)는 crash 로 돌려준다. 입력 파일은 임시 폴더에 두고 끝에 지운다 */
export function renderInChild(name: string, buf: Uint8Array, mode: "scene" | "html" | "png"): ChildOut {
  if (!dir) {
    const made = dir = mkdtempSync(join(tmpdir(), "kordoc-r50-"))
    process.once("exit", () => rmSync(made, { recursive: true, force: true }))
  }
  const file = join(dir, name)
  writeFileSync(file, buf)
  try {
    const out = execFileSync(process.execPath, ["--import", "tsx", child, file, mode], { encoding: "utf8", maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "pipe"] })
    return JSON.parse(out.trim().split("\n").pop()!)
  } catch (e) {
    const err = e as { status?: number; signal?: string }
    return { ok: false, crash: `status=${err.status} signal=${err.signal}`, ms: 0, cpuMs: 0, baseRssMB: 0, maxRssMB: 0 }
  }
}
