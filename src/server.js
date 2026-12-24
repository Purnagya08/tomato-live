import express from 'express';
import { config } from './config.js';
import { migrate } from './db.js';
import { authRouter } from './auth.js';
import { ordersRouter } from './orders.js';
import { webhook } from './payments.js';
import { createActors } from './eval.js';
import { ridersRouter } from './riders.js';
import { sweepOffline } from './locations.js';
import { startDispatch } from './dispatch.js';
import { supportRouter } from './support.js';
import { docsRouter } from './docs.js';
import { ApiError, errorHandler } from './errors.js';

const app = express();
// must come before express.json(): the signature covers the raw bytes
app.post('/api/payments/webhook', express.raw({ type: '*/*' }), webhook);
app.use(express.json({ limit: '32kb' }));
app.use('/api/auth', authRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/riders', ridersRouter);
app.use('/api/support', supportRouter);
app.use('/docs', docsRouter);
if (config.evalHooks) app.post('/api/eval/actors', createActors);
app.use(() => { throw new ApiError(404, 'NOT_FOUND', 'Route not found'); });
app.use(errorHandler);

await migrate();
startDispatch();
setInterval(() => sweepOffline().catch((err) => console.error(err.message)), 5000);
app.listen(config.port, (err) => {
  if (err) throw err;
  console.log(`Listening on :${config.port}`);
});
