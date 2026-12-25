export class HttpError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number, public code?: string, /** sent beside the message (the play page of a party that has ended) */ public extra?: Record<string, string>) {
    super(message);
  }
}
