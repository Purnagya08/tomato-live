import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from './auth.js';
import { ApiError, parse } from './errors.js';
import { saveLocation } from './locations.js';
import { acceptOffer, listOffers } from './dispatch.js';
import { pool } from './db.js';
import { publishOrder } from './tracking.js';

export const ridersRouter = Router();

const point = z.object({
  lat: z.number().min(-85).max(85), // Redis GEO cannot store the poles
  lng: z.number().min(-180).max(180),
});

ridersRouter.post('/:id/location', requireRole('rider'), async (req, res) => {
  if (req.params.id !== req.user.sub) {
    throw new ApiError(403, 'FORBIDDEN', 'You can only update your own location');
  }
  const { lat, lng } = parse(point, req.body);
  await saveLocation(req.user.sub, lat, lng);
  // tell anyone tracking this rider's orders; not awaited so pings stay fast
  pool.query("SELECT id FROM orders WHERE rider_id=$1 AND status IN ('READY','PICKED_UP')", [req.user.sub])
    .then(({ rows }) => rows.forEach((o) => publishOrder(o.id, 'location', { lat, lng })))
    .catch((err) => console.error(err.message));
  res.status(204).end();
});

const self = (req, res, next) => {
  if (req.params.id !== req.user.sub) throw new ApiError(403, 'FORBIDDEN', 'Not your account');
  next();
};

ridersRouter.get('/:id/offers', requireRole('rider'), self, async (req, res) => {
  res.json({ offers: await listOffers(req.user.sub) });
});

ridersRouter.post('/:id/offers/:offerId/accept', requireRole('rider'), self, async (req, res) => {
  const offerId = parse(z.string().uuid(), req.params.offerId);
  const result = await acceptOffer(req.user.sub, offerId);
  await publishOrder(result.order_id, 'rider_assigned');
  res.json(result);
});
