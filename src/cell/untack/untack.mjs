import { readFile } from 'node:fs/promises';
import { promisify, types } from 'node:util';
import { WASI } from 'node:wasi';

const COMPLETE = 0;
const ERROR = 1;
const PARTIAL = 2;
const OUTPUT_LIMIT = 3;

const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export async function loadUntack({ input } = {}) {
  const run = await loadExporter(input);
  return function exportMarkdown(bytes, { maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES } = {}) {
    validateMaxOutputBytes(maxOutputBytes);
    const { status, output } = run(bytes, (wasm) => wasm.export_markdown_with_limit(maxOutputBytes));
    return {
      markdown: output,
      extractionStatus: status === COMPLETE ? 'complete_for_supported_scope' : 'partial',
    };
  };
}

export async function loadUntackWorkbook({ input } = {}) {
  const run = await loadExporter(input);
  return function extractWorkbook(bytes, { charts = false, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES } = {}) {
    if (typeof charts !== 'boolean') {
      throw new TypeError('charts must be a boolean');
    }
    validateMaxOutputBytes(maxOutputBytes);

    const { output } = run(bytes, (wasm) =>
      wasm.export_workbook_with_limit_status(Number(charts), maxOutputBytes),
    );
    return JSON.parse(output);
  };
}

function validateMaxOutputBytes(maxOutputBytes) {
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > MAX_OUTPUT_BYTES) {
    throw new RangeError(`maxOutputBytes must be an integer between 1 and ${MAX_OUTPUT_BYTES}`);
  }
}

export async function loadUntackSpreadsheet({ input } = {}) {
  const [module, { createUntackSpreadsheet }] = await Promise.all([
    loadModule(input),
    import('./spreadsheet.mjs'),
  ]);
  return createUntackSpreadsheet(() => createExports(module));
}

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function isBinaryWorkbook(bytes) {
  return CFB_MAGIC.every((byte, index) => bytes[index] === byte) || isRawBiff(bytes);
}

function isRawBiff(bytes) {
  if (bytes[0] !== 0x09) return false;
  if ([0x00, 0x02, 0x04].includes(bytes[1])) return true;
  if (bytes[1] !== 0x08 || bytes.length < 6 || (bytes[3] & 0x80) !== 0) return false;
  const version = bytes[4] | (bytes[5] << 8);
  return [0x0000, 0x0200, 0x0300, 0x0400, 0x0500, 0x0580, 0x0600].includes(version);
}

async function readModuleBytes(name) {
  const url = new URL(`./${name}.wasm`, import.meta.url);
  try {
    return await readFile(url);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { brotliDecompress } = await import('node:zlib');
  const compressed = await readFile(new URL(url.href + '.br'));
  return promisify(brotliDecompress)(compressed, { maxOutputLength: 4 * 1024 * 1024 });
}

const modulePromises = new Map();
function loadModule(input) {
  if (input !== undefined && !types.isUint8Array(input)) {
    throw new TypeError('Untack expects workbook bytes as a Uint8Array');
  }
  const name = input === undefined
    ? 'untack_markdown'
    : isBinaryWorkbook(input) ? 'untack_binary' : 'untack_xml';
  if (!modulePromises.has(name)) {
    modulePromises.set(name, readModuleBytes(name)
      .then(bytes => WebAssembly.compile(bytes))
      .catch(error => {
        modulePromises.delete(name);
        throw error;
      }));
  }
  return modulePromises.get(name);
}

function createExports(module) {
  const wasi = new WASI({ version: 'preview1', returnOnExit: true });
  const instance = new WebAssembly.Instance(module, wasi.getImportObject());
  wasi.initialize(instance);
  return instance.exports;
}

async function loadExporter(input) {
  const module = await loadModule(input);
  const decoder = new TextDecoder('utf-8', { fatal: true });

  return function run(bytes, exportWorkbook) {
    if (!types.isUint8Array(bytes)) {
      throw new TypeError('Untack expects workbook bytes as a Uint8Array');
    }
    const length = bytes.byteLength;
    if (length > 0xffff_ffff) {
      throw new RangeError('Workbook byte length exceeds the WASM input range');
    }

    const wasm = createExports(module);
    const input = wasm.input_buffer(length) >>> 0;
    let status = ERROR;
    if (input !== 0) {
      new Uint8Array(wasm.memory.buffer, input, length).set(bytes);
      status = exportWorkbook(wasm);
    }

    const output = decoder.decode(
      new Uint8Array(wasm.memory.buffer, wasm.output_ptr() >>> 0, wasm.output_len() >>> 0),
    );
    switch (status) {
      case COMPLETE:
      case PARTIAL:
        return { status, output };
      case ERROR:
        throw new Error(output);
      case OUTPUT_LIMIT:
        throw Object.assign(new Error(output), { code: 'output_limit' });
      default:
        throw new Error(`Unexpected Untack WASM status ${status}`);
    }
  };
}
