// Longest part of a rejected value that is kept in an error, so one oversized
// field cannot fill the database.
const MAX_VALUE_LENGTH = 100;

const shorten = (value) => {
    const characters = [...value];
    return characters.length > MAX_VALUE_LENGTH ? `${characters.slice(0, MAX_VALUE_LENGTH).join("")}…` : value;
};

const isCalendarDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    // Rejects dates such as 2026-02-30, which Date would move to March.
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

const isDecimal = (value) => /^-?\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value));

const maxLength = (length) => ({
    code: "TOO_LONG",
    message: `must have at most ${length} characters`,
    isValid: (value) => value.length <= length,
});

// Row rules: docs/architecture.md §2.1
const COLUMN_RULES = [
    { field: "externalId", required: true, ...maxLength(64) },
    { field: "date", required: true, code: "INVALID_DATE", message: "must be a valid date written as YYYY-MM-DD", isValid: isCalendarDate },
    { field: "category", required: true, ...maxLength(50) },
    { field: "amount", required: true, code: "NOT_A_NUMBER", message: "must be a number, such as 42.5", isValid: isDecimal },
    { field: "currency", required: true, code: "INVALID_CURRENCY", message: "must be a 3-letter uppercase code, such as RON", isValid: (value) => /^[A-Z]{3}$/.test(value) },
    { field: "description", required: false, ...maxLength(255) },
];

const findIssue = ({ field, required, code, message, isValid }, value) => {
    if (!value) return required ? { field, code: "MISSING_VALUE", message: `${field} is required` } : null;
    return isValid(value) ? null : { field, code, message: `${field} ${message}`, value: shorten(value) };
};

const findIssues = ({ values, fieldCount, columnCount }) => {
    if (!values) {
        // Without one value per column it is unknown which value belongs where.
        const message = `the row has ${fieldCount} fields, but the header has ${columnCount}`;
        return [{ field: null, code: "WRONG_FIELD_COUNT", message }];
    }
    return COLUMN_RULES.map((rule) => findIssue(rule, values[rule.field])).filter(Boolean);
};

// Checks one row from readCsvRows. Returns { rowNumber, payload } for a valid row
// and { rowNumber, issues } with every problem found for an invalid one.
const parseImportRow = (row) => {
    const { rowNumber, values } = row;
    const issues = findIssues(row);
    if (issues.length > 0) return { rowNumber, issues };

    const { externalId, date, category, amount, currency, description } = values;
    const payload = { externalId, date, category, amount: Number(amount), currency };
    if (description) payload.description = description;
    return { rowNumber, payload };
};

export { shorten };
export default parseImportRow;
