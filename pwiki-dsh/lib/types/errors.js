export class PwikiError extends Error {
    code;
    retryable;
    constructor(code, message, retryable = false) {
        super(message);
        this.code = code;
        this.retryable = retryable;
        this.name = "PwikiError";
    }
}
export function errorJson(error) {
    if (error instanceof PwikiError)
        return { code: error.code, message: error.message, retryable: error.retryable };
    return { code: "INTERNAL", message: "Pwiki operation failed", retryable: true };
}
