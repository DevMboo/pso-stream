import { useEffect, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { FiAlertTriangle, FiLogOut, FiRefreshCw } from "react-icons/fi";
import { useBreadcrumbs } from "@pso/frontend-react";
import { SessionProvider, loginPath, useStreamSession } from "../app/session";
import { Avatar, Spinner, StatePanel } from "../components/ui";
import { Notifications } from "../components/Notifications";

function Brand() {
  return (
    <Link to="/" className="flex items-center gap-2 rounded-pso font-semibold" aria-label="PSO Stream, início">
      <img src="/icon-192.png" alt="" width={32} height={32} className="h-8 w-8 rounded-full" />
      <span>PSO Stream</span>
    </Link>
  );
}

function Frame({ children }: { children?: ReactNode }) {
  const session = useStreamSession();
  const loc = useLocation();
  const navigate = useNavigate();
  const crumbs = useBreadcrumbs();
  const isLogin = loc.pathname === "/login";
  const fullBleed = loc.pathname.startsWith("/watch/");

  useEffect(() => {
    const t = crumbs.length ? crumbs[crumbs.length - 1]!.title : "";
    document.title = t ? `${t} · PSO Stream` : "PSO Stream";
  }, [crumbs]);

  useEffect(() => {
    if (!isLogin && session.status === "signed-out") navigate(loginPath(loc.pathname + loc.search), { replace: true });
  }, [isLogin, session.status, loc.pathname, loc.search, navigate]);

  if (isLogin) return <main id="main" className="min-h-screen bg-bg text-fg">{children}</main>;

  let content: ReactNode = children;
  if (session.status === "loading" || session.status === "signed-out") {
    content = <div className="grid place-items-center p-16"><Spinner label="Carregando" /></div>;
  } else if (session.status === "error") {
    content = (
      <StatePanel icon={FiAlertTriangle} title="Não foi possível conectar ao PSO Stream" tone="text-warn" actions={<button type="button" className="btn btn-primary" onClick={() => void session.refresh()}><FiRefreshCw aria-hidden="true" /> Tentar novamente</button>}>
        O servidor não respondeu. Verifique a sua conexão.
      </StatePanel>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-bg text-fg">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-brand focus:px-3 focus:py-2 focus:text-brand-fg">Pular para o conteúdo</a>
      <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
        <Brand />
        <div className="ml-auto flex items-center gap-3">
          {session.me ? (
            <>
              <span className="flex min-w-0 items-center gap-2">
                <Avatar src={session.me.user.avatarUrl} name={session.me.user.name} size={28} />
                <span className="hidden max-w-48 truncate text-sm font-medium sm:block">{session.me.user.name}</span>
              </span>
              <button type="button" className="btn btn-ghost" onClick={() => void session.signOut()}><FiLogOut aria-hidden="true" /><span className="hidden sm:inline">Sair</span></button>
            </>
          ) : null}
        </div>
      </header>
      <main id="main" tabIndex={-1} className={fullBleed ? "flex min-h-0 flex-1 flex-col" : "mx-auto w-full max-w-6xl flex-1 p-4 md:p-6"}>{content}</main>
      <Notifications />
    </div>
  );
}

/** The global layout of PSO Stream: header with identity and sign-out; the sign-in page renders without chrome. */
export function AppShell({ children }: { children?: ReactNode }) {
  return (
    <SessionProvider>
      <Frame>{children}</Frame>
    </SessionProvider>
  );
}
