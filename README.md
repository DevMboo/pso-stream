# PSO Stream

[![CI](https://github.com/DevMboo/pso-stream/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/DevMboo/pso-stream/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/DevMboo/pso-stream)](LICENSE)
[![PSO Web](https://img.shields.io/badge/PSO%20Web-0.3.0--rc.1-1d4ed8)](https://devmboo.github.io/pso-web-docs/)
[![Node.js](https://img.shields.io/badge/node-%3E%3D24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![discord.js](https://img.shields.io/badge/discord.js-14.28.1-5865F2?logo=discord&logoColor=white)](https://discord.js.org/)
[![WebRTC](https://img.shields.io/badge/WebRTC-P2P-333333?logo=webrtc&logoColor=white)](https://webrtc.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](docker-compose.yml)
[![Last commit](https://img.shields.io/github/last-commit/DevMboo/pso-stream)](https://github.com/DevMboo/pso-stream/commits/main)

Compartilhamento de tela, janela ou aba em tempo real para **um servidor Discord pessoal**, enquanto todos continuam conversando pelo
canal de voz do Discord. O compartilhamento acontece numa página web própria (não é o Go Live do Discord): o bot anuncia a
transmissão, cada membro entra com a própria conta Discord e assiste no navegador.

Construído com **PSO Web Framework 0.3.0-rc.1** (orquestrador Node.js/TypeScript + FEI React/Rspack, sem Vite), Discord.js 14,
WebRTC nativo do navegador (P2P) e PSO Channels (WebSocket) apenas para sinalização.

## Arquitetura

```
 Navegador (FEI fei-stream)                          Servidor (um workspace PSO)
 ┌───────────────────────────┐   HTTPS /api   ┌──────────────────────────────────────────────────────┐
 │ Login · Início · Assistir │ ─────────────▶ │ stream-gateway (orquestrador PSO)                     │
 │ Transmitir                │   WSS /api/    │  auth      Discord OAuth2 (state+PKCE), sessão HttpOnly│
 │ getDisplayMedia()         │   channels     │  sessions  máquina de estados, limites, timers         │
 │ RTCPeerConnection ×N      │ ◀────────────▶ │  streams   API HTTP                                    │
 └────────────┬──────────────┘  sinalização   │  signaling PSO Channels stream.{id} / peer.{peerId}    │
              │                               │  discord   bot (comandos, anúncios), hook de ciclo de vida│
              │  áudio+vídeo P2P (SRTP)       │  system    status para administradores                 │
              ▼                               └──────────────────────────────────────────────────────┘
 Outros navegadores ◀── (TURN/coturn opcional quando P2P direto falha)        Discord (API oficial do bot)
```

- O servidor **nunca recebe mídia**: só autentica, autoriza e retransmite mensagens de controle (offer/answer/ICE).
- Cada espectador tem uma conexão P2P própria com o transmissor (upload do transmissor cresce com o número de espectadores).
- Sessões ficam em memória; após reiniciar, transmissões anteriores são encerradas e as mensagens antigas do bot são corrigidas
  (o único dado persistido são os IDs dessas mensagens, em `APP_DATA_DIR/announcements.json`).

| Pasta | Conteúdo |
|---|---|
| `orchestrators/stream-gateway/` | orquestrador PSO: `src/modules/{auth,sessions,streams,signaling,discord,system}`, guard custom em `src/.app/guards`, configuração em `src/.app/configs/app.config.ts`, testes em `tests/` |
| `frontends/fei-stream/` | FEI (PSO + React): páginas em `src/pages`, motor WebRTC em `src/stream`, sessão em `src/app` |
| `deploy/` | Caddy (HTTPS automático) e coturn (TURN) |
| `tests/e2e/` | teste de transmissão WebRTC real com Chrome |
| `docker-compose.yml`, `.env.example` | distribuição Docker |

## Pré-requisitos

- **Docker** (recomendado para rodar e para produção) — ou Node.js 24 para desenvolvimento local.
- PSO Web 0.3.0-rc.1 instalado (`pso --version` → 0.3.0) apenas para os comandos `pso` de desenvolvimento; as imagens Docker não precisam
  dele (os pacotes `@pso/*` estão vendorizados em `vendor/pso`).
- Uma aplicação Discord (próxima seção) e permissão de administrador no servidor.
- Para acesso externo: um domínio com HTTPS (captura de tela exige contexto seguro; `localhost` é a única exceção).

## Configuração do Discord (Developer Portal)

1. Acesse <https://discord.com/developers/applications> → **New Application** (ex.: "PSO Stream").
2. **Bot** → **Reset Token** → copie para `DISCORD_BOT_TOKEN`.
   Intents privilegiadas: **nenhuma** (Presence, Server Members e Message Content ficam desligadas). O bot usa apenas `Guilds` e
   `GuildVoiceStates`.
3. **OAuth2** → copie **Client ID** (`DISCORD_CLIENT_ID`) e **Client Secret** (`DISCORD_CLIENT_SECRET`).
   Em **Redirects**, adicione exatamente `<APP_PUBLIC_URL>/api/auth/callback`
   (ex.: `https://stream.exemplo.com/api/auth/callback`; desenvolvimento: `http://localhost:4200/api/auth/callback`).
   Escopos pedidos ao membro no login: `identify` e `guilds.members.read` (apenas).
4. **Convite do bot** (substitua `CLIENT_ID` e `GUILD_ID`):
   ```
   https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot%20applications.commands&permissions=19456&integration_type=0&guild_id=GUILD_ID
   ```
   `19456` = Ver canais + Enviar mensagens + Inserir links (privilégio mínimo). O bot não entra em canais de voz. Se for adicionado a
   outro servidor, ele sai automaticamente.
5. No Discord, ative **Configurações → Avançado → Modo desenvolvedor** e copie (botão direito → Copiar ID):
   o servidor (`DISCORD_GUILD_ID`), o canal de texto dos anúncios (`DISCORD_ANNOUNCEMENT_CHANNEL_ID`) e, se quiser restringir,
   cargos (`DISCORD_ALLOWED_ROLE_IDS`, `DISCORD_BROADCASTER_ROLE_IDS`, `DISCORD_ADMIN_ROLE_IDS`).
   Garanta que o bot pode ver e escrever no canal de anúncios.

## Variáveis de ambiente

Copie `.env.example` → `.env` (Docker, na raiz) ou `orchestrators/stream-gateway/.env.example` → `.env` (desenvolvimento).
A aplicação valida tudo ao iniciar e **não sobe** se faltar algo, dizendo qual variável e como obtê-la.

| Variável | Obrigatória | Descrição |
|---|---|---|
| `APP_PUBLIC_URL` | sim | endereço aberto pelos membros (https em produção) |
| `APP_ENV` | não | `production` (padrão no Docker) ou `development` |
| `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_GUILD_ID`, `DISCORD_ANNOUNCEMENT_CHANNEL_ID` | sim | ver seção anterior |
| `DISCORD_ALLOWED_ROLE_IDS` | não | vazio = todo membro pode assistir/transmitir |
| `DISCORD_BROADCASTER_ROLE_IDS` | não | vazio = todo membro autorizado pode transmitir |
| `DISCORD_ADMIN_ROLE_IDS` | não | podem encerrar transmissões de outros e ver `/api/system/status` |
| `DISCORD_REDIRECT_URI` | não | padrão `<APP_PUBLIC_URL>/api/auth/callback` |
| `SESSION_SECRET` | sim | ≥ 32 caracteres aleatórios (`node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`) |
| `SESSION_TTL_HOURS` / `SESSION_MEMBERSHIP_RECHECK_SECONDS` | não | 12 h / 60 s |
| `STREAM_MAX_VIEWERS` / `STREAM_MAX_ACTIVE_SESSIONS` | não | 5 / 3 (máx. 1 transmissão por usuário) |
| `STREAM_DEFAULT_PROFILE` | não | `480p30` `720p30` (padrão) `720p60` `1080p30` `1080p60` `1440p60` |
| `STREAM_CAPTURE_TIMEOUT_SECONDS` / `STREAM_RECONNECT_TIMEOUT_SECONDS` | não | 120 / 30 |
| `STREAM_REQUIRE_SAME_VOICE_CHANNEL` | não | `true`: espectador precisa estar no canal de voz do transmissor |
| `STREAM_RETENTION_SECONDS` / `STREAM_ANNOUNCE_MIN_INTERVAL_SECONDS` | não | 600 / 15 |
| `WEBRTC_STUN_URLS` | não | ex.: `stun:stun.l.google.com:19302` |
| `WEBRTC_TURN_URLS` + `WEBRTC_TURN_SHARED_SECRET` | não | seu coturn; credenciais temporárias por usuário |
| `WEBRTC_ICE_TRANSPORT_POLICY` | não | `all` ou `relay` (relay-only, exige TURN) |
| `PSO_LOG_LEVEL` | não | `info` (logs em JSON fora de terminal) |

## Execução com Docker (recomendado)

```bash
cd pso-stream
cp .env.example .env          # preencha
docker compose up -d --build  # web em http://127.0.0.1:8080 (somente loopback)
docker compose logs -f stream-gateway
docker compose down           # encerramento gracioso: transmissões encerradas, anúncios atualizados, bot desconectado
```

Teste local no próprio PC: `APP_ENV=development`, `APP_PUBLIC_URL=http://localhost:8080` e registre
`http://localhost:8080/api/auth/callback` no Developer Portal.

Os containers rodam sem root, com sistema de arquivos somente leitura, `cap_drop: ALL`, `no-new-privileges`, limites de memória/CPU
(`GATEWAY_MEM_LIMIT`, `WEB_MEM_LIMIT`...) e health checks. O orquestrador não é publicado: só o container `web` (nginx) o alcança.

## Execução local (desenvolvimento, sem Docker)

```bash
cd pso-stream/orchestrators/stream-gateway
npm install
cp .env.example .env   # preencha; APP_PUBLIC_URL=http://localhost:4200
npm run dev            # compila e inicia em http://127.0.0.1:3000

cd ../../frontends/fei-stream
npm install
npm run dev            # FEI em http://localhost:4200 (proxy de /api e do WebSocket para :3000)
```

Ou, a partir de `pso-stream/`: `pso dev` (orquestrador) e `pso frontend:dev` (FEI). Abra <http://localhost:4200>.

> No Windows com **Smart App Control / Controle de Aplicativo** ativo, o binário nativo do Rspack pode ser bloqueado
> ("Uma política de Controle de Aplicativo bloqueou este arquivo"). Não desative a proteção: use o Docker para o FEI
> (`docker compose up --build`), que compila o Rspack dentro de um container Linux.

## HTTPS e exposição externa

| Cenário | Como |
|---|---|
| Só no seu PC | `http://localhost:8080` (captura funciona em localhost) |
| VPS ou servidor com IP público e domínio | `APP_DOMAIN=stream.exemplo.com` e `docker compose --profile https up -d --build` (Caddy obtém o certificado Let's Encrypt; portas 80/443 abertas) |
| Já tem um proxy reverso (nginx, Traefik) | aponte-o para `127.0.0.1:8080`, encaminhe `Upgrade`/`Connection` (WebSocket em `/api/channels`) e envie `X-Forwarded-Proto: https` |
| Servidor doméstico atrás de CGNAT | um túnel HTTPS (Cloudflare Tunnel, Tailscale Funnel) publica a **página e a sinalização**, mas **não transporta a mídia WebRTC**: para membros em redes diferentes, use um TURN num host com IP público (ex.: uma VPS pequena) |

Encaminhamento de portas no roteador **não** funciona sob CGNAT (operadoras que compartilham o IP público).

## STUN/TURN

- **P2P direto** funciona na maioria das redes domésticas com STUN. Redes corporativas, 4G/5G com CGNAT simétrico e firewalls restritivos
  podem exigir **TURN**.
- Perfil opcional: `docker compose --profile turn up -d` (coturn 4.7.0, `network_mode: host`, recomendado em **Linux**).
  Defina `WEBRTC_TURN_SHARED_SECRET` (≥ 32 caracteres), `TURN_EXTERNAL_IP` (IPv4 público) e
  `WEBRTC_TURN_URLS=turn:SEU_HOST:3478?transport=udp,turn:SEU_HOST:3478?transport=tcp`.
- Portas: **3478/udp e 3478/tcp** (TURN), **49160–49200/udp** (relay), opcional **5349/tcp** (`turns:` com certificado — descomente
  em `deploy/coturn/turnserver.conf` e monte os arquivos).
- Segurança: somente credenciais temporárias (`use-auth-secret`; o PSO Stream emite `usuário = <expiração>:<id Discord>`), nunca relay
  aberto; relay para redes privadas/locais é negado (`denied-peer-ip`); cotas por usuário.
- **Privacidade**: em P2P, os participantes podem ver o endereço IP uns dos outros. Para evitar, use
  `WEBRTC_ICE_TRANSPORT_POLICY=relay` (toda mídia passa pelo seu TURN; consome a banda do servidor TURN).

## Uso

| Onde | Ação |
|---|---|
| Discord, num canal de voz | `/stream` → botão privado **Iniciar compartilhamento** (pessoal, uso único, expira em `STREAM_CAPTURE_TIMEOUT_SECONDS`) |
| Página do transmissor | **Escolher tela** (monitor, janela ou aba), qualidade, áudio da fonte, **Trocar fonte**, **Encerrar transmissão** (com confirmação). O anúncio só sai quando a imagem está ativa |
| Canal de anúncios | **Assistir transmissão** → login Discord → player (volume, mudo, tela cheia, Picture-in-Picture, resolução/FPS recebidos) |
| `/stream-stop` | encerra a sua; administradores escolhem um `membro` para encerrar a dele |
| `/streams`, `/stream-status`, `/stream-help` | lista, estado da sua, ajuda |
| Página inicial | transmissões ativas com **prévia** (miniatura de 320 px atualizada a cada 20 s, não é vídeo) e **Compartilhar tela** (exige estar num canal de voz) |

O botão **Parar compartilhamento** do navegador também encerra a transmissão. O áudio é sempre o da fonte escolhida (nunca o microfone).

**Canais de voz fechados.** Se o canal de voz da transmissão não é visível para `@everyone` (sem *Ver canal* ou *Conectar*), a
transmissão e a prévia só existem para quem o Discord deixa ver e entrar nesse canal: ficam fora da página inicial e do `/streams`, o
link responde "não encontrada" para os demais, e o anúncio vai para o chat do próprio canal de voz, nunca para o canal público. Para
o anúncio aparecer, o bot precisa de *Ver canal* e *Enviar mensagens* nesse canal. Na dúvida (bot desconectado), a transmissão é
tratada como fechada.

**Prévia.** O navegador do transmissor envia um JPEG pequeno (≈10–20 KB) a cada 20 s; o servidor guarda só o último, em memória, e o
descarta ao fim da transmissão. O transmissor pode desligar com **Prévia na página inicial**.

## Segurança (resumo)

Discord OAuth2 com `state` vinculado ao navegador e PKCE S256; token do Discord revogado após o login; sessão server-side com cookie
`HttpOnly`, `SameSite=Lax`, `Secure`/`__Host-` em HTTPS; anti-CSRF (`X-CSRF-Token` + verificação de `Origin`) em toda requisição não
segura; associação ao servidor verificada pela API oficial no login e revalidada pelo bot a cada credencial de tempo real; WebSocket
autenticado por ticket assinado de 10 min (nunca na URL), origem restrita a `APP_PUBLIC_URL`, cada inscrição e evento autorizado
individualmente, identidade do remetente derivada da conexão (nunca do payload), DTOs estritos e limitados, rate limiting HTTP
(por IP e por usuário) e por conexão WebSocket; CSP compatível com WebRTC; logs sem tokens, cookies, segredos ou SDP. Nenhuma mídia,
captura ou gravação é armazenada em disco (a prévia da página inicial fica só em memória, uma por transmissão, e é descartada ao fim).

## Testes

```bash
cd orchestrators/stream-gateway && npm test   # 31 unitários + 24 integração (app PSO real, Discord simulado)
cd frontends/fei-stream && npm test           # 12 (navegação PSO, captura, componentes)
cd tests/e2e && npm install && sh extract-fei.sh && npm test   # WebRTC real no Chrome (fonte sintética de teste)
```

`tests/e2e/turn.test.mjs` valida o relay TURN quando um coturn local e `E2E_TURN_SECRET` estão disponíveis (ver o arquivo).
Os testes usam dublês claramente identificados do Discord; a fonte de mídia dos testes E2E é sintética (canvas + oscilador),
pois a automação não pode clicar no seletor de tela do sistema.

## Limitações conhecidas

- P2P: o upload do transmissor é ~ bitrate do perfil × espectadores (720p30 × 5 ≈ 10 Mbps). Para muitos espectadores seria
  necessário um SFU (não implementado nesta versão).
- Áudio depende do navegador/SO: Chrome/Edge capturam áudio de abas; áudio do sistema inteiro só em alguns sistemas (Windows/ChromeOS);
  janelas normalmente sem áudio; Safari/Firefox têm suporte limitado. A interface avisa e segue só com vídeo.
- Perfis são metas: a fonte, o codec, o hardware e a rede decidem o resultado (a página mostra resolução/FPS reais).
- Uma instância apenas (sessões em memória; reinício encerra as transmissões).
- `pso lint`/`pso security:check` do PSO 0.3.0-rc.1 acusam SEC005 (configuração JWT ausente) mesmo com
  `security.authentication.provider: "custom"` declarado; é um falso positivo do verificador estático (o runtime inicia e registra
  "custom authentication is active"; SEC012 confirma o provider custom).
- O gerenciador de sessão do FEI do PSO suporta OIDC e tokens de desenvolvimento, não sessões por cookie; por isso a shell usa
  `authentication: "none"` e a sessão Discord é feita pela aplicação (`src/app/session.tsx`), com toda autorização no orquestrador.

## Solução de problemas

| Sintoma | Causa provável |
|---|---|
| Processo encerra com `PSO Stream configuration is invalid` | variável faltando/inválida; a mensagem diz qual e onde obter |
| Login volta com "não é membro" / "sem cargo" | conta fora do `DISCORD_GUILD_ID` ou sem cargo em `DISCORD_ALLOWED_ROLE_IDS` |
| Discord diz `redirect_uri` inválido | o Redirect no Developer Portal deve ser exatamente `<APP_PUBLIC_URL>/api/auth/callback` |
| Comandos não aparecem | bot não convidado com `applications.commands`, ou token inválido (veja `docker compose logs stream-gateway`) |
| "Discord indisponível" ao assistir | bot desconectado: sem ele não é possível verificar o canal de voz (`/api/system/status` para administradores) |
| "Conexão não segura" na página do transmissor | página aberta via http fora de localhost: configure HTTPS |
| Fica em "Conectando à transmissão" | P2P bloqueado entre as redes: configure TURN |
| WebSocket recusado (403) | `APP_PUBLIC_URL` diferente do endereço aberto no navegador |
| Anúncio ficou "ao vivo" após queda | é corrigido na próxima inicialização do bot (reconciliação) |

## Licença

[MIT](LICENSE) © 2026 DevMboo. Os pacotes do PSO Web Framework incluídos em `vendor/pso/` (`@pso/*`) são de terceiros e continuam
sob a licença Apache-2.0 indicada em cada pacote.
