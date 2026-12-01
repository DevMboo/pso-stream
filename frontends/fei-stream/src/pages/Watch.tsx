import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { FiAlertTriangle, FiCompass, FiLock, FiLogOut, FiMaximize, FiMinimize, FiMonitor, FiRefreshCw, FiUsers, FiVolume2, FiVolumeX, FiWifiOff, FiXCircle } from "react-icons/fi";
import { MdPictureInPictureAlt } from "react-icons/md";
import { api, errorCode } from "../app/api";
import { END_REASON_LABEL } from "../app/format";
import type { AccessDecision, AccessDenial, EndReason, JoinResult, StreamSummary } from "../app/types";
import { Avatar, Spinner, StateBadge, StatePanel } from "../components/ui";
import { browserSupport } from "../stream/capture";
import { StreamSignaling, type SignalEvent } from "../stream/signaling";
import { Viewer, type ViewStats } from "../stream/viewer";

type Phase =
  | { kind: "loading" }
  | { kind: "denied"; reason: AccessDenial }
  | { kind: "unsupported" }
  | { kind: "connecting" }
  | { kind: "watching" }
  | { kind: "ended"; reason: EndReason | null }
  | { kind: "error"; code: string };

const DENIED: Record<AccessDenial, { title: string; text: string }> = {
  "not-found": { title: "Transmissão não encontrada", text: "Este link não corresponde a nenhuma transmissão ativa." },
  ended: { title: "Transmissão encerrada", text: "Esta transmissão já terminou." },
  "not-started": { title: "Aguardando o transmissor", text: "A transmissão ainda não começou. Esta página conecta sozinha quando a imagem estiver disponível." },
  forbidden: { title: "Acesso negado", text: "Você não tem permissão para assistir transmissões neste servidor." },
  "not-in-voice-channel": { title: "Entre no canal de voz", text: "Para assistir, entre no mesmo canal de voz do transmissor no Discord. Esta página tenta novamente sozinha." },
  "viewer-limit": { title: "Limite de espectadores atingido", text: "Esta transmissão já tem o número máximo de espectadores. Tente novamente quando alguém sair." },
  "discord-unavailable": { title: "Discord indisponível", text: "Não foi possível verificar o seu canal de voz agora. Tente novamente em instantes." },
  "not-claimed": { title: "Aguardando o transmissor", text: "A transmissão ainda não foi iniciada." },
};
const RETRYABLE: AccessDenial[] = ["not-started", "not-in-voice-channel", "viewer-limit", "discord-unavailable", "not-claimed"];

