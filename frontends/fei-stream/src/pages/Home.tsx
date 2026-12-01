import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FiAlertTriangle, FiEye, FiMonitor, FiRadio, FiUsers, FiVolume2 } from "react-icons/fi";
import { api, errorCode } from "../app/api";
import { useStreamSession } from "../app/session";
import type { StreamSummary } from "../app/types";
import { formatElapsed } from "../app/format";
import { Avatar, Spinner, StateBadge, StatePanel } from "../components/ui";

const CREATE_ERRORS: Record<string, string> = {
  "not-in-voice-channel": "Entre em um canal de voz do servidor antes de compartilhar a tela.",
  "discord-unavailable": "O bot do Discord está desconectado; não é possível verificar o seu canal de voz agora.",
  "user-limit": "Você já tem uma transmissão ativa.",
  "global-limit": "O limite de transmissões simultâneas do servidor foi atingido.",
};

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(t); }, [intervalMs]);
  return now;
}

/** Active streams and the "share my screen" entry point. Refreshed every 15 s while the page is visible (no aggressive polling). */
export default function Home() {
  const session = useStreamSession();
  const navigate = useNavigate();
  const [streams, setStreams] = useState<StreamSummary[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const now = useNow(1000);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ streams: StreamSummary[] }>("/streams");
      setStreams(r.streams);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    if (session.status !== "signed-in") return;
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 15_000);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [session.status, load]);

  async function share() {
    setCreating(true);
    setCreateError(null);
    try {
      const r = await api.post<{ stream: StreamSummary }>("/streams", {});
      navigate(`/broadcast/${encodeURIComponent(r.stream.id)}`);
    } catch (e) {
      const code = errorCode(e);
      if (code === "user-limit") {
        const mine = streams?.find((s) => s.owner.id === session.me?.user.id);
        if (mine) { navigate(`/broadcast/${encodeURIComponent(mine.id)}`); return; }
      }
      setCreateError(CREATE_ERRORS[code] ?? "Não foi possível criar a transmissão.");
    } finally {
      setCreating(false);
    }
  }

  if (!session.me) return null;
  const mine = streams?.find((s) => s.owner.id === session.me!.user.id);

  return (
    <div>
      <section className="flex flex-wrap items-center gap-4">
        <Avatar src={session.me.user.avatarUrl} name={session.me.user.name} size={48} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold">Olá, {session.me.user.name}</h1>
          <p className="text-sm text-muted">Transmissões do servidor. Use o canal de voz do Discord para conversar.</p>
        </div>
        {session.canBroadcast ? (
          mine ? (
            <Link to={`/broadcast/${encodeURIComponent(mine.id)}`} className="btn btn-primary"><FiRadio aria-hidden="true" /> Abrir minha transmissão</Link>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => void share()} disabled={creating}><FiMonitor aria-hidden="true" /> {creating ? "Criando…" : "Compartilhar tela"}</button>
          )
        ) : null}
      </section>
      {createError ? <p role="alert" className="mt-4 rounded-pso border border-warn/40 bg-warn/10 p-3 text-sm">{createError}</p> : null}

      <h2 className="mt-8 text-sm font-semibold uppercase tracking-wide text-muted">Transmissões ativas</h2>
      {streams === null && !loadError ? <div className="p-10 text-center"><Spinner label="Carregando transmissões" /></div> : null}
      {loadError && streams === null ? (
        <StatePanel icon={FiAlertTriangle} title="Erro de conexão" tone="text-warn" actions={<button type="button" className="btn btn-secondary" onClick={() => void load()}>Tentar novamente</button>}>Não foi possível carregar as transmissões.</StatePanel>
      ) : null}
      {streams && streams.length === 0 ? (
        <div className="card mt-3 flex flex-col items-center gap-2 p-10 text-center">
          <FiMonitor className="h-8 w-8 text-muted" aria-hidden="true" />
          <p className="font-medium">Ninguém está compartilhando a tela agora</p>
          <p className="max-w-md text-sm text-muted">Quando alguém iniciar uma transmissão, ela aparecerá aqui e no canal de anúncios do Discord.{session.canBroadcast ? " Para começar, entre em um canal de voz e clique em Compartilhar tela, ou use /stream no Discord." : ""}</p>
        </div>
      ) : null}
      {streams && streams.length > 0 ? (
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {streams.map((s) => {
            const own = s.owner.id === session.me!.user.id;
            const since = s.startedAt ? formatElapsed(now - Date.parse(s.startedAt)) : null;
            return (
              <li key={s.id} className="card flex flex-col gap-4 p-4">
                <div className="flex items-center gap-3">
                  <Avatar src={s.owner.avatarUrl} name={s.owner.name} size={40} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{s.owner.name}{own ? <span className="ml-2 text-xs font-normal text-muted">(você)</span> : null}</p>
                    <p className="flex items-center gap-1 truncate text-sm text-muted"><FiVolume2 className="h-3.5 w-3.5" aria-hidden="true" />{s.voiceChannel.name}</p>
                  </div>
                  <StateBadge state={s.state} />
                </div>
                <div className="flex items-center gap-4 text-sm text-muted">
                  <span className="flex items-center gap-1.5" title="Espectadores"><FiUsers className="h-4 w-4" aria-hidden="true" />{s.viewerCount}/{s.maxViewers}<span className="sr-only"> espectadores</span></span>
                  {since ? <span aria-label={`Ao vivo há ${since}`}>{since}</span> : null}
                  {s.media && s.media.height > 0 ? <span>{s.media.height}p</span> : null}
                </div>
                {own ? (
                  <Link to={`/broadcast/${encodeURIComponent(s.id)}`} className="btn btn-secondary mt-auto"><FiRadio aria-hidden="true" /> Abrir painel</Link>
                ) : (
                  <Link to={`/watch/${encodeURIComponent(s.id)}`} className="btn btn-primary mt-auto"><FiEye aria-hidden="true" /> Assistir</Link>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
