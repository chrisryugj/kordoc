import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"

export function cellFixture(name: string): string {
  return fileURLToPath(new URL(`./cell/${name}-native.cell`, import.meta.url))
}

export function withLedgerLabel(source: Buffer, label: string): Buffer {
  const original = Buffer.from("Example link", "utf16le")
  const offset = source.indexOf(original)
  assert.ok(offset >= 0)
  assert.equal(Buffer.byteLength(label, "utf16le"), original.length)
  const input = Buffer.from(source)
  input.write(label, offset, "utf16le")
  return input
}
