let lastWrite = Promise.resolve();

// Runs database writes one at a time, in the order they were requested. SQLite
// allows a single writer: parallel batch transactions would otherwise wait for
// each other until some of them fail with SQLITE_BUSY. Keep slow work that does
// not write (reading the CSV, calling the enrichment service) outside the lock.
const withWriteLock = (write) => {
    const result = lastWrite.then(write);
    // A failed write must not block the ones after it.
    lastWrite = result.catch(() => {});
    return result;
};

export default withWriteLock;
