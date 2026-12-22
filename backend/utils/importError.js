// A problem that ends an import job as failed. The worker stores the code as
// the job's failureReason.
class ImportError extends Error {
    constructor(code, message, { cause } = {}) {
        super(message, { cause });
        this.name = "ImportError";
        this.code = code;
    }
}

export default ImportError;
