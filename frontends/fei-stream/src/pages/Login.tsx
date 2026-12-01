import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { FaDiscord } from "react-icons/fa6";
import { FiLock } from "react-icons/fi";
import { safeReturnTo } from "@pso/frontend-react";
import { useStreamSession } from "../app/session";

const ERRORS: Record<string, string> = {
  denied: "A autorização foi cancelada no Discord.",
  "invalid-state": "O login expirou ou foi iniciado em outra aba. Tente novamente.",
  "not-member": "A sua conta Discord não é membro do servidor autorizado.",
  forbidden: "Você é membro do servidor, mas não tem um cargo autorizado a usar o PSO Stream.",
  "discord-unavailable": "O Discord não respondeu. Tente novamente em instantes.",
};

/** Sign-in with Discord (OAuth2). The orchestrator handles the whole exchange; this page only starts it. */
export default function Login() {
  const loc = useLocation();
  const navigate = useNavigate();
  const session = useStreamSession();
  const q = new URLSearchParams(loc.search);
  const returnTo = safeReturnTo(q.get("returnTo"));
  const error = q.get("error");

  useEffect(() => {
    if (session.status === "signed-in") navigate(returnTo, { replace: true });
  }, [session.status, returnTo, navigate]);

  return (
    <div className="grid min-h-screen place-items-center p-4">
      <div className="card w-full max-w-md p-8">
        <div className="flex items-center gap-3">
          <img src="/icon-192.png" alt="" width={56} height={56} className="h-14 w-14 rounded-full" />
          <div>
            <h1 className="text-xl font-semibold">PSO Stream</h1>
            <p className="text-sm text-muted">Compartilhamento de tela para o nosso servidor</p>
          </div>
        </div>
        <p className="mt-6 text-sm leading-relaxed text-muted">
          Compartilhe a sua tela, uma janela ou uma aba em tempo real e continue conversando normalmente pelo canal de voz do Discord.
        </p>
        {error ? <p role="alert" className="mt-4 rounded-pso border border-bad/40 bg-bad/10 p-3 text-sm text-fg">{ERRORS[error] ?? "Não foi possível entrar. Tente novamente."}</p> : null}
        <a href={`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`} className="btn btn-primary mt-6 w-full py-2.5 text-base">
          <FaDiscord className="h-5 w-5" aria-hidden="true" /> Entrar com Discord
        </a>
        <p className="mt-4 flex items-start gap-2 text-xs text-muted">
          <FiLock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Acesso exclusivo para membros do servidor autorizado. Solicitamos apenas a sua identidade e a confirmação de que você é membro.
        </p>
      </div>
    </div>
  );
}
