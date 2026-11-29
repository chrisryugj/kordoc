#!/usr/bin/env node
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

const [requestJson, entry, ...args] = process.argv.slice(2)
if (!entry) {
  console.error("Usage: mcp.mjs <list|tool-request-json> <server-entry> [server-args...]")
  process.exit(2)
}

const request = requestJson === "list" ? null : JSON.parse(requestJson)
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [entry, ...args],
  env: {
    ...getDefaultEnvironment(),
    KORDOC_ROOT: process.env.KORDOC_ROOT ?? process.cwd(),
    KORDOC_MODEL_CACHE: process.env.KORDOC_MODEL_CACHE ?? "models",
    KORDOC_OFFLINE: "1",
    KORDOC_NO_HANCOM: "1",
  },
  stderr: "inherit",
})
const client = new Client({ name: "kordoc-verify", version: "1.0.0" })
try {
  await client.connect(transport)
  const result = request ? await client.callTool(request) : await client.listTools()
  console.log(JSON.stringify({ server: client.getServerVersion(), result }, null, 2))
  if (result.isError) process.exitCode = 1
} finally {
  await client.close()
}
