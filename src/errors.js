export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}

export function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request', result.error.issues);
  }
  return result.data;
}

export function errorHandler(err, req, res, _next) {
  let { status = 500, code, message, details } = err;
  if (err.type === 'entity.parse.failed') [code, message] = ['INVALID_JSON', 'Malformed JSON body'];
  if (status >= 500) {
    console.error(err);
    [code, message, details] = ['INTERNAL', 'Something went wrong', undefined];
  }
  res.status(status).json({ error: { code: code ?? 'BAD_REQUEST', message, details } });
}
