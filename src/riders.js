import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from './auth.js';
import { ApiError, parse } from './errors.js';
import { saveLocation } from './locations.js';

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
  res.status(204).end();
});
