/**
 * PDF 엔진 — hayro(Rust PDF 해석기)를 wasm 으로 부른다. 크레이트는 rust/hayro-pdf, 만든 wasm 은 이 파일 옆 hayro-pdf.wasm
 * (rust/hayro-pdf/build.mjs 가 만든다. 빌드는 dist/ 로 같은 이름을 복사한다).
 *
 * 문서 하나가 wasm 인스턴스 하나를 쓴다. 닫은 문서의 인스턴스는 멈춘(trap) 적이 없으면 다음 문서가 이어 쓴다(하나만, 큰 것은 GC 가 거두기 전까지):
 * 버린 인스턴스의 메모리는 GC 가 그 인스턴스를 거둘 때까지 남는데, JS 힙을 거의 쓰지 않는 PDF 는 GC 를 부르지 않아
 * 폼 사슬 PDF(인스턴스 하나 740MB)를 넷 잇달아 읽으면 RSS 가 3.2GB 였다. 엔진이 문서마다 따로 두는 것은 문서(open 이 바꿔 넣는다)와
 * 결과 버퍼뿐이고 그 밖의 전역은 상수 표와 풀린 크기 상한 횟수(열 때의 값을 빼서 쓴다)라 이어 써도 결과가 같다.
 * 한 쪽에서 멈추면 그 호출만 실패하고 같은 바이트로 인스턴스를 새로 열어 다음 호출부터 잇는다(MAX_REOPENS 번까지). 멈춘 인스턴스는 이어 쓰지 않는다.
 * 결과는 호출마다 두 버퍼(f64·바이트)에 담긴다(rust/hayro-pdf/src/lib.rs) — 다음 호출 전에 복사해 둔다.
 */

import { guardPdfInput, checkContentBombs, type PdfInputGuard } from "./input-guard.js"

interface Engine {
  memory: WebAssembly.Memory
  alloc(len: number): number
  dealloc(ptr: number, len: number): void
  f64_ptr(): number
  f64_len(): number
  bytes_ptr(): number
  bytes_len(): number
  open(ptr: number, len: number): number
  close(): void
  page_count(): number
  events(page: number): number
  page_work(): number
  decode_limits(): number
  page_view(page: number): number
  page_rotate(page: number): number
  font_info(ptr: number, len: number): number
  font_file(ptr: number, len: number): number
  image(ptr: number, len: number): number
  image_single(ptr: number, len: number): number
  image_digest(ptr: number, len: number): number
  info(): number
  links(page: number): number
}

let compiled: Promise<WebAssembly.Module> | undefined

/** wasm 바이트 — Node 는 파일을, 브라우저는 번들러가 옮긴 자리(import.meta.url 기준)를 받는다.
 *  `new URL("…", import.meta.url)` 은 글자 그대로 둔다 — 번들러(Vite·webpack·Parcel)가 이 모양을 보고 wasm 을 옮긴다 */
async function wasmBytes(): Promise<ArrayBuffer | Uint8Array> {
  const url = new URL("./hayro-pdf.wasm", import.meta.url)
  if (typeof process !== "undefined" && process.versions?.node) {
    const { readFile } = await import("node:fs/promises")
    return readFile(url)
  }
  const res = await fetch(url)
  if (!res.ok) throw new Error(`hayro-pdf.wasm 을 받지 못했습니다 (${res.status})`)
  return res.arrayBuffer()
}

/** 컴파일한 wasm — 한 번만. 실패하면 다음 호출에서 다시 해 본다 */
function module(): Promise<WebAssembly.Module> {
  compiled ??= wasmBytes().then(b => WebAssembly.compile(b as BufferSource)).catch(e => { compiled = undefined; throw e })
  return compiled
}

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/**
 * 문자열 표 항목 하나를 읽는 상한(UTF-8 바이트). 항목은 글꼴 이름·그림 열쇠·/ActualText·여러 글자 글리프 글인데 코퍼스 PDF 1,911개에서
 * 가장 긴 것이 52바이트다. 엔진은 글리프마다 매긴 글을 따로 싣는다: 글리프 하나를 1만 자로 매기고 2만 번 찍은 1.4KB PDF 는 표가 600MB 라,
 * 통째로 풀고 나누면 JS 쪽에 그만큼이 두 벌 더 들었다. 항목마다 상한까지만 푼다(글리프 글은 hayro-text 가 다시 32자로 자른다)
 */
const MAX_STRING_BYTES = 4096

