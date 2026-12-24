const bearer = [{ bearerAuth: [] }];
const uuid = { type: 'string', format: 'uuid' };
const body = (properties, required) => ({ required: true, content: { 'application/json': { schema: { type: 'object', required, properties } } } });
const idParam = (name = 'id') => ({ name, in: 'path', required: true, schema: uuid });
const op = (summary, extra = {}) => ({ summary, responses: { 200: { description: 'OK' }, default: { $ref: '#/components/responses/Error' } }, ...extra });
const point = { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' } } };

export const spec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API', version: '1.0.0',
    description: 'Order dispatch and live tracking. Every error uses `{"error":{"code","message","details"}}`.',
  },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    responses: { Error: { description: 'Error', content: { 'application/json': { schema: { type: 'object', properties: {
      error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} } } } } } } } },
  },
  paths: {
    '/api/auth/register': { post: op('Register a customer, restaurant or rider', { requestBody: body({
      email: { type: 'string' }, password: { type: 'string', minLength: 8 }, role: { enum: ['customer', 'restaurant', 'rider'] } }, ['email', 'password', 'role']) }) },
    '/api/auth/login': { post: op('Log in and get a JWT', { requestBody: body({ email: { type: 'string' }, password: { type: 'string' } }, ['email', 'password']) }) },
    '/api/orders': { post: op('Create an order (customer). Repeats with the same Idempotency-Key return the same order', {
      security: bearer,
      parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }],
      requestBody: body({
        restaurant_id: uuid, drop: point,
        items: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'integer' }, price: { type: 'integer', description: 'smallest currency unit' } } } },
      }, ['restaurant_id', 'items', 'drop']),
      responses: { 201: { description: 'Created' }, 200: { description: 'Repeat of an earlier request' }, 409: { description: 'Key reused with a different body' } } }) },
    '/api/orders/{id}': { get: op('Get an order (its customer, restaurant, rider, or admin)', { security: bearer, parameters: [idParam()] }) },
    '/api/orders/{id}/status': { post: op('Move an order along. Illegal moves return 409', { security: bearer, parameters: [idParam()],
      requestBody: body({ status: { enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] } }, ['status']) }) },
    '/api/orders/{id}/track': { get: op('Live tracking stream (server-sent events). Browsers may pass ?token=', {
      security: bearer, parameters: [idParam(), { name: 'token', in: 'query', schema: { type: 'string' } }],
      responses: { 200: { description: 'text/event-stream: snapshot, status, rider_assigned, location', content: { 'text/event-stream': {} } } } }) },
    '/api/payments/webhook': { post: op('Signed payment event. Header: X-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">', {
      parameters: [{ name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' } }],
      requestBody: body({ id: { type: 'string' }, type: { enum: ['payment.succeeded'] },
        data: { type: 'object', properties: { order_id: uuid, amount: { type: 'integer' } } } }, ['id', 'type', 'data']) }) },
    '/api/riders/{id}/location': { post: op('Rider location ping (every 5 s). 60 s of silence = offline', { security: bearer, parameters: [idParam()],
      requestBody: body({ lat: { type: 'number' }, lng: { type: 'number' } }, ['lat', 'lng']), responses: { 204: { description: 'Saved' } } }) },
    '/api/riders/{id}/offers': { get: op('Live offers for this rider', { security: bearer, parameters: [idParam()] }) },
    '/api/riders/{id}/offers/{offerId}/accept': { post: op('Accept an offer. 409 OFFER_EXPIRED after 30 s', { security: bearer, parameters: [idParam(), idParam('offerId')] }) },
    '/api/support/ask': { post: op('Ask about an order. Answers come from tool calls on real data', { security: bearer,
      requestBody: body({ question: { type: 'string' }, order_id: uuid }, ['question']) }) },
    '/api/support/delays': { get: op('Admin: delayed in-flight orders with the step that went wrong', { security: bearer }) },
    '/api/eval/actors': { post: op('Test hook (only when EVAL_HOOKS=true): create riders, restaurants, customers', {
      requestBody: body({ riders: { type: 'integer' }, restaurants: { type: 'integer' }, customers: { type: 'integer' },
        near: point, rider_capacity: { type: 'integer' } }, ['near']) }) },
  },
};
