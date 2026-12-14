/** NDJSON 한 줄씩 읽기: \n(0x0A) 바이트로만 자른다. node:readline 은 JSON 문자열 안에 그대로 들 수 있는 U+2028·U+2029 에서도 줄을 나눈다.
 *  멀티바이트 글자가 read 경계에 걸려도 줄 단위로 해독. 상한을 넘은 줄은 tooLarge
 *  (parse-worker protocol 1·2 와 render-worker 의 요청, kordoc serve 가 받는 워커 응답) */
export async function* readLines(input: AsyncIterable<Buffer | string> | NodeJS.ReadableStream, maxBytes: number): AsyncGenerator<{ line?: string; tooLarge?: true }> {
  let pending: Buffer[] = []
  let pendingBytes = 0
  let discarding = false
  for await (const chunk of input as AsyncIterable<Buffer>) {
    let buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    for (let nl = buf.indexOf(0x0a); nl !== -1; nl = buf.indexOf(0x0a)) {
      const head = buf.subarray(0, nl)
      buf = buf.subarray(nl + 1)
      if (discarding) { discarding = false; continue }
      if (pendingBytes + head.length > maxBytes) { pending = []; pendingBytes = 0; yield { tooLarge: true }; continue }
      const line = Buffer.concat([...pending, head]).toString("utf8").replace(/\r$/, "")
      pending = []
      pendingBytes = 0
      yield { line }
    }
    if (discarding) continue
    if (pendingBytes + buf.length > maxBytes) { pending = []; pendingBytes = 0; discarding = true; yield { tooLarge: true }; continue }
    if (buf.length) { pending.push(buf); pendingBytes += buf.length }
  }
  if (!discarding && pendingBytes) yield { line: Buffer.concat(pending).toString("utf8").replace(/\r$/, "") }
}
