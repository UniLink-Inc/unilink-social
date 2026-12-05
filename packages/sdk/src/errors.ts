/**
 * Error codes. The tool codes are the server's closed set (a tool error's `errorCode`); the rest are added by this SDK
 * for failures that happen before a tool runs (HTTP auth, JSON-RPC refusals, network) or after it answers
 * (UNSUPPORTED_SERVER: the answer has no structured result, so the UniLink API is older than this SDK needs).
 */
export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'NOT_FOUND'
  | 'PAID_PLAN_REQUIRED'
  | 'LIMIT_REACHED'
  | 'NOT_ALLOWED'
  | 'NOT_CONNECTED'
  | 'INTERNAL'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'BUSY'
  | 'SOCIAL_PLAN_REQUIRED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'MISSING_SCOPE'
  | 'PROTOCOL_ERROR'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'UNSUPPORTED_SERVER'
  | (string & {});

export interface UniLinkErrorInit {
  code: ErrorCode;
  message: string;
  retryable?: boolean;
  /** The argument at fault (INVALID_ARGUMENT), or which limit was hit (SOCIAL_PLAN_REQUIRED: posts | accounts | queue | inbox). */
  field?: string;
  retryAfterSeconds?: number;
  /** HTTP status, when the failure came from the HTTP layer. */
  status?: number;
  /** JSON-RPC error code, when the server refused the request itself (unknown tool, missing scope, bad request). */
  rpcCode?: number;
  /** The tool that was called, when there was one. */
  tool?: string;
  /** The idempotency key the failed publish or schedule call carried; call again with it and it cannot post twice. */
  idempotencyKey?: string;
}

export class UniLinkError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly field?: string;
  readonly retryAfterSeconds?: number;
  readonly status?: number;
  readonly rpcCode?: number;
  readonly tool?: string;
  /** Set on a failed publish or schedule: repeat the call with this key to get its result without posting twice. */
  idempotencyKey?: string;

  constructor(init: UniLinkErrorInit) {
    super(init.message);
    this.name = new.target.name;
    this.code = init.code;
    this.retryable = init.retryable ?? false;
    this.field = init.field;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.status = init.status;
    this.rpcCode = init.rpcCode;
    this.tool = init.tool;
    this.idempotencyKey = init.idempotencyKey;
  }
}

/** An argument is unknown, missing, empty, of the wrong type or out of range. Fix the call; do not repeat it. */
export class InvalidArgumentError extends UniLinkError {}
/** The profile or campaign is not on this account. */
export class NotFoundError extends UniLinkError {}
/** UniLink Social has to change: the month's free posts are used (field `posts`), too many accounts (`accounts`), queue full (`queue`). */
export class SocialPlanRequiredError extends UniLinkError {}
/** The UniLink plan has to change. */
export class PaidPlanRequiredError extends UniLinkError {}
/** None of the requested platforms is connected to the profile. Connect them in the UniLink Dashboard. */
export class NotConnectedError extends UniLinkError {}
/** A safety limit (posts per day / per minute) or a quota is used up. */
export class LimitReachedError extends UniLinkError {}
/** Another post of this account is being published right now. Retryable. */
export class BusyError extends UniLinkError {}
/** UniLink could not check the limits; nothing was posted. Retryable. */
export class UnavailableError extends UniLinkError {}
/** Too many calls per minute, or too many at once. Retryable after `retryAfterSeconds`. */
export class RateLimitedError extends UniLinkError {}
/** Unexpected failure on the UniLink side. */
export class InternalError extends UniLinkError {}
/** The API key is missing, invalid, expired, revoked, bound to one profile, or lacks a scope the tool needs. */
export class AuthenticationError extends UniLinkError {}

const BY_CODE: Record<string, new (init: UniLinkErrorInit) => UniLinkError> = {
  INVALID_ARGUMENT: InvalidArgumentError,
  NOT_FOUND: NotFoundError,
  SOCIAL_PLAN_REQUIRED: SocialPlanRequiredError,
  PAID_PLAN_REQUIRED: PaidPlanRequiredError,
  NOT_CONNECTED: NotConnectedError,
  LIMIT_REACHED: LimitReachedError,
  BUSY: BusyError,
  UNAVAILABLE: UnavailableError,
  RATE_LIMITED: RateLimitedError,
  INTERNAL: InternalError,
  UNAUTHORIZED: AuthenticationError,
  FORBIDDEN: AuthenticationError,
  MISSING_SCOPE: AuthenticationError,
};

/** The typed error for a code: a subclass for the codes above, the base class for any other. */
export function createError(init: UniLinkErrorInit): UniLinkError {
  const Ctor = BY_CODE[init.code] ?? UniLinkError;
  return new Ctor(init);
}
