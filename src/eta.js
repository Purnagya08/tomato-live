const EARTH_KM = 6371;
const SPEED_KMH = 20; // average city bike speed
const ROAD_FACTOR = 1.3; // roads are longer than the straight line

export function haversineKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

// Before pickup the rider still has to reach the restaurant, then the customer.
export function etaSeconds(status, rider, shop, drop) {
  const km = status === 'PICKED_UP' || shop?.lat == null
    ? haversineKm(rider, drop)
    : haversineKm(rider, shop) + haversineKm(shop, drop);
  return Math.round((km * ROAD_FACTOR / SPEED_KMH) * 3600);
}
