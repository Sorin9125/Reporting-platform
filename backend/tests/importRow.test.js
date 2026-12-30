import { test } from "node:test";
import assert from "node:assert/strict";
import parseImportRow from "../services/importRow.js";

const validValues = {
    externalId: "TX-100",
    date: "2026-11-03",
    category: "groceries",
    amount: "42.50",
    currency: "RON",
    description: "weekly shopping",
};

test("row parser converts valid fields and preserves the source row number", () => {
    assert.deepEqual(parseImportRow({ rowNumber: 8, values: validValues }), {
        rowNumber: 8,
        payload: {
            externalId: "TX-100",
            date: "2026-11-03",
            category: "groceries",
            amount: 42.5,
            currency: "RON",
            description: "weekly shopping",
        },
    });
});

test("row parser allows an omitted optional description", () => {
    const { description, ...values } = validValues;
    assert.deepEqual(parseImportRow({ rowNumber: 2, values }), {
        rowNumber: 2,
        payload: {
            externalId: "TX-100",
            date: "2026-11-03",
            category: "groceries",
            amount: 42.5,
            currency: "RON",
        },
    });
});

test("row parser reports all invalid fields and caps rejected values", () => {
    const result = parseImportRow({
        rowNumber: 4,
        values: {
            ...validValues,
            externalId: "x".repeat(120),
            date: "2026-02-30",
            amount: "12,5",
            currency: "ron",
        },
    });

    assert.equal(result.rowNumber, 4);
    assert.deepEqual(result.issues.map(({ field, code }) => `${field}:${code}`), [
        "externalId:TOO_LONG",
        "date:INVALID_DATE",
        "amount:NOT_A_NUMBER",
        "currency:INVALID_CURRENCY",
    ]);
    assert.equal(result.issues[0].value, `${"x".repeat(100)}…`);
});

test("row parser reports missing values and malformed field counts", () => {
    const missing = parseImportRow({ rowNumber: 5, values: { ...validValues, category: "" } });
    assert.deepEqual(missing.issues.map(({ field, code }) => ({ field, code })), [
        { field: "category", code: "MISSING_VALUE" },
    ]);

    const wrongCount = parseImportRow({ rowNumber: 6, values: null, fieldCount: 4, columnCount: 5 });
    assert.deepEqual(wrongCount.issues, [{
        field: null,
        code: "WRONG_FIELD_COUNT",
        message: "the row has 4 fields, but the header has 5",
    }]);
});
