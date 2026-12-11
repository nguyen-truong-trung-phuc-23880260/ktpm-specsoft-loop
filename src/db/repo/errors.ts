export class NotFoundError extends Error {}
/** The request is valid but conflicts with current state (e.g. editing a read-only version). */
export class ConflictError extends Error {}
