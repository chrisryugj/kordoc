// Host-independent wrapper for an initialized WASI Preview 1 reactor.
const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_ROWS = 1_048_576;
const MAX_COLUMNS = 16_384;
const MAX_SHEET_INDICES = 256;
const ALL_SHEETS = 0xffff_ffff;
const ERROR_CODES = {
  1: 'invalid_workbook',
  3: 'output_limit',
  4: 'resource_limit',
  5: 'encrypted',
  6: 'unsupported',
  7: 'invalid_selection',
};
const typedArrayBrand = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
).get;

function workbookError(code, message) {
  return Object.assign(new Error(message), { code });
}

function outputBytes(wasm) {
  return new Uint8Array(wasm.memory.buffer, wasm.output_ptr() >>> 0, wasm.output_len() >>> 0);
}

function checkStatus(wasm, status, decoder) {
  if (status === 0 || status === 2) return;
  const code = ERROR_CODES[status];
  if (code === undefined) throw new Error(`Unexpected Untack WASM status ${status}`);
  throw workbookError(code, decoder.decode(outputBytes(wasm)));
}

function validateInteger(value, minimum, maximum, name) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
}

function readArguments({
  sheetIndex,
  startRow,
  endRow,
  startColumn,
  endColumn,
  metadataOnly = false,
  cellsOnly = false,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
}) {
  validateInteger(maxOutputBytes, 1, MAX_OUTPUT_BYTES, 'maxOutputBytes');
  if (sheetIndex !== undefined) validateInteger(sheetIndex, 0, ALL_SHEETS - 1, 'sheetIndex');
  if (startRow !== undefined) validateInteger(startRow, 1, MAX_ROWS, 'startRow');
  if (endRow !== undefined) validateInteger(endRow, 1, MAX_ROWS, 'endRow');
  if (sheetIndex === undefined && (startRow !== undefined || endRow !== undefined)) {
    throw new RangeError('A row selection requires sheetIndex');
  }
  if ((startRow ?? 1) > (endRow ?? MAX_ROWS)) {
    throw new RangeError('startRow must not exceed endRow');
  }
  if (typeof metadataOnly !== 'boolean' || typeof cellsOnly !== 'boolean') {
    throw new TypeError('metadataOnly and cellsOnly must be booleans');
  }
  if (metadataOnly && cellsOnly) {
    throw new RangeError('metadataOnly and cellsOnly cannot be combined');
  }
  const sheetAndRows = [sheetIndex ?? ALL_SHEETS, startRow ?? 0, endRow ?? 0];
  if (startColumn !== undefined || endColumn !== undefined) {
    if (sheetIndex === undefined || !cellsOnly) {
      throw new RangeError('A column selection requires sheetIndex and cellsOnly: true');
    }
    if (startColumn !== undefined) validateInteger(startColumn, 1, MAX_COLUMNS, 'startColumn');
    if (endColumn !== undefined) validateInteger(endColumn, 1, MAX_COLUMNS, 'endColumn');
    if ((startColumn ?? 1) > (endColumn ?? MAX_COLUMNS)) {
      throw new RangeError('startColumn must not exceed endColumn');
    }
    return {
      exportName: 'read_spreadsheet_columns',
      args: [...sheetAndRows, startColumn ?? 0, endColumn ?? 0, maxOutputBytes],
    };
  }
  const mode = metadataOnly ? 1 : Number(cellsOnly) * 2;
  return { exportName: 'read_spreadsheet', args: [...sheetAndRows, mode, maxOutputBytes] };
}

/**
 * Build a reader with a synchronous factory for fresh, initialized WASI
 * Preview 1 instances of untack_markdown.wasm. The factory returns the exports.
 */
