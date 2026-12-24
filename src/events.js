// Append-only history of what happened to an order and when. Support answers come from this.
export const logEvent = (db, orderId, type, detail = {}) => db.query(
  'INSERT INTO order_events (order_id, type, detail) VALUES ($1,$2,$3)',
  [orderId, type, JSON.stringify(detail)]);

export const loadEvents = async (db, orderId) => (await db.query(
  'SELECT type, detail, at FROM order_events WHERE order_id=$1 ORDER BY at, id', [orderId])).rows;
