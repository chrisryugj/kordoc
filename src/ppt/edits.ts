/**
 * .ppt 편집 이력: CurrentUserAtom → UserEditAtom 사슬 → persist 번호와 레코드 오프셋의 표.
 * 참조: [MS-PPT] 2.1.2, 2.3.2~2.3.6
 */

import { KordocError } from "../utils.js"
import { readRecord, RT_CURRENT_USER_ATOM, RT_USER_EDIT_ATOM, RT_PERSIST_DIRECTORY_ATOM, type PptRecord, type RecordBudget } from "./record.js"

/** 편집 사슬(UserEditAtom) 길이 상한:오프셋이 줄어야만 이어지니 끝나긴 하지만, 사슬마다 persist 표를 읽는다 */
const MAX_EDITS = 10_000
/** persist 표 항목 수 상한(문서 하나, 모든 편집 합):슬라이드·노트·마스터·개체마다 하나라 보통 문서는 수백 개 */
const MAX_PERSIST_ENTRIES = 1_000_000
/** CurrentUserAtom.headerToken:암호화 문서 ([MS-PPT] 2.3.2) */
const ENCRYPTED_TOKEN = 0xf3d1c4df

interface EditCtx { stream: Buffer; budget: RecordBudget }

/** CurrentUserAtom → 마지막 편집 오프셋. 스트림이 없거나 머리가 틀리면 undefined (호출측이 스트림을 훑는다) */
export function currentEditOffset(user: Buffer | null): number | undefined {
  const rec = user ? readRecord(user, 0) : null
  if (!user || !rec || rec.type !== RT_CURRENT_USER_ATOM || rec.end - rec.start < 12) return undefined
  if (user.readUInt32LE(rec.start + 4) === ENCRYPTED_TOKEN) throw new KordocError("PPT 파일이 암호화되어 있어 파싱할 수 없습니다")
  return user.readUInt32LE(rec.start + 8)
}

/** 맨 윗단 레코드를 차례로 훑어 마지막 UserEditAtom:Current User 스트림이 없거나 가리키는 곳이 틀린 파일 */
export function lastUserEdit(ctx: EditCtx): number | undefined {
  let found: number | undefined
  let at = 0
  while (at + 8 <= ctx.stream.length && ctx.budget.left > 0) {
    const rec = readRecord(ctx.stream, at)
    if (!rec) break
    ctx.budget.left--
    if (rec.type === RT_USER_EDIT_ATOM) found = rec.offset
    at = rec.end
  }
  return found
}

interface Edit { offsetLastEdit: number; offsetPersistDirectory: number; docPersistIdRef: number; encryptSessionPersistIdRef?: number }

export function readEdit(stream: Buffer, offset: number): Edit | null {
  const rec = readRecord(stream, offset)
  if (!rec || rec.type !== RT_USER_EDIT_ATOM || rec.end - rec.start < 0x1c) return null
  const d = rec.start
  return {
    offsetLastEdit: stream.readUInt32LE(d + 8),
    offsetPersistDirectory: stream.readUInt32LE(d + 12),
    docPersistIdRef: stream.readUInt32LE(d + 16),
    ...(rec.end - rec.start >= 0x20 ? { encryptSessionPersistIdRef: stream.readUInt32LE(d + 28) } : {}),
  }
}

/** PersistDirectoryAtom 항목들: persistId(20비트) + cPersist(12비트) + 오프셋 cPersist 개. left 는 문서 하나의 남은 항목 수 */
function readPersistDirectory(stream: Buffer, offset: number, into: [number, number][], left: { n: number }): void {
  const rec = readRecord(stream, offset)
  if (!rec || rec.type !== RT_PERSIST_DIRECTORY_ATOM) return
  let at = rec.start
  while (at + 4 <= rec.end && left.n > 0) {
    const head = stream.readUInt32LE(at)
    const first = head & 0xfffff
    const count = head >>> 20
    at += 4
    for (let i = 0; i < count && at + 4 <= rec.end && left.n > 0; i++, at += 4, left.n--) {
      into.push([first + i, stream.readUInt32LE(at)])
    }
  }
}

/** 편집 사슬을 따라 persist 번호 → 오프셋 표. 오래된 편집부터 넣어 새 편집이 덮는다 ([MS-PPT] 2.1.2 Part 1 8단계) */
export function persistDirectory(ctx: EditCtx, start: number): { persist: Map<number, number>; newest: Edit } {
  const edits: Edit[] = []
  const dirs: [number, number][][] = []
  // 편집 여럿이 한 persist 표를 가리키면 한 번만 읽는다:큰 표 하나를 편집 수만큼 다시 읽지 않게
  const readDirs = new Set<number>()
  const left = { n: MAX_PERSIST_ENTRIES }
  let offset = start
  while (edits.length < MAX_EDITS) {
    const edit = readEdit(ctx.stream, offset)
    if (!edit) break
    edits.push(edit)
    const entries: [number, number][] = []
    if (!readDirs.has(edit.offsetPersistDirectory)) {
      readDirs.add(edit.offsetPersistDirectory)
      readPersistDirectory(ctx.stream, edit.offsetPersistDirectory, entries, left)
    }
    dirs.push(entries)
    // 앞 편집은 이 편집보다 앞에 있어야 한다:거꾸로·제자리를 가리키는 사슬(손상·악성)은 여기서 끊는다
    if (edit.offsetLastEdit === 0 || edit.offsetLastEdit >= offset) break
    offset = edit.offsetLastEdit
  }
  if (!edits.length) throw new KordocError("PPT 편집 기록(UserEditAtom)을 찾지 못해 복구할 수 없습니다")
  const persist = new Map<number, number>()
  for (let i = dirs.length - 1; i >= 0; i--) for (const [id, at] of dirs[i]) persist.set(id, at)
  return { persist, newest: edits[0] }
}

/** persist 번호의 레코드:없거나 종류가 다르면 undefined */
export function persistRecord(ctx: EditCtx, persist: Map<number, number>, id: number, type: number): PptRecord | undefined {
  const at = persist.get(id)
  const rec = at === undefined ? null : readRecord(ctx.stream, at)
  return rec && rec.type === type ? rec : undefined
}