/** \u0001 로 나눈 문자열 표. 항목마다 MAX_STRING_BYTES 까지만(UTF-8 글자 경계에서) 푼다 */
function splitStrings(b: Uint8Array): string[] {
  const out: string[] = []
  for (let s = 0; ; ) {
    let e = b.indexOf(1, s)
    if (e < 0) e = b.length
    let end = e
    if (end - s > MAX_STRING_BYTES) {
      end = s + MAX_STRING_BYTES
      while (end > s && (b[end]! & 0xc0) === 0x80) end--
    }
    out.push(decoder.decode(b.subarray(s, end)))
    if (e === b.length) return out
    s = e + 1
  }
}

/** 열린 PDF 한 개. 쪽 번호는 0부터 */
export interface HayroDoc {
  pageCount(): number
  /** 쪽 사건열과 문자열 표: 사전 해석과 콜백이 어긋난 쪽은 오류, 문서 일 상한을 다 썼으면 HayroLimitError.
   *  cut: 쪽 일 상한(연산자·계획 크기)이나 문서 일 상한에 닿아 쪽 뒷부분(또는 주석·소프트 마스크)을 읽지 않았다.
   *  ops: 그 쪽 연산자 일(0 이면 내용 스트림이 비었다). aborted: 내용 스트림 하나를 읽을 수 없는 피연산자·연산자에서 멈춰 뒷부분을 읽지 않았다.
   *  decodeLimits: 그 쪽에서 처음 푼 스트림 가운데 풀면 상한(64MB)을 넘어 읽지 않은 것의 수 */
  events(page: number): { events: Float64Array; strings: string[]; cut: boolean; ops: number; aborted: boolean; decodeLimits: number }
  /** 쪽 보기 상자 [x0,y0,x1,y1] — CropBox∩MediaBox */
  pageView(page: number): number[]
  /** 쪽 회전(0·90·180·270) */
  pageRotate(page: number): number
  /** 글꼴 정보 JSON(없으면 "") */
  fontInfo(key: string): string
  /** 글꼴의 TrueType 파일(없으면 빈 배열) */
  fontFile(key: string): Uint8Array
  /** 디코딩한 그림 (kind 2 RGB, 3 RGBA) — 못 그린 그림은 null. prefetch=false 면 같은 쪽의 작은 그림만 함께 디코딩한다 */
  image(id: string, prefetch?: boolean): { width: number; height: number; kind: number; data: Uint8Array } | null
  /** 디코딩하지 않은 그림 지문(원본 바이트·색·필터 기준, 크기는 디코딩했을 때의 것) */
  imageDigest(id: string): { width: number; height: number; digest: string } | null
  /** 정보 사전(글은 라틴1 한 글자 = 한 바이트, 날짜는 "D:…") */
  info(): Record<string, string>
  /** 링크 주석 재료 */
  links(page: number): HayroLink[]
  /** 엔진에 넘기기 전에 고친 입력(src/pdf/input-guard.ts): 너무 깊어 null 로 읽은 값 수, 풀면 상한을 넘어 읽지 않은 내용 스트림 수,
   *  고친 자리(다른 엔진(OCR 의 pdfium)에 넘길 사본에도 같은 자리를 고친다: guardedCopy) */
  inputGuard: { deepValues: number; contentBombs: number; edits: ReadonlyArray<[number, Uint8Array]> }
  /** 문서를 여는 동안(상호 참조·객체 스트림) 풀면 상한을 넘어 읽지 않은 스트림 수 */
  openDecodeLimits: number
  close(): void
}

export interface HayroLink { rect: number[]; uri?: string; file?: string; filespec?: string; dest?: string; js?: string }

/** 입력 훑기가 엔진 사본에 고친 자리를 원본의 사본에 그대로 고쳐 준다(고친 데가 없으면 원본 그대로) */
export function guardedCopy(buffer: ArrayBuffer, edits: ReadonlyArray<[number, Uint8Array]>): ArrayBuffer {
  if (!edits.length) return buffer
  const copy = new Uint8Array(buffer.byteLength)
  copy.set(new Uint8Array(buffer))
  for (const [at, bytes] of edits) copy.set(bytes, at)
  return copy.buffer
}

/** 문서 일 상한(연산자·폼 그리기·계획 크기, rust/hayro-pdf/src/shadow.rs doc_limit)을 다 써서 남은 쪽을 읽지 않는다 */
export class HayroLimitError extends Error {
  constructor() { super("PDF 해석 일 상한에 닿았습니다") }
}

