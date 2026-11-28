/** An error with an HTTP status, a stable code and a sentence a person can read. */
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = () => new HttpError(404, "not_found", "That does not exist.");
export const invalid = (message: string) => new HttpError(422, "invalid", message);
export const missing = (what: string) => new HttpError(400, "missing", `Missing ${what}.`);
