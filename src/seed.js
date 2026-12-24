import bcrypt from 'bcryptjs';
import { pool } from './db.js';

export const DEMO_PASSWORD = 'Tomato#Demo1';
const DEMO = [
  ['admin', 'admin@tomato.test'], ['customer', 'customer@tomato.test'],
  ['restaurant', 'restaurant@tomato.test'], ['rider', 'rider@tomato.test'],
];

// Runs at startup only when SEED_DEMO=true. Safe to repeat.
export async function seedDemo() {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  for (const [role, email] of DEMO) {
    await pool.query(
      `INSERT INTO users (role, email, password_hash, capacity, lat, lng)
       VALUES ($1,$2,$3,2,12.97,77.59) ON CONFLICT (email) DO NOTHING`, [role, email, hash]);
  }
}
