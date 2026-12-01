import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { FiActivity, FiAlertTriangle, FiClock, FiImage, FiVolume2, FiLock, FiMonitor, FiMusic, FiRefreshCw, FiSquare, FiUploadCloud, FiUsers, FiWifi, FiXCircle } from "react-icons/fi";
import { api, errorCode } from "../app/api";
import { END_REASON_LABEL, formatBitrate, formatElapsed } from "../app/format";
import { useStreamSession } from "../app/session";
import type { AccessDecision, EndReason, JoinResult, MediaInfo, StreamSummary } from "../app/types";
import { Avatar, ConfirmDialog, Spinner, Stat, StateBadge, StatePanel } from "../components/ui";
import { Broadcaster, type BroadcastStats, type ViewerLink } from "../stream/broadcaster";
import { applyProfile, browserSupport, captureDisplay, CaptureError, mediaInfoOf, snapshotJpeg, stopStream, tuneVideoTrack, watchAudioLevel, type Priority } from "../stream/capture";
import { estimateUploadBps, profileOf, QUALITY_PROFILES, type QualityProfileId } from "../stream/quality";
import { StreamSignaling, type SignalEvent } from "../stream/signaling";

type Phase =
  | { kind: "loading" }
  | { kind: "unsupported"; insecure: boolean }
  | { kind: "denied"; title: string; text: string }
  | { kind: "ready" } // claimed, waiting for the screen to be picked (or already capturing)
  | { kind: "ended"; reason: EndReason | null }
  | { kind: "error"; text: string };

const CAPTURE_ERRORS: Record<string, string> = {
  denied: "O compartilhamento foi cancelado ou a permissão foi negada. Clique em Escolher tela para tentar novamente.",
  unavailable: "A fonte escolhida não está disponível (ela pode ter sido fechada ou estar protegida pelo sistema). Escolha outra.",
  unsupported: "Este navegador não permite compartilhar a tela. Use uma versão recente do Chrome, Edge ou Firefox no computador.",
  insecure: "O compartilhamento de tela exige HTTPS. Peça ao administrador para configurar o endereço seguro do PSO Stream.",
  aborted: "O navegador interrompeu a captura. Tente novamente.",
  unknown: "Não foi possível iniciar a captura. Tente novamente.",
};

/** What to tick in the browser's picker to get sound, by the kind of source that was chosen. */
const AUDIO_HELP: Record<MediaInfo["surface"], string> = {
  browser: "Você escolheu uma aba, mas a opção de áudio não estava marcada. Escolha novamente e marque “Compartilhar áudio da guia” (Share tab audio) antes de clicar em Compartilhar.",
  monitor: "Você escolheu a tela inteira sem o áudio do sistema. Escolha novamente e marque “Compartilhar também o áudio do sistema” (Windows e ChromeOS). No macOS e no Linux o navegador não captura o áudio da tela inteira: escolha a aba que toca o som.",
  window: "O navegador não captura o áudio de uma janela. Escolha novamente a “Tela inteira” marcando “Compartilhar também o áudio do sistema”, ou a aba que toca o som marcando “Compartilhar áudio da guia”.",
  unknown: "O navegador não entregou áudio para esta fonte. Escolha novamente uma aba (marcando “Compartilhar áudio da guia”) ou a tela inteira (marcando “Compartilhar também o áudio do sistema”). Use Chrome ou Edge no computador.",
};

/** Seconds between two home-page previews (the server accepts at most one every 5 s). */
const THUMBNAIL_EVERY_MS = 20_000;
const THUMBNAIL_PREF = "pso-stream.thumbnail";

const PRIORITY_PREF = "pso-stream.priority";

const round1 = (n: number): number => Math.round(Math.max(0, Math.min(240, n)) * 10) / 10;

function readPriorityPref(): Priority {
  try { return localStorage.getItem(PRIORITY_PREF) === "sharp" ? "sharp" : "fluid"; } catch { return "fluid"; }
}

function readThumbnailPref(): boolean {
  try { return localStorage.getItem(THUMBNAIL_PREF) !== "off"; } catch { return true; }
}

