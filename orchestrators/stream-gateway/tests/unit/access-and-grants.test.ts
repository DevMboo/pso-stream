import { test } from "node:test";
import assert from "node:assert/strict";
import { decideAccess, type AccessContext } from "../../src/modules/sessions/domain/access-policy";
import { StreamSession } from "../../src/modules/sessions/domain/stream-session";
import { computeGrants, ROLE_ADMIN, SCOPE_BROADCAST, SCOPE_WATCH } from "../../src/shared/security/grants";

const VOICE = "900000000000000001";
const session = (state: StreamSession["state"] = "LIVE") => {
  const s = new StreamSession("sid", "g", VOICE, "Geral", { id: "1", username: "o", displayName: "Owner", avatarUrl: "" }, "720p30", "h", 0, 1000);
  s.state = state;
  return s;
};
const viewer = (id = "2", scopes = [SCOPE_WATCH], roles: string[] = []) => ({ subject: id, scopes, roles });
const ctx = (o: Partial<AccessContext> = {}): AccessContext => ({ maxViewers: 2, requireSameVoiceChannel: true, callerVoiceChannelId: VOICE, canSeeChannel: true, ...o });

test("grants: membership and roles decide the scopes, on the server", () => {
  const policy = { allowedRoleIds: [], broadcasterRoleIds: [], adminRoleIds: ["500000000000000001"] };
  assert.deepEqual(computeGrants(null, policy), { member: false, scopes: [], roles: [] });
  assert.deepEqual(computeGrants([], policy).scopes, [SCOPE_WATCH, SCOPE_BROADCAST]);
  assert.deepEqual(computeGrants(["500000000000000001"], policy).roles, [ROLE_ADMIN]);
  const restricted = { allowedRoleIds: ["600000000000000001"], broadcasterRoleIds: ["700000000000000001"], adminRoleIds: [] };
  assert.deepEqual(computeGrants(["1"], restricted).scopes, []);
  assert.deepEqual(computeGrants(["600000000000000001"], restricted).scopes, [SCOPE_WATCH]);
  assert.deepEqual(computeGrants(["600000000000000001", "700000000000000001"], restricted).scopes, [SCOPE_WATCH, SCOPE_BROADCAST]);
});

test("the owner is the broadcaster only after claiming the link, and needs the broadcast scope", () => {
  assert.deepEqual(decideAccess(session("CREATED"), viewer("1", [SCOPE_WATCH, SCOPE_BROADCAST]), ctx()), { allowed: false, reason: "not-claimed" });
  assert.deepEqual(decideAccess(session("WAITING_CAPTURE"), viewer("1", [SCOPE_WATCH, SCOPE_BROADCAST]), ctx()), { allowed: true, role: "broadcaster" });
  assert.deepEqual(decideAccess(session("LIVE"), viewer("1", [SCOPE_WATCH]), ctx()), { allowed: false, reason: "forbidden" });
});

test("viewers: scope, live state, same voice channel, limit; ended and unknown sessions are refused", () => {
  assert.deepEqual(decideAccess(undefined, viewer(), ctx()), { allowed: false, reason: "not-found" });
  assert.deepEqual(decideAccess(session("ENDED"), viewer(), ctx()), { allowed: false, reason: "ended" });
  assert.deepEqual(decideAccess(session("EXPIRED"), viewer(), ctx()), { allowed: false, reason: "ended" });
  assert.deepEqual(decideAccess(session("WAITING_CAPTURE"), viewer(), ctx()), { allowed: false, reason: "not-started" });
  assert.deepEqual(decideAccess(session(), viewer("2", []), ctx()), { allowed: false, reason: "forbidden" });
  assert.deepEqual(decideAccess(session(), viewer(), ctx({ callerVoiceChannelId: null })), { allowed: false, reason: "not-in-voice-channel" });
  assert.deepEqual(decideAccess(session(), viewer(), ctx({ callerVoiceChannelId: "900000000000000002" })), { allowed: false, reason: "not-in-voice-channel" });
  assert.deepEqual(decideAccess(session(), viewer(), ctx({ callerVoiceChannelId: undefined })), { allowed: false, reason: "discord-unavailable" });
  assert.deepEqual(decideAccess(session(), viewer(), ctx({ callerVoiceChannelId: null, requireSameVoiceChannel: false })), { allowed: true, role: "viewer" });
  assert.deepEqual(decideAccess(session("RECONNECTING"), viewer(), ctx()), { allowed: true, role: "viewer" });
  // administrators may watch without being in the voice channel
  assert.deepEqual(decideAccess(session(), viewer("9", [SCOPE_WATCH], [ROLE_ADMIN]), ctx({ callerVoiceChannelId: null })), { allowed: true, role: "viewer" });
});

test("the viewer limit refuses newcomers but never a viewer who is already watching", () => {
  const s = session();
  s.viewers = [{ userId: "2", name: "a" }, { userId: "3", name: "b" }];
  assert.deepEqual(decideAccess(s, viewer("4"), ctx()), { allowed: false, reason: "viewer-limit" });
  assert.deepEqual(decideAccess(s, viewer("2"), ctx()), { allowed: true, role: "viewer" });
});

test("a stream of a closed voice channel does not exist for members who cannot see that channel (its owner always sees it)", () => {
  assert.deepEqual(decideAccess(session(), viewer(), ctx({ canSeeChannel: false })), { allowed: false, reason: "not-found" });
  assert.deepEqual(decideAccess(session("ENDED"), viewer(), ctx({ canSeeChannel: false })), { allowed: false, reason: "not-found" });
  assert.deepEqual(decideAccess(session(), viewer("9", [SCOPE_WATCH], [ROLE_ADMIN]), ctx({ canSeeChannel: false })), { allowed: false, reason: "not-found" });
  assert.deepEqual(decideAccess(session(), viewer("1", [SCOPE_WATCH, SCOPE_BROADCAST]), ctx({ canSeeChannel: false })), { allowed: true, role: "broadcaster" });
});