export function createUntackSpreadsheet(createExports) {
  const decoder = new TextDecoder('utf-8', { fatal: true });

  function open(bytes, {
    charts = false,
    recoverSheets = false,
    sheetLimit,
    sheetIndices,
    inputProfile = 'default',
    expectedFileHash,
  } = {}) {
    if (typedArrayBrand.call(bytes) !== 'Uint8Array') {
      throw new TypeError('Untack expects workbook bytes as a Uint8Array');
    }
    if (typeof charts !== 'boolean') throw new TypeError('charts must be a boolean');
    if (typeof recoverSheets !== 'boolean') {
      throw new TypeError('recoverSheets must be a boolean');
    }
    if (sheetLimit !== undefined) validateInteger(sheetLimit, 1, ALL_SHEETS, 'sheetLimit');
    let sheetIndexCount;
    if (sheetIndices !== undefined) {
      if (!Array.isArray(sheetIndices)) throw new TypeError('sheetIndices must be an array');
      sheetIndexCount = sheetIndices.length;
      validateInteger(sheetIndexCount, 0, MAX_SHEET_INDICES, 'sheetIndices length');
    }
    if (inputProfile !== 'default' && inputProfile !== 'large') {
      throw new RangeError("inputProfile must be 'default' or 'large'");
    }
    if (expectedFileHash !== undefined) {
      if (typeof expectedFileHash !== 'string') {
        throw new TypeError('expectedFileHash must be a string');
      }
      if (expectedFileHash.length !== 64 || /[^0-9a-f]/i.test(expectedFileHash)) {
        throw new RangeError('expectedFileHash must contain exactly 64 SHA-256 hexadecimal digits');
      }
      expectedFileHash = expectedFileHash.toLowerCase();
    }
    const length = bytes.byteLength;
    if (length > 0xffff_ffff) {
      throw workbookError('resource_limit', 'Workbook byte length exceeds the WASM input range');
    }

    let wasm = createExports();
    if (expectedFileHash !== undefined && typeof wasm.read_spreadsheet_file_hash !== 'function') {
      throw workbookError('unsupported', 'This WASM module cannot check expectedFileHash');
    }
    const profile = Number(inputProfile === 'large');
    const input = (profile === 0
      ? wasm.input_buffer(length)
      : wasm.spreadsheet_input_buffer(length, profile)) >>> 0;
    if (input === 0) {
      throw workbookError('resource_limit', decoder.decode(outputBytes(wasm)));
    }
    if (sheetIndexCount !== undefined) {
      const pointer = wasm.alloc_spreadsheet_sheets(sheetIndexCount) >>> 0;
      if (pointer === 0) {
        throw workbookError('resource_limit', decoder.decode(outputBytes(wasm)));
      }
      const indices = new DataView(wasm.memory.buffer, pointer, sheetIndexCount * 4);
      for (let index = 0; index < sheetIndexCount; index++) {
        const sheetIndex = sheetIndices[index];
        validateInteger(sheetIndex, 0, ALL_SHEETS, `sheetIndices[${index}]`);
        indices.setUint32(index * 4, sheetIndex, true);
      }
    }
    new Uint8Array(wasm.memory.buffer, input, length).set(bytes);

    let status;
    if (sheetIndexCount !== undefined) {
      status = wasm.open_spreadsheet_with_selection(
        Number(charts), Number(recoverSheets), sheetLimit ?? 0, profile,
      );
    } else if (recoverSheets || sheetLimit !== undefined || inputProfile === 'large') {
      status = wasm.open_spreadsheet_with_options(
        Number(charts), Number(recoverSheets), sheetLimit ?? 0, profile,
      );
    } else {
      status = wasm.open_spreadsheet(Number(charts));
    }
    checkStatus(wasm, status, decoder);
    if (expectedFileHash !== undefined) {
      try {
        checkStatus(wasm, wasm.read_spreadsheet_file_hash(), decoder);
        if (decoder.decode(outputBytes(wasm)) !== expectedFileHash) {
          throw workbookError('changed_input', 'Workbook SHA-256 differs from expectedFileHash');
        }
      } catch (error) {
        close();
        throw error;
      }
    }

    return { readWithArguments, close, sourceSheetCount: wasm.spreadsheet_source_sheet_count?.() };

    function close() {
      wasm?.close_spreadsheet();
      wasm = undefined;
    }

    function readWithArguments({ exportName, args }) {
      if (wasm === undefined) throw new Error('Spreadsheet snapshot is closed');
      checkStatus(wasm, wasm[exportName](...args), decoder);
      return JSON.parse(decoder.decode(outputBytes(wasm)));
    }
  }

  function extractSpreadsheet(bytes, {
    charts, recoverSheets, sheetLimit, sheetIndices, inputProfile, expectedFileHash, ...options
  } = {}) {
    const args = readArguments(options);
    const snapshot = open(bytes, {
      charts, recoverSheets, sheetLimit, sheetIndices, inputProfile, expectedFileHash,
    });
    try {
      return snapshot.readWithArguments(args);
    } finally {
      snapshot.close();
    }
  }

  extractSpreadsheet.open = function openSpreadsheet(bytes, options) {
    const { readWithArguments, close, sourceSheetCount } = open(bytes, options);
    return {
      sourceSheetCount,
      read(options = {}) {
        return readWithArguments(readArguments(options));
      },
      close,
    };
  };
  return extractSpreadsheet;
}
