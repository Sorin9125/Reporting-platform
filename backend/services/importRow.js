import ImportError from "../utils/importError.js";

const isCalendarDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    // Rejects dates such as 2026-02-30, which Date would move to March.
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

const isTextBetween = (value, min, max) => value.length >= min && value.length <= max;

// Row rules: docs/architecture.md §2.1
const isValidRow = ({ externalId, date, category, amount, currency, description = "" }) =>
    isTextBetween(externalId, 1, 64) &&
    isCalendarDate(date) &&
    isTextBetween(category, 1, 50) &&
    /^-?\d+(\.\d+)?$/.test(amount) && Number.isFinite(Number(amount)) &&
    /^[A-Z]{3}$/.test(currency) &&
    isTextBetween(description, 0, 255);

// Turns the text values of one CSV row into a record payload.
// TEMPORARY until M2.5: any invalid row fails the whole job. M2.5 replaces this
// with per-field issues stored in row_errors and the MAX_ERROR_RATE threshold.
const parseImportRow = ({ rowNumber, values }) => {
    if (!values || !isValidRow(values)) {
        throw new ImportError("ROW_VALIDATION_FAILED", `Row ${rowNumber} is invalid`);
    }
    const { externalId, date, category, amount, currency, description } = values;
    const payload = { externalId, date, category, amount: Number(amount), currency };
    if (description) payload.description = description;
    return payload;
};

export default parseImportRow;
