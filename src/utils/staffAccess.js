// Client-side view of a team member's permissions. This only decides what to SHOW — the
// server enforces every one of these on every request (backend/config/staffAccess.js).

export const isStaffUser = (user) => !!(user && user.isStaff);

// Owners can do everything; team members need the specific permission.
export function can(user, key) {
  if (!isStaffUser(user)) return true;
  return !!(user.staff && user.staff.permissions && user.staff.permissions[key]);
}

// A sidebar tab is visible if they hold any permission inside it. Help is always open.
export function canSeeTab(user, tabId) {
  if (!isStaffUser(user)) return true;
  if (tabId === 'help') return true;
  const perms = (user.staff && user.staff.permissions) || {};
  return Object.keys(perms).some(k => perms[k] && k.startsWith(`${tabId}.`));
}

// For a booking made by someone else, `edit`/`delete` need the "any booking" permission;
// for their own they need the "own" one.
export function canOnBooking(user, action /* 'edit' | 'delete' */, booking) {
  if (!isStaffUser(user)) return true;
  if (can(user, `booking-calendar.${action}_all`)) return true;
  if (!can(user, `booking-calendar.${action}_own`)) return false;
  return !!booking && booking.created_by_staff_id != null && booking.created_by_staff_id === user.staff.id;
}

export const FIRST_VIEW_ORDER = ['booking-calendar', 'overview', 'customers-leads', 'help'];
export function firstAllowedView(user) {
  return FIRST_VIEW_ORDER.find(v => canSeeTab(user, v)) || 'help';
}
