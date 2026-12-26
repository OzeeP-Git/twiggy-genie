export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'EMAIL_TAKEN'
  | 'RATE_LIMITED'
  | 'FORBIDDEN'
  | 'ALLERGEN_BLOCKED'
  | 'DIET_BLOCKED'
  | 'RESTAURANT_CLOSED'
  | 'OUT_OF_DELIVERY_AREA'
  | 'CART_RESTAURANT_CONFLICT'
  | 'CART_EMPTY'
  | 'CART_BLOCKED'
  | 'BUDGET_EXCEEDED'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_USED'
  | 'CART_CHANGED'
  | 'SECOND_CONFIRMATION_REQUIRED'
  | 'OVER_BUDGET_CONFIRMATION_REQUIRED'
  | 'APPROVAL_REQUIRED'
  | 'DECLINED'
  | 'NOT_CANCELLABLE'
  | 'GROUP_CLOSED';

const status: Partial<Record<ErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_INPUT: 400,
  RATE_LIMITED: 429,
};

/** An expected refusal. The message is written for the person (or model) who has to act on it. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
  get status() {
    return status[this.code] ?? 409;
  }
  toJSON() {
    return { code: this.code, message: this.message, ...this.details };
  }
}
