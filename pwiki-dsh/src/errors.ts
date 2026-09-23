export type PwikiErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_PATH"
  | "SOURCE_NOT_FOUND"
  | "ENTRY_NOT_FOUND"
  | "CHUNK_NOT_FOUND"
  | "SEMANTIC_NOT_READY"
  | "INTERNAL";

export class PwikiError extends Error {
  constructor(
    readonly code: PwikiErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "PwikiError";
  }
}

export function errorJson(error: unknown): { code: string; message: string; retryable: boolean } {
  if (error instanceof PwikiError) return { code: error.code, message: error.message, retryable: error.retryable };
  return { code: "INTERNAL", message: "Pwiki operation failed", retryable: true };
}
