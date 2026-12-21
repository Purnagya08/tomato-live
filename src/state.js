// from -> to -> roles allowed to make that move
export const TRANSITIONS = {
  PLACED: { ACCEPTED: ['restaurant', 'admin'], CANCELLED: ['customer', 'restaurant', 'admin'] },
  ACCEPTED: { READY: ['restaurant', 'admin'], CANCELLED: ['restaurant', 'admin'] },
  READY: { PICKED_UP: ['rider', 'admin'], CANCELLED: ['admin'] },
  PICKED_UP: { DELIVERED: ['rider', 'admin'] },
  DELIVERED: {},
  CANCELLED: {},
};
export const STATUSES = Object.keys(TRANSITIONS);

export function checkTransition(from, to, role) {
  const roles = TRANSITIONS[from]?.[to];
  if (!roles) return 'ILLEGAL_TRANSITION';
  return roles.includes(role) ? null : 'FORBIDDEN';
}
