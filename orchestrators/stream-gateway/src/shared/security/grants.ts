/** What a member of the authorized guild may do, derived on the server from their Discord roles (never from the browser). */
export const SCOPE_WATCH = "stream:watch";
export const SCOPE_BROADCAST = "stream:broadcast";
export const ROLE_ADMIN = "admin";

export interface Grants {
  readonly member: boolean;
  readonly scopes: readonly string[];
  readonly roles: readonly string[];
}

export interface RolePolicy {
  readonly allowedRoleIds: readonly string[];
  readonly broadcasterRoleIds: readonly string[];
  readonly adminRoleIds: readonly string[];
}

export const NO_GRANTS: Grants = Object.freeze({ member: false, scopes: [], roles: [] });

/**
 * @param memberRoleIds the member's role IDs in the authorized guild, or null when the user is not a member
 */
export function computeGrants(memberRoleIds: readonly string[] | null, p: RolePolicy): Grants {
  if (memberRoleIds === null) return NO_GRANTS;
  const has = (ids: readonly string[]) => ids.some((id) => memberRoleIds.includes(id));
  const admin = p.adminRoleIds.length > 0 && has(p.adminRoleIds);
  const allowed = admin || p.allowedRoleIds.length === 0 || has(p.allowedRoleIds);
  if (!allowed) return Object.freeze({ member: true, scopes: [], roles: [] });
  const broadcast = admin || p.broadcasterRoleIds.length === 0 || has(p.broadcasterRoleIds);
  return Object.freeze({
    member: true,
    scopes: broadcast ? [SCOPE_WATCH, SCOPE_BROADCAST] : [SCOPE_WATCH],
    roles: admin ? [ROLE_ADMIN] : [],
  });
}

export const canWatch = (g: Pick<Grants, "scopes">): boolean => g.scopes.includes(SCOPE_WATCH);
export const canBroadcast = (g: Pick<Grants, "scopes">): boolean => g.scopes.includes(SCOPE_BROADCAST);
export const isAdmin = (g: Pick<Grants, "roles">): boolean => g.roles.includes(ROLE_ADMIN);
