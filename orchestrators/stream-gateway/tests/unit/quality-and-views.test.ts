import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { estimateUploadBps, profileOf, QUALITY_PROFILES } from "../../src/shared/quality";
import { StreamSession } from "../../src/modules/sessions/domain/stream-session";
import { endedAnnouncement, formatDuration, liveAnnouncement, plain, staleAnnouncement } from "../../src/modules/discord/views/stream-views";
import { commandDefinitions, toMessageOptions } from "../../src/modules/discord/driver/discordjs-driver";

const EMOJI = /\p{Extended_Pictographic}/u;

// bitrates raised after field measurements: games at 1080p60 with software VP8 hit the former 6 Mbit/s cap and dropped to 720p
test("quality profiles (targets, not guarantees)", () => {
  assert.deepEqual(QUALITY_PROFILES.map((p) => [p.id, p.height, p.fps, p.videoBitrate]), [
    ["480p30", 480, 30, 1_000_000], ["720p30", 720, 30, 2_500_000], ["720p60", 720, 60, 5_000_000],
    ["1080p30", 1080, 30, 5_000_000], ["1080p60", 1080, 60, 10_000_000], ["1440p60", 1440, 60, 16_000_000],
  ]);
  assert.equal(profileOf("720p30").label, "Padrão");
  assert.equal(estimateUploadBps("720p30", 5, false), 12_500_000, "P2P upload grows with each viewer");
  assert.equal(estimateUploadBps("720p30", 2, true), 2 * 2_628_000);
});

test("the FEI's copy of the quality profiles is identical to the server's", () => {
  const server = readFileSync(resolve(__dirname, "../../src/shared/quality.ts"), "utf8");
  const fei = readFileSync(resolve(__dirname, "../../../../frontends/fei-stream/src/stream/quality.ts"), "utf8");
  const body = (s: string) => s.slice(s.indexOf("export const QUALITY_PROFILE_IDS"));
  assert.equal(body(fei), body(server));
});

const live = () => {
  const s = new StreamSession("abcDEF0123456789abcd", "g", "900000000000000001", "Geral", { id: "1", username: "ana", displayName: "Ana *bold*", avatarUrl: "https://cdn.discordapp.com/embed/avatars/1.png" }, "720p30", "h", Date.UTC(2026, 0, 1, 20), 1000);
  s.state = "LIVE";
  s.startedAt = Date.UTC(2026, 0, 1, 20);
  s.media = { width: 1920, height: 1080, fps: 30, audio: true, surface: "monitor" };
  s.viewers = [{ userId: "2", name: "B" }];
  return s;
};

test("live announcement: name, avatar, voice channel, state, native timestamps, viewers, real quality and the watch button", () => {
  const v = liveAnnouncement(live(), "https://stream.example.com", 5);
  const text = JSON.stringify(v);
  assert.equal(EMOJI.test(text), false, "no emoji");
  assert.equal(v.embed!.author!.name, "Ana *bold*");
  assert.match(v.embed!.description!, /Ana \\\*bold\\\*/, "markdown in names is neutralized");
  assert.ok(v.embed!.fields.some((f) => f.name === "Canal de voz" && f.value === "<#900000000000000001>"));
  assert.ok(v.embed!.fields.some((f) => f.name === "Início" && /<t:\d+:t> \(<t:\d+:R>\)/.test(f.value)));
  assert.ok(v.embed!.fields.some((f) => f.name === "Espectadores" && f.value === "1 de 5"));
  assert.ok(v.embed!.fields.some((f) => f.name === "Qualidade" && f.value.startsWith("1920x1080 a 30 FPS")));
  assert.deepEqual(v.button, { label: "Assistir transmissão", url: "https://stream.example.com/watch/abcDEF0123456789abcd" });
  const o = toMessageOptions(v);
  assert.deepEqual(o.allowedMentions, { parse: [] }, "the bot never pings anyone");
  assert.equal(o.components?.length, 1);
});

test("ended and stale announcements remove the button and show the duration", () => {
  const s = live();
  s.state = "ENDED";
  s.endReason = "broadcaster";
  s.endedAt = s.startedAt! + 65 * 60_000;
  const v = endedAnnouncement(s);
  assert.equal(v.button, null);
  assert.deepEqual(toMessageOptions(v).components, []);
  assert.ok(v.embed!.fields.some((f) => f.name === "Duração" && f.value === "1 h 05 min"));
  assert.equal(staleAnnouncement("Ana", "900000000000000001", 0).button, null);
  assert.equal(formatDuration(42_000), "42 s");
  assert.equal(formatDuration(125_000), "2 min 05 s");
  assert.equal(plain("@everyone <@1>"), "\\@everyone \\<\\@1\\>");
});

test("slash commands: the five commands, guild-only, member picker instead of typed IDs", () => {
  const defs = commandDefinitions() as Array<{ name: string; contexts?: number[]; options?: Array<{ name: string; type: number }> }>;
  assert.deepEqual(defs.map((d) => d.name), ["stream", "stream-stop", "streams", "stream-status", "stream-help"]);
  for (const d of defs) assert.deepEqual(d.contexts, [0]);
  assert.deepEqual(defs[1]!.options?.map((o) => [o.name, o.type]), [["membro", 6]]);
});
