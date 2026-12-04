// Every error leaves the API in the contract format:
//   { "error": { "code": "UPPER_SNAKE_CASE", "message": "...", "details"?: ... } }
// `details` is optional and carries machine-readable extras (e.g. which fields
// failed validation, or the reasons an invoice is not eligible).

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const errors = {
  validation: (message, details) => new ApiError(400, 'VALIDATION_FAILED', message, details),
  unauthenticated: (message = 'Sign in to continue') => new ApiError(401, 'UNAUTHENTICATED', message),
  forbidden: (message = 'You do not have access to this') => new ApiError(403, 'FORBIDDEN', message),
  notFound: (message = 'Not found') => new ApiError(404, 'NOT_FOUND', message),
  invalidTransition: (message, details) => new ApiError(409, 'INVALID_TRANSITION', message, details),
};

export function notFoundHandler(req, _res, next) {
  next(errors.notFound(`No route for ${req.method} ${req.path}`));
}

// Express recognises error handlers by their four parameters.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err?.type === 'entity.parse.failed') {
    err = errors.validation('The request body is not valid JSON');
  } else if (err?.type === 'entity.too.large') {
    err = new ApiError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large');
  }

  if (err instanceof ApiError) {
    const body = { error: { code: err.code, message: err.message } };
    if (err.details !== undefined) body.error.details = err.details;
    return res.status(err.status).json(body);
  }

  // Unexpected: log it with the request ID, but never leak internals to the client.
  console.error(`[${req.id ?? '-'}]`, err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
}
