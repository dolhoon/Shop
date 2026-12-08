export const ROLES = Object.freeze({
  OWNER: "owner",
  STAFF: "staff",
});

export function isOwner(profile) {
  return profile?.role === ROLES.OWNER;
}

export function canViewReports(profile) {
  return isOwner(profile);
}
