/** An answer with an error status. The message goes to the caller. */
export class HttpError extends Error {
  readonly status: number
  /** Seconds after which trying again makes sense. */
  readonly retryAfter?: number
  constructor(status: number, message: string, retryAfter?: number) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}