const CLAIM_ERRORS: Record<string, { title: string; text: string }> = {
  "not-owner": { title: "Esta transmissão não é sua", text: "O link de compartilhamento é pessoal. Use /stream no Discord para criar a sua." },
  "invalid-token": { title: "Link inválido", text: "Este link de compartilhamento não é válido. Use /stream no Discord para gerar um novo." },
  "token-used": { title: "Link já utilizado", text: "Este link já foi usado. Use /stream no Discord para gerar um novo." },
  "token-expired": { title: "Link expirado", text: "O link de compartilhamento expirou. Use /stream no Discord para gerar um novo." },
  ended: { title: "Transmissão encerrada", text: "Esta sessão já terminou. Use /stream no Discord para criar outra." },
  not_found: { title: "Transmissão não encontrada", text: "Use /stream no Discord para criar uma transmissão." },
};

export default function Broadcast() {
  const { id = "" } = useParams();
  const loc = useLocation();
  const navigate = useNavigate();
  const session = useStreamSession();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [stream, setStream] = useState<StreamSummary | null>(null);
  const [profile, setProfile] = useState<QualityProfileId>("720p30");
  const [wantAudio, setWantAudio] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [audioOn, setAudioOn] = useState(false);
  const [hasAudioTrack, setHasAudioTrack] = useState(false);
  const [viewers, setViewers] = useState<ViewerLink[]>([]);
  const [stats, setStats] = useState<BroadcastStats | null>(null);
  const [realtime, setRealtime] = useState("idle");
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [audioMissing, setAudioMissing] = useState<MediaInfo["surface"] | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [showThumb, setShowThumb] = useState(readThumbnailPref);
  const [priority, setPriority] = useState<Priority>(readPriorityPref);
  const priorityRef = useRef(priority);
  priorityRef.current = priority;
  const pending = useRef<MediaStream | null>(null);
  const stopMeter = useRef<(() => void) | undefined>(undefined);
  const previewRef = useRef<HTMLVideoElement>(null);
  const eng = useRef<{ signaling: StreamSignaling; caster: Broadcaster | null } | null>(null);
  const profileRef = useRef(profile);
  profileRef.current = profile;

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const teardown = useCallback(async (leave: boolean) => {
    const e = eng.current;
    eng.current = null;
    e?.caster?.close();
    await e?.signaling.stop(leave);
    stopMeter.current?.();
    stopMeter.current = undefined;
    stopStream(pending.current);
    pending.current = null;
    setCapturing(false);
    if (previewRef.current) previewRef.current.srcObject = null;
  }, []);

  /** Announce the active capture to the server (LIVE) and connect to every viewer that is already waiting. */
  const goLive = useCallback(async () => {
    const e = eng.current;
    const s = e?.caster?.stream;
    if (!e || !s) return;
    const r = await e.signaling.send<{ viewers: JoinResult["viewers"] }>("session.ready", { media: mediaInfoOf(s), profile: profileRef.current });
    if (!r.ok) { setCaptureError(r.code === "ended" ? "A sessão terminou." : "O servidor recusou o início da transmissão."); return; }
    for (const v of r.viewers) void e.caster!.addViewer(v);
  }, []);

  const startSignaling = useCallback(() => {
    const signaling = new StreamSignaling(id, {
      onJoined: async (r: JoinResult) => {
        setStream(r.stream);
        const e = eng.current!;
        if (!e.caster) { e.caster = new Broadcaster(signaling, r.ice, profileRef.current, setViewers, setStats); void e.caster.setPriority(priorityRef.current); }
        else e.caster.setIce(r.ice);
        if (e.caster.stream) await goLive(); // rejoin after a reconnection while capturing
      },
      onJoinRefused: (code) => setPhase(code === "ended" ? { kind: "ended", reason: null } : { kind: "error", text: "O servidor recusou a conexão desta página à transmissão." }),
      onStreamEvent: (ev: SignalEvent) => {
        if (ev.type === "session.ended") { void teardown(false); setPhase({ kind: "ended", reason: ev.payload.reason ?? null }); }
        else if (ev.type === "session.state") setStream((s) => (s ? { ...s, state: ev.payload.state } : s));
        else if (ev.type === "session.started") setStream(ev.payload.stream);
      },
      onPeerEvent: (ev: SignalEvent) => {
        const c = eng.current?.caster;
        const p = ev.payload;
        if (!c) return;
        if (ev.type === "peer.joined") void c.addViewer(p);
        else if (ev.type === "peer.left") c.removeViewer(p.peerId);
        else if (ev.type === "webrtc.answer") void c.onAnswer(p.from, p.epoch, p.sdp).catch(() => undefined);
        else if (ev.type === "webrtc.ice-candidate") void c.onCandidate(p.from, p.epoch, { candidate: p.candidate, sdpMid: p.sdpMid, sdpMLineIndex: p.sdpMLineIndex, usernameFragment: p.usernameFragment ?? undefined });
        else if (ev.type === "webrtc.restart") void c.restart(p.from);
        else if (ev.type === "session.error" && p.code === "replaced") { void teardown(false); setPhase({ kind: "error", text: "Esta transmissão foi aberta em outra página, que assumiu o compartilhamento." }); }
      },
      onConnection: setRealtime,
      onError: () => undefined,
    });
    eng.current = { signaling, caster: null };
    signaling.start();
  }, [id, goLive, teardown]);

  // claim the private link (first visit) or resume (owner), then connect
  useEffect(() => {
    let cancelled = false;
    const s = browserSupport();
    if (!s.secure || !s.capture || !s.webrtc) { setPhase({ kind: "unsupported", insecure: !s.secure }); return; }
    void (async () => {
      try {
        const r = await api.get<{ stream: StreamSummary; access: AccessDecision }>(`/streams/${encodeURIComponent(id)}`);
        if (cancelled) return;
        setStream(r.stream);
        setProfile(r.stream.profile);
        if (!r.access.allowed && r.access.reason === "not-claimed") {
          const token = new URLSearchParams(loc.search).get("t") ?? undefined;
          const c = await api.post<{ stream: StreamSummary }>(`/streams/${encodeURIComponent(id)}/claim`, token ? { token } : {});
          if (cancelled) return;
          setStream(c.stream);
        } else if (!r.access.allowed) {
          if (r.access.reason === "ended") { setPhase({ kind: "ended", reason: r.stream.endReason }); return; }
          setPhase({ kind: "denied", ...(CLAIM_ERRORS[r.stream.owner.id === session.me?.user.id ? "ended" : "not-owner"]!) });
          return;
        } else if (r.access.role === "viewer") {
          navigate(`/watch/${encodeURIComponent(id)}`, { replace: true });
          return;
        }
        // the single-use token is never kept in the address bar or history
        if (loc.search.includes("t=")) window.history.replaceState(null, "", `/broadcast/${encodeURIComponent(id)}`);
        setPhase({ kind: "ready" });
        startSignaling();
      } catch (e) {
        if (cancelled) return;
        const code = errorCode(e);
        const known = CLAIM_ERRORS[code] ?? (code === "http-404" || code === "http-400" ? CLAIM_ERRORS["not_found"] : undefined);
        setPhase(known ? { kind: "denied", ...known } : { kind: "error", text: "Não foi possível carregar a transmissão." });
      }
    })();
    return () => { cancelled = true; void teardown(true); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // home-page preview: a small frame every 20 s while live (nothing is sent when the broadcaster turns it off)
  const onAir = capturing && stream?.state === "LIVE";
  useEffect(() => {
    if (!onAir || !showThumb) return;
    let stopped = false;
    const send = async () => {
      const e = eng.current;
      const s = e?.caster?.stream;
      if (!e || !s || stopped) return;
      const jpeg = await snapshotJpeg(s, previewRef.current).catch(() => null);
      if (jpeg && !stopped) await e.signaling.send("stream.thumbnail", { jpeg }).catch(() => undefined);
    };
    const first = setTimeout(() => void send(), 1500);
    const timer = setInterval(() => void send(), THUMBNAIL_EVERY_MS);
    return () => { stopped = true; clearTimeout(first); clearInterval(timer); };
  }, [onAir, showThumb]);

  // technical metrics for diagnostics, every 15 s while live (numbers only: no image, no SDP, no address)
  const statsRef = useRef(stats);
  statsRef.current = stats;
  useEffect(() => {
    if (!onAir) return;
    const timer = setInterval(() => {
      const e = eng.current;
      const st = statsRef.current;
      const s = e?.caster?.stream;
      if (!e || !st || !s) return;
      const set = s.getVideoTracks()[0]?.getSettings() ?? {};
      e.signaling.post("stream.stats", {
        role: "broadcaster", profile: profileRef.current, priority: priorityRef.current, surface: mediaInfoOf(s).surface,
        captureFps: round1(st.captureFps), requestedFps: round1(set.frameRate ?? 0), fps: round1(st.fps), width: st.width, height: st.height,
        bitrateKbps: Math.round(st.sentBps / 1000), codec: (st.codec ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 16), encoder: (st.encoder ?? "").replace(/[^A-Za-z0-9 ._()/,:+-]/g, "").slice(0, 64), hardware: st.hardware, gpuH264: st.gpuH264, limitation: ["cpu", "bandwidth", "other"].includes(st.limitation ?? "") ? st.limitation : "none",
      });
    }, 15_000);
    return () => clearInterval(timer);
  }, [onAir]);

  async function toggleThumb() {
    const next = !showThumb;
    setShowThumb(next);
    try { localStorage.setItem(THUMBNAIL_PREF, next ? "on" : "off"); } catch { /* preference not kept */ }
    if (!next) await eng.current?.signaling.send("stream.thumbnail", { jpeg: null }).catch(() => undefined);
  }

  // warn before leaving the page while live
  useEffect(() => {
    if (!capturing) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [capturing]);

  const endStream = useCallback(async () => {
    setConfirmEnd(false);
    try { await api.delete(`/streams/${encodeURIComponent(id)}`); } catch { /* already ended */ }
    await teardown(false);
    setPhase({ kind: "ended", reason: "broadcaster" });
  }, [id, teardown]);

  /** Puts a capture on the air (first time) or swaps the source (already live). */
  async function useMedia(media: MediaStream) {
    const e = eng.current;
    if (!e?.caster) { stopStream(media); return; }
    const wasLive = !!e.caster.stream;
    await e.caster.setProfile(profileRef.current);
    const audioTrack = media.getAudioTracks()[0];
    setHasAudioTrack(!!audioTrack);
    setAudioOn(!!audioTrack);
    setNotice(audioTrack ? null : "Transmitindo sem áudio, por sua escolha.");
    // the browser's own "stop sharing" button ends the stream
    media.getVideoTracks()[0]?.addEventListener("ended", () => { if (eng.current?.caster?.stream === media) void endStream(); });
    await e.caster.setStream(media);
    stopMeter.current?.();
    stopMeter.current = audioTrack ? watchAudioLevel(media, setAudioLevel) : undefined;
    if (!audioTrack) setAudioLevel(0);
    if (previewRef.current) { previewRef.current.srcObject = media; void previewRef.current.play().catch(() => undefined); }
    setCapturing(true);
    if (wasLive) await e.signaling.send("stream.quality.changed", { profile, media: mediaInfoOf(media) });
    else await goLive();
  }

  async function pick() {
    const e = eng.current;
    if (!e?.caster) { setCaptureError("Ainda conectando ao servidor. Aguarde um instante."); return; }
    setPicking(true);
    setCaptureError(null);
    setNotice(null);
    discardPending();
    try {
      const media = await captureDisplay(profile, wantAudio, priority);
      if (wantAudio && media.getAudioTracks().length === 0) {
        // audio is guaranteed by default: a capture without sound does not go on the air unless the broadcaster says so
        pending.current = media;
        setAudioMissing(mediaInfoOf(media).surface);
        return;
      }
      await useMedia(media);
    } catch (err) {
      setCaptureError(CAPTURE_ERRORS[err instanceof CaptureError ? err.kind : "unknown"]!);
    } finally {
      setPicking(false);
    }
  }

  function discardPending() {
    stopStream(pending.current);
    pending.current = null;
    setAudioMissing(null);
  }

  async function goWithoutAudio() {
    const media = pending.current;
    pending.current = null;
    setAudioMissing(null);
    if (media) await useMedia(media);
  }

  async function changeProfile(p: QualityProfileId) {
    setProfile(p);
    profileRef.current = p;
    const e = eng.current;
    // the encoders follow the profile even before a screen is picked (otherwise they keep the initial profile's FPS and bitrate caps)
    await e?.caster?.setProfile(p);
    if (!e?.caster?.stream) return;
    await applyProfile(e.caster.stream, p, priority);
    await e.signaling.send("stream.quality.changed", { profile: p, media: mediaInfoOf(e.caster.stream) });
  }

  async function changePriority(p: Priority) {
    setPriority(p);
    try { localStorage.setItem(PRIORITY_PREF, p); } catch { /* preference not kept */ }
    const c = eng.current?.caster;
    if (!c) return;
    if (c.stream) tuneVideoTrack(c.stream, profile, p);
    await c.setPriority(p);
  }

  async function toggleAudio() {
    const e = eng.current;
    const track = e?.caster?.stream?.getAudioTracks()[0];
    if (!e || !track) { setWantAudio((w) => !w); return; }
    track.enabled = !track.enabled;
    setAudioOn(track.enabled);
    await e.signaling.send("stream.audio.changed", { enabled: track.enabled });
  }

  const back = <Link to="/" className="btn btn-secondary">Voltar ao início</Link>;
  if (phase.kind === "loading") return <div className="grid place-items-center p-16"><Spinner label="Preparando a transmissão" /></div>;
  if (phase.kind === "unsupported") return <StatePanel icon={FiXCircle} title={phase.insecure ? "Conexão não segura" : "Navegador incompatível"} tone="text-bad" actions={back}>{phase.insecure ? CAPTURE_ERRORS["insecure"] : CAPTURE_ERRORS["unsupported"]}</StatePanel>;
  if (phase.kind === "denied") return <StatePanel icon={FiLock} title={phase.title} tone="text-warn" actions={back}>{phase.text}</StatePanel>;
  if (phase.kind === "ended") return <StatePanel icon={FiMonitor} title="Transmissão encerrada" actions={back}>{phase.reason ? END_REASON_LABEL[phase.reason] : "A transmissão terminou."} Os espectadores foram desconectados.</StatePanel>;
  if (phase.kind === "error") return <StatePanel icon={FiAlertTriangle} title="Erro de conexão" tone="text-warn" actions={<><button type="button" className="btn btn-primary" onClick={() => window.location.reload()}><FiRefreshCw aria-hidden="true" /> Recarregar</button>{back}</>}>{phase.text}</StatePanel>;

  const live = stream?.state === "LIVE" || stream?.state === "RECONNECTING";
  const startedAt = stream?.startedAt ? Date.parse(stream.startedAt) : null;
  const deadline = stream && stream.state === "WAITING_CAPTURE" && session.me ? Date.parse(stream.createdAt) + session.me.settings.captureTimeoutSeconds * 1000 : null;
  const audioShared = capturing ? audioOn && hasAudioTrack : wantAudio;
  const estimate = estimateUploadBps(profile, Math.max(viewers.length, 1), audioShared);
  const connected = viewers.filter((v) => v.state === "connected").length;
  const maxViewers = stream?.maxViewers ?? session.me?.settings.maxViewers ?? 5;

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
      <section className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h1 className="text-lg font-semibold">Sua transmissão</h1>
          {stream ? <StateBadge state={stream.state} /> : null}
          {live && startedAt ? <span className="font-mono text-sm tabular-nums text-muted" aria-label="Tempo de transmissão">{formatElapsed(now - startedAt)}</span> : null}
          {deadline && !capturing ? <span className="flex items-center gap-1 text-sm text-warn"><FiClock aria-hidden="true" /> Escolha a tela em {formatElapsed(deadline - now)}</span> : null}
        </div>
        <div className="relative aspect-video w-full overflow-hidden rounded-pso border border-line bg-black">
          <video ref={previewRef} muted autoPlay playsInline className="h-full w-full object-contain" aria-label="Pré-visualização da sua tela" />
          {!capturing ? (
            <div className="absolute inset-0 grid place-items-center p-6 text-center">
              <div className="flex max-w-md flex-col items-center gap-3">
                <FiMonitor className="h-10 w-10 text-muted" aria-hidden="true" />
                <p className="font-medium">Escolha o que você quer compartilhar</p>
                <p className="text-sm text-muted">Monitor inteiro, uma janela ou uma aba do navegador. O navegador pedirá a sua confirmação. O anúncio no Discord só é publicado quando a imagem estiver ativa.</p>
              </div>
            </div>
          ) : null}
          {capturing && live ? <span className="absolute left-3 top-3 flex items-center gap-2 rounded bg-black/70 px-2 py-1 text-xs font-bold uppercase text-white"><span className="live-dot" aria-hidden="true" />Ao vivo</span> : null}
        </div>
        {captureError ? <p role="alert" className="mt-3 rounded-pso border border-bad/40 bg-bad/10 p-3 text-sm">{captureError}</p> : null}
        {notice ? <p role="status" className="mt-3 rounded-pso border border-warn/40 bg-warn/10 p-3 text-sm">{notice}</p> : null}
        {audioMissing ? (
          <div role="alert" className="mt-3 rounded-pso border border-bad/50 bg-bad/10 p-4">
            <p className="flex items-center gap-2 font-semibold"><FiVolume2 aria-hidden="true" /> A captura veio sem áudio</p>
            <p className="mt-1 text-sm">{AUDIO_HELP[audioMissing]}</p>
            <div className="mt-3 flex flex-wrap gap-3">
              <button type="button" className="btn btn-primary" onClick={() => void pick()} disabled={picking}><FiMonitor aria-hidden="true" /> Escolher novamente com áudio</button>
              <button type="button" className="btn btn-ghost" onClick={() => void goWithoutAudio()}>Transmitir sem áudio</button>
            </div>
          </div>
        ) : null}
        {capturing && hasAudioTrack ? (
          <div className="mt-3 flex items-center gap-3 text-sm" aria-live="off">
            <FiVolume2 className="text-muted" aria-hidden="true" />
            <span className="text-muted">Sinal de áudio</span>
            <span className="h-2 w-40 overflow-hidden rounded bg-surface-2" role="meter" aria-label="Nível do áudio transmitido" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(audioLevel * 100)}>
              <span className="block h-full bg-ok transition-[width] duration-200" style={{ width: `${Math.round((audioOn ? audioLevel : 0) * 100)}%` }} />
            </span>
            <span className="text-xs text-muted">{!audioOn ? "desativado" : audioLevel > 0.02 ? "som detectado" : "silêncio (toque algo para testar)"}</span>
          </div>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-primary" onClick={() => void pick()} disabled={picking || realtime !== "connected" || !eng.current?.caster}><FiMonitor aria-hidden="true" /> {picking ? "Aguardando o navegador…" : capturing ? "Trocar fonte" : "Escolher tela"}</button>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">Qualidade</span>
            <select value={profile} onChange={(e) => void changeProfile(e.target.value as QualityProfileId)} className="rounded-pso border border-line bg-surface-2 px-2 py-2 text-sm text-fg">
              {QUALITY_PROFILES.map((p) => <option key={p.id} value={p.id}>{p.label}: {p.height}p {p.fps} FPS ({formatBitrate(p.videoBitrate)})</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm" title="O que o navegador preserva quando o processador ou o upload não dão conta">
            <span className="text-muted">Prioridade</span>
            <select value={priority} onChange={(e) => void changePriority(e.target.value as Priority)} className="rounded-pso border border-line bg-surface-2 px-2 py-2 text-sm text-fg">
              <option value="fluid">Fluidez (FPS estável)</option>
              <option value="sharp">Nitidez (texto e código)</option>
            </select>
          </label>
          <button type="button" role="switch" aria-checked={audioShared} onClick={() => void toggleAudio()} disabled={capturing && !hasAudioTrack} className={`btn ${audioShared ? "btn-secondary" : "btn-ghost"}`} title={capturing && !hasAudioTrack ? "Esta fonte não tem áudio" : undefined}>
            <FiMusic aria-hidden="true" /> {capturing ? (hasAudioTrack ? (audioOn ? "Áudio ativado" : "Áudio desativado") : "Sem áudio na fonte") : wantAudio ? "Compartilhar áudio: sim" : "Compartilhar áudio: não"}
          </button>
          <button type="button" role="switch" aria-checked={showThumb} onClick={() => void toggleThumb()} className={`btn ${showThumb ? "btn-secondary" : "btn-ghost"}`} title="Uma imagem pequena da sua tela, atualizada a cada 20 s, na página inicial do PSO Stream">
            <FiImage aria-hidden="true" /> {showThumb ? "Prévia na página inicial: sim" : "Prévia na página inicial: não"}
          </button>
          <button type="button" className="btn btn-danger ml-auto" onClick={() => (capturing || live ? setConfirmEnd(true) : void endStream())}><FiSquare aria-hidden="true" /> Encerrar transmissão</button>
        </div>
        <p className="mt-3 text-xs text-muted">Para transmitir com som, marque a opção de áudio na janela do navegador: “Compartilhar áudio da guia” para uma aba, ou “Compartilhar também o áudio do sistema” para a tela inteira (Windows). Janelas não têm áudio. O áudio é o da fonte escolhida, nunca o microfone.</p>
      </section>

      <aside className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
          <Stat icon={FiUsers} label="Espectadores" value={`${viewers.length} de ${maxViewers}${viewers.length ? ` (${connected} conectados)` : ""}`} />
          <Stat icon={FiUploadCloud} label="Upload estimado" value={`≈ ${formatBitrate(estimate)}${viewers.length > 1 ? ` para ${viewers.length}` : viewers.length === 1 ? " para 1" : " por espectador"}`} />
          <Stat icon={FiActivity} label="Enviando agora" value={stats && capturing ? `${formatBitrate(stats.sentBps)}${stats.width ? ` · ${stats.width}x${stats.height} ${Math.round(stats.fps)} FPS` : ""}` : "—"} />
          <Stat icon={FiMonitor} label="Captura e codificador" value={stats && capturing && (stats.captureFps || stats.codec) ? `${stats.captureFps ? `captura ${Math.round(stats.captureFps)} FPS` : ""}${stats.codec ? ` · ${stats.codec}` : ""}${stats.hardware === true ? " (GPU)" : stats.hardware === false ? " (processador)" : ""}` : "—"} />
          <Stat icon={FiWifi} label="Conexão" value={realtime === "connected" ? "Servidor conectado" : realtime === "reconnecting" ? "Reconectando ao servidor…" : "Conectando…"} />
        </div>
        {stats && capturing && stats.captureFps > 0 && stats.captureFps < profileOf(profile).fps * 0.6 && !stats.limitation ? (
          <p className="rounded-pso bg-warn/10 p-2 text-xs text-warn">
            A captura está entregando só {Math.round(stats.captureFps)} FPS: o gargalo está antes da transmissão. Em jogos, use o modo
            janela sem bordas (não tela cheia exclusiva), deixe a aceleração de hardware do navegador ligada e, se possível, limite o FPS do jogo
            para sobrar GPU. Tela parada também reduz a captura, e isso é normal.
          </p>
        ) : null}
        {stats?.limitation ? (
          <p className="rounded-pso bg-warn/10 p-2 text-xs text-warn">
            {stats.limitation === "cpu"
              ? `O processador está no limite: em P2P o navegador codifica uma cópia para cada espectador (${viewers.length || 1} agora).`
              : stats.limitation === "bandwidth"
                ? `O upload está no limite: cada espectador recebe a própria cópia (≈ ${formatBitrate(estimate)} no total).`
                : `Qualidade limitada pelo navegador (${stats.limitation}).`}
            {priority === "fluid" ? " A resolução é reduzida para manter o FPS." : " O FPS é reduzido para manter a nitidez."} Para estabilizar, escolha um perfil menor (por exemplo 720p).
          </p>
        ) : null}
        <p className="text-xs text-muted">Em P2P cada espectador recebe uma cópia: o upload cresce com o número de espectadores. Perfil atual: {profileOf(profile).label}, meta de {formatBitrate(profileOf(profile).videoBitrate)} por espectador (meta, não garantia).</p>
        <div className="card p-3">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">Assistindo</h2>
          {viewers.length === 0 ? <p className="mt-2 text-sm text-muted">Ninguém ainda.</p> : (
            <ul className="mt-2 space-y-2">
              {viewers.map((v) => (
                <li key={v.peerId} className="flex items-center gap-2 text-sm">
                  <Avatar src={v.avatarUrl} name={v.name} size={24} />
                  <span className="min-w-0 flex-1 truncate">{v.name}</span>
                  <span className={`text-xs ${v.state === "connected" ? "text-ok" : v.state === "failed" ? "text-bad" : "text-muted"}`}>{v.state === "connected" ? (v.relay ? "TURN" : "P2P") : v.state === "failed" ? "falhou" : "conectando"}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {stream ? <p className="flex items-center gap-2 text-xs text-muted"><Avatar src={stream.owner.avatarUrl} name={stream.owner.name} size={20} />Canal de voz: {stream.voiceChannel.name}</p> : null}
        {stream?.privateChannel ? (
          <p className="flex items-start gap-2 rounded-pso border border-line bg-surface-2 p-2 text-xs text-muted">
            <FiLock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Canal de voz fechado: esta transmissão e a prévia só aparecem para quem tem acesso a {stream.voiceChannel.name}. O anúncio vai para o chat do próprio canal.
          </p>
        ) : null}
      </aside>

      <ConfirmDialog open={confirmEnd} title="Encerrar a transmissão?" confirmLabel="Encerrar" danger onConfirm={() => void endStream()} onCancel={() => setConfirmEnd(false)}>
        Todos os espectadores serão desconectados e o anúncio no Discord será marcado como encerrado.
      </ConfirmDialog>
    </div>
  );
}
