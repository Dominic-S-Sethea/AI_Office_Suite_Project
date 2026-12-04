export class DocumentEngineError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "DocumentEngineError";
    this.statusCode = statusCode;
    this.code = code;
  }
}
