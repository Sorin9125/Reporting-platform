import fs from "node:fs";
import { pipeline } from "node:stream";
import { CsvError, parse } from "csv-parse";
import ImportError from "../utils/importError.js";

// CSV format: docs/architecture.md §2.1
const REQUIRED_COLUMNS = ["externalId", "date", "category", "amount", "currency"];
const OPTIONAL_COLUMNS = ["description"];
const KNOWN_COLUMNS = new Set([...REQUIRED_COLUMNS, ...OPTIONAL_COLUMNS]);

// Far above the longest valid row. Stops an unclosed quote from pulling the
// rest of the file into memory.
const MAX_ROW_LENGTH = 64 * 1024;

const readHeader = (fields) => {
    const header = fields.map((field) => field.trim());
    const missing = REQUIRED_COLUMNS.filter((column) => !header.includes(column));
    const unknown = header.filter((column) => !KNOWN_COLUMNS.has(column));
    if (missing.length > 0 || unknown.length > 0 || new Set(header).size !== header.length) {
        throw new ImportError("INVALID_HEADER", `Invalid CSV header: ${header.join(",").slice(0, 200)}`);
    }
    return header;
};

const isBlankLine = (fields) => fields.length === 1 && fields[0].trim() === "";

const toImportError = (error) => {
    if (error.code === "ENOENT") {
        return new ImportError("SOURCE_FILE_MISSING", "The uploaded file is no longer on disk", { cause: error });
    }
    if (error instanceof CsvError) {
        return new ImportError("INVALID_CSV", `The file is not valid CSV: ${error.code}`, { cause: error });
    }
    return error;
};

// Streams the data rows of a CSV file as { rowNumber, values }. The header is
// row 1, so rowNumber matches what a spreadsheet shows; blank lines are skipped
// but still counted. When the row does not have exactly one field per column, it is
// { rowNumber, values: null, fieldCount, columnCount } instead. Throws an ImportError when the file cannot be read as CSV.
async function* readCsvRows(filePath) {
    const parser = parse({ bom: true, relax_column_count: true, max_record_size: MAX_ROW_LENGTH });
    // pipeline forwards a read error to the parser, and closes the file when
    // the caller stops early.
    pipeline(fs.createReadStream(filePath), parser, () => {});

    let header = null;
    let rowNumber = 0;
    try {
        for await (const fields of parser) {
            rowNumber++;
            if (!header) {
                header = readHeader(fields);
                continue;
            }
            if (isBlankLine(fields)) continue;
            if (fields.length !== header.length) {
                yield { rowNumber, values: null, fieldCount: fields.length, columnCount: header.length };
                continue;
            }
            yield { rowNumber, values: Object.fromEntries(header.map((column, i) => [column, fields[i].trim()])) };
        }
    } catch (error) {
        throw toImportError(error);
    }
    if (!header) throw new ImportError("INVALID_HEADER", "The file has no header");
}

export default readCsvRows;