/** 멈춘(trap) 인스턴스 대신 새 인스턴스를 여는 횟수 상한: 쪽마다 멈추는 문서가 다시 열기를 되풀이하지 않게.
 *  멈춘 인스턴스의 메모리는 GC 가 거둘 때까지 남는다(압축 폭탄 쪽마다 1GB 남짓). 메모리를 BIG_TRAP 넘게 쓰다 멈춘 뒤에는 한 번만 다시 연다 */
const MAX_REOPENS = 3, MAX_BIG_REOPENS = 1, BIG_TRAP = 512 << 20

/** 닫은 문서의 인스턴스(다음 문서가 이어 쓴다). 64MB 아래로 쓴 것은 붙들어 두고, 그보다 큰 것은 약한 참조로만 둔다:
 *  GC 가 아직 거두지 않았으면(그 메모리가 아직 남아 있으면) 이어 쓰고, 거뒀으면 새로 만든다. 큰 인스턴스를 붙들면 오래 도는
 *  프로세스가 큰 PDF 하나 뒤로 그 메모리를 계속 쥐었다(벤치 최고 RSS 1.8 → 2.4GB). 메모리가 MAX_IDLE_MEMORY 를 넘게 자란 것은 두지 않는다 */
let idle: Engine | undefined
let lingering: WeakRef<Engine> | undefined
const BIG_IDLE = 64 << 20, MAX_IDLE_MEMORY = 1 << 30
function keepIdle(w: Engine): void {
  if (w.memory.buffer.byteLength <= BIG_IDLE) idle = w
  else lingering = new WeakRef(w)
}

/** 열지 못한 이유 — 1 읽을 수 없음, 2 암호 필요, 3 지원하지 않는 암호화 */
export class HayroOpenError extends Error {
  constructor(readonly reason: "invalid" | "password" | "encryption") { super(`PDF 를 열 수 없습니다 (${reason})`) }
}

