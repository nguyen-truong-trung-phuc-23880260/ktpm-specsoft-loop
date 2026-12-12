export class NotFoundError extends Error {}
/** The request is valid but conflicts with current state (e.g. editing a read-only version). */
export class ConflictError extends Error {}
/** The caller sent something that cannot be accepted (e.g. an answer that matches no option). */
export class BadRequestError extends Error {}
/** The request is well formed but names something that does not exist, e.g. a page that can't be read. */
export class UnprocessableError extends Error {}
/** A service we depend on could not be reached, so the request cannot be judged now. Retry later. */
export class UnavailableError extends Error {}
