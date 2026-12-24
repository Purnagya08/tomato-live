import { z } from 'zod';
import { tx } from './db.js';
import { sign } from './auth.js';
import { ApiError, parse } from './errors.js';
import { saveLocation } from './locations.js';

const count = z.number().int().min(0).max(500).default(0);
const input = z.object({
  riders: count, restaurants: count, customers: count, admins: count,
  near: z.object({ lat: z.number(), lng: z.number() }),
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

export async function createActors(req, res) {
  const body = parse(input, req.body);
  // admin tokens are for local testing only, never on a public deployment
  if (body.admins && process.env.EVAL_ADMINS !== 'true') throw new ApiError(403, 'FORBIDDEN', 'Admin creation is disabled');
  const out = await tx(async (db) => {
    const make = async (role, n) => {
      const list = [];
      for (let i = 0; i < n; i++) {
        const { rows: [u] } = await db.query(
          'INSERT INTO users (role, capacity, lat, lng) VALUES ($1,$2,$3,$4) RETURNING id, role, capacity',
          [role, body.rider_capacity, body.near.lat, body.near.lng]);
        list.push({ id: u.id, token: sign(u), ...(role === 'rider' && { capacity: u.capacity }) });
      }
      return list;
    };
    return {
      riders: await make('rider', body.riders),
      restaurants: await make('restaurant', body.restaurants),
      customers: await make('customer', body.customers),
      ...(body.admins && { admins: await make('admin', body.admins) }),
    };
  });
  await Promise.all(out.riders.map((r) => saveLocation(r.id, body.near.lat, body.near.lng)));
  res.status(201).json(out);
}
