// Opaque cursors for keyset pagination (docs/architecture.md §3.4): the sort
// value and the id of the last row on the page.
const encodeCursor = (value, id) => Buffer.from(JSON.stringify({ v: value, id })).toString("base64url");

// Returns { v, id }, or null when the text is not a cursor. The caller
// checks that v has the type of its sort field.
const decodeCursor = (text) => {
    try {
        const cursor = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
        return cursor?.v !== undefined && Number.isSafeInteger(cursor.id) && cursor.id > 0 ? cursor : null;
    } catch {
        return null;
    }
};

export { encodeCursor, decodeCursor };
