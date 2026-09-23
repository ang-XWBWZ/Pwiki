export type PwikiErrorCode = "INVALID_REQUEST" | "INVALID_PATH" | "SOURCE_NOT_FOUND" | "ENTRY_NOT_FOUND" | "CHUNK_NOT_FOUND" | "SEMANTIC_NOT_READY" | "INTERNAL";
export declare class PwikiError extends Error {
    readonly code: PwikiErrorCode;
    readonly retryable: boolean;
    constructor(code: PwikiErrorCode, message: string, retryable?: boolean);
}
export declare function errorJson(error: unknown): {
    code: string;
    message: string;
    retryable: boolean;
};
//# sourceMappingURL=errors.d.ts.map