/** PDF 를 연다. 읽을 수 없거나 암호가 걸린 PDF 는 HayroOpenError */
export async function openHayro(buffer: ArrayBuffer | Uint8Array): Promise<HayroDoc> {
  const mod = await module()
  const src = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  /** 인스턴스(닫은 문서의 것이 있으면 그것)에 입력 사본을 싣는다. limitsBefore: 싣기 전 풀린 크기 상한 횟수(이어 쓴 인스턴스의 앞 문서 몫) */
  const load = (): { w: Engine; p: number; copy: Uint8Array; limitsBefore: number } => {
    const w = idle ?? lingering?.deref() ?? new WebAssembly.Instance(mod).exports as unknown as Engine
    if (w === idle) idle = undefined
    else lingering = undefined
    const limitsBefore = w.decode_limits()
    // 포인터·길이는 u32: 메모리가 2GB 를 넘으면 i32 로 음수가 되므로 >>> 0 으로 읽는다
    const p = w.alloc(src.length) >>> 0
    const copy = new Uint8Array(w.memory.buffer, p, src.length)
    copy.set(src)
    return { w, p, copy, limitsBefore }
  }
  // 엔진 사본을 제자리에서 고친다(너무 깊은 겹침·내용 스트림 압축 폭탄). 폭탄 후보는 zlib 스레드에서 흘려 풀며 센다(그동안 이
  // 인스턴스는 부르지 않아 메모리가 그대로다). 다시 열 때는 고친 자리만 다시 쓴다
  const loaded = load()
  let guard: PdfInputGuard
  try {
    guard = guardPdfInput(loaded.copy)
    await checkContentBombs(loaded.copy, guard)
  } catch (e) {
    // 훑다 실패해도 실었던 사본을 돌려주고 인스턴스를 이어 쓴다
    try {
      loaded.w.dealloc(loaded.p, src.length)
      if (!idle && loaded.w.memory.buffer.byteLength <= MAX_IDLE_MEMORY) keepIdle(loaded.w)
    } catch {}
    throw e
  }
  /** 새 인스턴스에 문서를 연다: 0 이면 열림 */
  const start = (): { w: Engine; rc: number } => {
    const { w, p, copy } = load()
    for (const [at, bytes] of guard.edits) copy.set(bytes, at)
    return { w, rc: w.open(p, src.length) }
  }
  const first = { w: loaded.w, rc: loaded.w.open(loaded.p, src.length) }
  if (first.rc !== 0) {
    try {
      first.w.close()
      if (!idle && first.w.memory.buffer.byteLength <= MAX_IDLE_MEMORY) keepIdle(first.w)
    } catch {}
    throw new HayroOpenError(first.rc === 2 ? "password" : first.rc === 3 ? "encryption" : "invalid")
  }
  const openDecodeLimits = first.w.decode_limits() - loaded.limitsBefore
  let w: Engine = first.w
  let alive = true, broken = false, reopens = 0, bigTraps = 0
  const bytesView = () => new Uint8Array(w.memory.buffer, w.bytes_ptr() >>> 0, w.bytes_len() >>> 0)
  const bytes = () => bytesView().slice()
  const f64 = () => { const p = w.f64_ptr() >>> 0; return new Float64Array(w.memory.buffer.slice(p, p + (w.f64_len() >>> 0) * 8)) }
  const text = () => decoder.decode(bytesView())
  /** 글 인자 — alloc 한 자리에 UTF-8 로(Rust 는 호출 동안 읽기만 한다) */
  const withStr = (s: string, fn: (ptr: number, len: number) => number): number => {
    const b = encoder.encode(s), q = w.alloc(b.length) >>> 0
    new Uint8Array(w.memory.buffer, q, b.length).set(b)
    try { return fn(q, b.length) } finally { w.dealloc(q, b.length) }
  }
  const call = <T>(fn: () => T): T => {
    if (!alive) throw new Error("닫힌 PDF 문서입니다")
    // trap(panic=abort·메모리 상한) 뒤의 인스턴스 상태는 믿을 수 없다: 그 인스턴스는 버리고 같은 바이트로 새로 연다(쪽 하나가 문서 전체를 잃지 않게)
    if (broken) {
      let next: { w: Engine; rc: number } | null = null
      if (reopens < MAX_REOPENS && bigTraps <= MAX_BIG_REOPENS) { reopens++; try { next = start() } catch { next = null } }
      if (!next || next.rc !== 0) { alive = false; throw new Error("닫힌 PDF 문서입니다") }
      w = next.w
      broken = false
    }
    // wasm 호출 스택이 넘치면 RangeError 로 온다(그 인스턴스도 하던 일 가운데서 멈췄다)
    try { return fn() } catch (e) {
      if (e instanceof WebAssembly.RuntimeError || e instanceof RangeError) { broken = true; if (w.memory.buffer.byteLength > BIG_TRAP) bigTraps++ }
      throw e
    }
  }
  return {
    pageCount: () => call(() => w.page_count()),
    events: page => call(() => {
      const rc = w.events(page)
      if (rc === -2) throw new HayroLimitError()
      if (rc < 0) throw new Error(text())
      const events = f64(), strings = splitStrings(bytesView())
      const cut = w.page_work() !== 0
      // page_work 의 둘째 값: 그 쪽에서 센 연산자 일(내용 스트림 길이 몫 포함). 0 이면 내용 스트림이 비었다.
      // 다섯째: 내용 스트림이 읽을 수 없는 자리에서 멈췄다, 여섯째: 풀린 크기 상한을 넘어 읽지 않은 스트림 수
      const work = f64()
      return { events, strings, cut, ops: work[1] ?? 0, aborted: work[4] === 1, decodeLimits: work[5] ?? 0 }
    }),
    pageView: page => call(() => { w.page_view(page); return Array.from(f64()) }),
    pageRotate: page => call(() => w.page_rotate(page)),
    fontInfo: key => call(() => { withStr(key, (q, l) => w.font_info(q, l)); return text() }),
    fontFile: key => call(() => { withStr(key, (q, l) => w.font_file(q, l)); return bytes() }),
    image: (id, prefetch = true) => call(() => {
      if (withStr(id, (q, l) => prefetch ? w.image(q, l) : w.image_single(q, l)) !== 3) return null
      const [width = 0, height = 0, kind = 0] = f64()
      return { width, height, kind, data: bytes() }
    }),
    imageDigest: id => call(() => {
      if (withStr(id, (q, l) => w.image_digest(q, l)) !== 2) return null
      const [width = 0, height = 0] = f64()
      return { width, height, digest: text() }
    }),
    info: () => call(() => { w.info(); return JSON.parse(text() || "{}") as Record<string, string> }),
    links: page => call(() => { w.links(page); return JSON.parse(text() || "[]") as HayroLink[] }),
    inputGuard: { deepValues: guard.deepValues, contentBombs: guard.contentBombs, edits: guard.edits },
    openDecodeLimits,
    close: () => {
      // 멈추지 않은 인스턴스는 문서를 놓고 다음 문서가 이어 쓴다 (두 번 닫아도 한 번만)
      if (alive) {
        alive = false
        if (!broken) {
          try { w.close() } catch { broken = true }
          if (!broken && !idle && w.memory.buffer.byteLength <= MAX_IDLE_MEMORY) keepIdle(w)
        }
      }
    },
  }
}