export default function Watch() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [stream, setStream] = useState<StreamSummary | null>(null);
  const [link, setLink] = useState<RTCPeerConnectionState | "waiting" | "new">("new");
  const [realtime, setRealtime] = useState<string>("idle");
  const [stats, setStats] = useState<ViewStats | null>(null);
  const [viewerCount, setViewerCount] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);
  const [needsClick, setNeedsClick] = useState(false);
  const [volume, setVolume] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [hasAudio, setHasAudio] = useState(false);
  const [broadcasterAudio, setBroadcasterAudio] = useState<boolean | null>(null);
  const userMuted = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const engine = useRef<{ signaling: StreamSignaling; viewer: Viewer | null } | null>(null);

  const attach = useCallback((media: MediaStream) => {
    const v = videoRef.current;
    if (!v) return;
    if (v.srcObject !== media) v.srcObject = media;
    setHasAudio(media.getAudioTracks().length > 0);
    // called again when the audio track arrives: the browser may refuse audible playback without a click on this page
    if (v.muted && userMuted.current) { void v.play().catch(() => undefined); return; }
    v.muted = false;
    v.play().then(() => setNeedsClick(false)).catch(() => {
      // autoplay with sound was blocked: play muted and ask for one click to turn the sound on
      v.muted = true;
      setMuted(true);
      setNeedsClick(true);
      void v.play().catch(() => undefined);
    });
  }, []);

  const start = useCallback(() => {
    const signaling = new StreamSignaling(id, {
      onJoined: (r: JoinResult) => {
        setStream(r.stream);
        setViewerCount(r.stream.viewerCount);
        if (r.stream.media) setBroadcasterAudio(r.stream.media.audio);
        const st = engine.current!;
        if (!st.viewer) st.viewer = new Viewer(signaling, r.ice, attach, setLink, setStats);
        else st.viewer.setIce(r.ice);
        setPhase({ kind: "watching" });
        void signaling.send("session.ready", {});
      },
      onJoinRefused: (code) => setPhase(code === "ended" ? { kind: "ended", reason: null } : RETRYABLE.includes(code as AccessDenial) || code in DENIED ? { kind: "denied", reason: code as AccessDenial } : { kind: "error", code }),
      onStreamEvent: (e: SignalEvent) => {
        if (e.type === "session.ended") { engine.current?.viewer?.close(); setPhase({ kind: "ended", reason: e.payload.reason ?? null }); }
        else if (e.type === "session.state") setStream((s) => (s ? { ...s, state: e.payload.state } : s));
        else if (e.type === "session.started") setStream(e.payload.stream);
        else if (e.type === "presence.updated") setViewerCount(e.payload.viewerCount);
        else if (e.type === "stream.quality.changed") { setStream((s) => (s ? { ...s, profile: e.payload.profile, media: e.payload.media } : s)); if (e.payload.media) setBroadcasterAudio(!!e.payload.media.audio); }
        else if (e.type === "stream.audio.changed") setBroadcasterAudio(!!e.payload.enabled);
      },
      onPeerEvent: (e: SignalEvent) => {
        const v = engine.current?.viewer;
        if (!v) return;
        const p = e.payload;
        if (e.type === "webrtc.offer") void v.onOffer(p.from, p.epoch, p.sdp).catch(() => undefined);
        else if (e.type === "webrtc.ice-candidate") void v.onCandidate(p.from, p.epoch, { candidate: p.candidate, sdpMid: p.sdpMid, sdpMLineIndex: p.sdpMLineIndex, usernameFragment: p.usernameFragment ?? undefined });
        else if (e.type === "peer.left") v.broadcasterGone();
        else if (e.type === "session.error" && p.code === "replaced") { void signaling.stop(false); v.close(); setPhase({ kind: "error", code: "replaced" }); }
      },
      onConnection: (s) => setRealtime(s),
      onError: (code) => { if (code === "PSO_CHANNEL_FORBIDDEN") setPhase((p) => (p.kind === "watching" || p.kind === "connecting" ? { kind: "error", code } : p)); },
    });
    engine.current = { signaling, viewer: null };
    signaling.start();
  }, [id, attach]);

  // access check first (HTTP), then the real-time connection; refused states that can change are retried every 5 s
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const s = browserSupport();
    if (!s.webrtc) { setPhase({ kind: "unsupported" }); return; }
    const check = async () => {
      try {
        const r = await api.get<{ stream: StreamSummary; access: AccessDecision }>(`/streams/${encodeURIComponent(id)}`);
        if (cancelled) return;
        setStream(r.stream);
        if (r.access.allowed) {
          if (r.access.role === "broadcaster") { navigate(`/broadcast/${encodeURIComponent(id)}`, { replace: true }); return; }
          setPhase({ kind: "connecting" });
          start();
          return;
        }
        if (r.access.reason === "ended") { setPhase({ kind: "ended", reason: r.stream.endReason }); return; }
        setPhase({ kind: "denied", reason: r.access.reason });
        if (RETRYABLE.includes(r.access.reason)) timer = window.setTimeout(() => void check(), 5000);
      } catch (e) {
        if (cancelled) return;
        const code = errorCode(e);
        setPhase(code === "not_found" || code === "http-404" || code === "http-400" ? { kind: "denied", reason: "not-found" } : { kind: "error", code });
      }
    };
    void check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      const st = engine.current;
      engine.current = null;
      st?.viewer?.close();
      void st?.signaling.stop(true);
    };
  }, [id, start, navigate]);

  // technical metrics for diagnostics, every 15 s while receiving (numbers only: no image, no SDP, no address)
  const statsRef = useRef(stats);
  statsRef.current = stats;
  const receiving = link === "connected";
  useEffect(() => {
    if (!receiving) return;
    const timer = setInterval(() => {
      const st = statsRef.current;
      const sig = engine.current?.signaling;
      if (!st || !sig || st.width === 0) return;
      sig.post("stream.stats", {
        role: "viewer", fps: Math.round(Math.min(240, st.fps) * 10) / 10, width: st.width, height: st.height, bitrateKbps: Math.round(st.bitrateBps / 1000),
        packetsLost: Math.min(1e9, st.packetsLost), framesDropped: Math.min(1e9, st.framesDropped), freezes: Math.min(1e6, st.freezes), jitterMs: Math.min(10000, st.jitterMs),
        decoder: (st.decoder ?? "").replace(/[^A-Za-z0-9 ._()/,:+-]/g, "").slice(0, 64), relay: st.relay,
      });
    }, 15_000);
    return () => clearInterval(timer);
  }, [receiving]);

  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  useEffect(() => { if (videoRef.current) videoRef.current.volume = volume; }, [volume]);

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    userMuted.current = v.muted;
    setMuted(v.muted);
    setNeedsClick(false);
    if (!v.muted) void v.play().catch(() => undefined);
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen().catch(() => undefined);
  };
  const pip = () => {
    const v = videoRef.current;
    if (!v) return;
    if (document.pictureInPictureElement) void document.exitPictureInPicture();
    else void v.requestPictureInPicture().catch(() => undefined);
  };
  const leave = async () => {
    const st = engine.current;
    engine.current = null;
    st?.viewer?.close();
    await st?.signaling.stop(true);
    navigate("/");
  };

  const back = <Link to="/" className="btn btn-secondary">Voltar ao início</Link>;
  if (phase.kind === "loading") return <div className="grid flex-1 place-items-center"><Spinner label="Carregando transmissão" /></div>;
  if (phase.kind === "unsupported") return <div className="p-4"><StatePanel icon={FiXCircle} title="Navegador incompatível" tone="text-bad" actions={back}>Este navegador não oferece WebRTC. Use uma versão recente do Chrome, Edge, Firefox ou Safari.</StatePanel></div>;
  if (phase.kind === "ended") return <div className="p-4"><StatePanel icon={FiMonitor} title="Transmissão encerrada" actions={back}>{phase.reason ? END_REASON_LABEL[phase.reason] : "Esta transmissão terminou."}</StatePanel></div>;
  if (phase.kind === "denied") {
    const d = DENIED[phase.reason];
    const icon = phase.reason === "not-found" ? FiCompass : phase.reason === "forbidden" ? FiLock : phase.reason === "viewer-limit" ? FiUsers : FiAlertTriangle;
    return <div className="p-4"><StatePanel icon={icon} title={d.title} tone={phase.reason === "forbidden" ? "text-bad" : "text-warn"} actions={back}><p>{d.text}</p>{stream && phase.reason === "not-in-voice-channel" ? <p className="mt-2">Canal: <strong className="text-fg">{stream.voiceChannel.name}</strong></p> : null}{RETRYABLE.includes(phase.reason) ? <p className="mt-3"><Spinner label="Verificando novamente" /></p> : null}</StatePanel></div>;
  }
  if (phase.kind === "error") {
    const replaced = phase.code === "replaced";
    return <div className="p-4"><StatePanel icon={FiWifiOff} title={replaced ? "Transmissão aberta em outra aba" : "Erro de conexão"} tone="text-warn" actions={<><button type="button" className="btn btn-primary" onClick={() => window.location.reload()}><FiRefreshCw aria-hidden="true" /> Reconectar</button>{back}</>}>{replaced ? "Você abriu esta transmissão em outra página; esta foi desconectada." : "Não foi possível manter a conexão com a transmissão."}</StatePanel></div>;
  }

  const reconnecting = stream?.state === "RECONNECTING" || link === "waiting" || link === "disconnected" || realtime === "reconnecting";
  const connecting = phase.kind === "connecting" || link === "new" || link === "connecting";
  const audioState = broadcasterAudio === false
    ? { text: "Transmissão sem áudio", tone: "text-warn" }
    : !hasAudio ? { text: "Aguardando áudio", tone: "text-muted" }
    : muted ? { text: "Som desativado", tone: "text-warn" }
    : stats && stats.audioBps > 2000 ? { text: "Áudio recebido", tone: "text-ok" }
    : { text: "Áudio conectado", tone: "text-muted" };
  const quality = stats && stats.width > 0 ? `${stats.width}x${stats.height} · ${Math.round(stats.fps)} FPS` : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-black">
      <div ref={stageRef} className="group relative flex min-h-[50vh] flex-1 items-center justify-center bg-black">
        <video ref={videoRef} autoPlay playsInline className="h-full max-h-[calc(100vh-7.5rem)] w-full object-contain" aria-label={`Transmissão de ${stream?.owner.name ?? ""}`} onDoubleClick={toggleFullscreen} />
        {connecting || reconnecting || link === "failed" ? (
          <div className="absolute inset-0 grid place-items-center bg-black/60" role="status" aria-live="polite">
            <div className="flex flex-col items-center gap-3 text-center">
              {link === "failed" ? <FiWifiOff className="h-8 w-8 text-warn" aria-hidden="true" /> : <FiRefreshCw className="h-8 w-8 animate-spin text-muted" aria-hidden="true" />}
              <p className="text-sm font-medium">{link === "failed" ? "Falha na conexão com o transmissor. Tentando novamente…" : reconnecting ? "Reconectando à transmissão…" : "Conectando à transmissão…"}</p>
            </div>
          </div>
        ) : null}
        {needsClick && hasAudio ? (
          <button type="button" onClick={toggleMute} className="absolute inset-0 z-10 grid place-items-center bg-black/40" aria-label="Ativar o som da transmissão">
            <span className="btn btn-primary px-6 py-3 text-base shadow-lg"><FiVolume2 className="h-5 w-5" aria-hidden="true" /> Clique para ativar o som</span>
          </button>
        ) : null}
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-2 bg-gradient-to-t from-black/90 to-transparent px-3 pb-3 pt-10 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100">
          <button type="button" className="icon-btn" onClick={toggleMute} aria-label={muted ? "Ativar som" : "Silenciar"} aria-pressed={muted} disabled={!hasAudio}>{muted || !hasAudio ? <FiVolumeX aria-hidden="true" /> : <FiVolume2 aria-hidden="true" />}</button>
          <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={(e) => { setVolume(Number(e.target.value)); if (videoRef.current && videoRef.current.muted) toggleMute(); }} aria-label="Volume" className="range w-24" disabled={!hasAudio} />
          {!hasAudio ? <span className="text-xs text-muted">Sem áudio</span> : null}
          <div className="ml-auto flex items-center gap-1">
            {document.pictureInPictureEnabled ? <button type="button" className="icon-btn" onClick={pip} aria-label="Picture-in-Picture"><MdPictureInPictureAlt aria-hidden="true" /></button> : null}
            <button type="button" className="icon-btn" onClick={toggleFullscreen} aria-label={fullscreen ? "Sair da tela cheia" : "Tela cheia"}>{fullscreen ? <FiMinimize aria-hidden="true" /> : <FiMaximize aria-hidden="true" />}</button>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-line bg-surface px-4 py-3">
        {stream ? <Avatar src={stream.owner.avatarUrl} name={stream.owner.name} size={36} /> : null}
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{stream?.owner.name}</p>
          <p className="truncate text-xs text-muted">{stream?.voiceChannel.name}</p>
        </div>
        {stream ? <StateBadge state={stream.state} /> : null}
        <span className="flex items-center gap-1.5 text-sm text-muted" title="Espectadores"><FiUsers className="h-4 w-4" aria-hidden="true" />{viewerCount ?? stream?.viewerCount ?? 0}</span>
        <span className="hidden text-xs text-muted sm:inline" aria-label="Qualidade recebida">{quality ?? "Qualidade: aguardando"}</span>
        <span className={`flex items-center gap-1 text-xs ${audioState.tone}`} aria-label="Áudio"><FiVolume2 className="h-3.5 w-3.5" aria-hidden="true" />{audioState.text}</span>
        <span className="hidden text-xs text-muted md:inline" aria-label="Conexão">{link === "connected" ? (stats?.relay ? "Conexão via TURN" : "Conexão direta (P2P)") : "Conectando"}</span>
        <button type="button" className="btn btn-secondary" onClick={() => void leave()}><FiLogOut aria-hidden="true" /> Sair da transmissão</button>
      </div>
    </div>
  );
}
