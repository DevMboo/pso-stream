import type { IncomingMessage, ServerResponse } from "node:http";
import { ChannelPublisher } from "@pso/channels";
import { Controller, Get, HttpError, noContent, Post, Query, Req, Res, RestController, withStatus } from "@pso/http";
import { appConfig } from "../../../.app/configs/app.config";
import { sessionOfRequest } from "../../../shared/security/authenticate";
import { clearCookie, parseCookies, serializeCookie } from "../../../shared/security/cookies";
import type { UserSession } from "../../../shared/security/session-store";
import { AuthService } from "../services/auth.service";

const OAUTH_COOKIE = "pso_stream_oauth";

function redirect(res: ServerResponse, location: string, cookies: string[] = []) {
  if (cookies.length) res.setHeader("set-cookie", cookies);
  res.setHeader("referrer-policy", "no-referrer");
  return withStatus(302, { redirect: location }, { location });
}

function requireCookieSession(req: IncomingMessage): UserSession {
  const s = sessionOfRequest(req);
  if (!s) throw new HttpError(401, "unauthorized", { detail: "Sign in again." });
  return s;
}

@Controller()
@RestController("/auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Starts Discord sign-in (public): redirects to Discord with state and PKCE; the state is also bound to this browser by a cookie. */
  @Get("/login")
  async login(@Query("returnTo", { type: "string", maxLength: 512 }) returnTo: string | undefined, @Res() res: ServerResponse) {
    const cfg = appConfig();
    const { url, state } = this.auth.beginLogin(returnTo);
    return redirect(res, url, [serializeCookie(OAUTH_COOKIE, state, { secure: cfg.session.secureCookies, maxAgeSeconds: 600 })]);
  }

  /** Discord redirects here (public). Creates the session and sends the browser back into the application. */
  @Get("/callback")
  async callback(
    @Query("code", { type: "string", maxLength: 256 }) code: string | undefined,
    @Query("state", { type: "string", maxLength: 128 }) state: string | undefined,
    @Query("error", { type: "string", maxLength: 64 }) error: string | undefined,
    @Req() req: IncomingMessage,
    @Res() res: ServerResponse,
  ) {
    const cfg = appConfig();
    const result = await this.auth.completeLogin({ code, state, error }, parseCookies(req).get(OAUTH_COOKIE));
    const clearOauth = clearCookie(OAUTH_COOKIE, cfg.session.secureCookies);
    if (!result.ok) {
      const q = new URLSearchParams({ error: result.reason, returnTo: result.returnTo });
      return redirect(res, `${cfg.publicUrl}/login?${q.toString()}`, [clearOauth]);
    }
    const session = serializeCookie(cfg.session.cookieName, result.cookieValue, { secure: cfg.session.secureCookies, maxAgeSeconds: cfg.session.ttlSeconds });
    return redirect(res, `${cfg.publicUrl}${result.returnTo}`, [session, clearOauth]);
  }

  /** The signed-in member, their permissions, the anti-CSRF token for unsafe requests and the limits shown in the interface. */
  @Get("/me")
  async me(@Req() req: IncomingMessage) {
    const s = requireCookieSession(req);
    const cfg = appConfig();
    return {
      user: { id: s.profile.id, username: s.profile.username, name: s.profile.displayName, avatarUrl: s.profile.avatarUrl },
      scopes: s.grants.scopes,
      roles: s.grants.roles,
      csrfToken: s.csrfToken,
      expiresAt: new Date(s.expiresAt).toISOString(),
      settings: {
        appName: cfg.appName,
        maxViewers: cfg.stream.maxViewers,
        maxActiveSessions: cfg.stream.maxActiveSessions,
        defaultProfile: cfg.stream.defaultProfile,
        captureTimeoutSeconds: cfg.stream.captureTimeoutSeconds,
        reconnectTimeoutSeconds: cfg.stream.reconnectTimeoutSeconds,
        requireSameVoiceChannel: cfg.stream.requireSameVoiceChannel,
        relayOnly: cfg.webrtc.iceTransportPolicy === "relay",
      },
    };
  }

  /** A short-lived credential for the real-time connection (POST: cookie + X-CSRF-Token). Membership is re-checked first. */
  @Post("/channel-token")
  async channelToken(@Req() req: IncomingMessage) {
    const s = requireCookieSession(req);
    const grants = await this.auth.revalidate(s);
    if (!grants.member || grants.scopes.length === 0) {
      this.auth.logout(s);
      await ChannelPublisher.hub?.revoke({ subject: s.userId });
      throw new HttpError(403, "forbidden", { detail: "Your access to this server was removed." });
    }
    return withStatus(200, this.auth.issueChannelToken(s));
  }

  /** Ends the web session, its real-time credentials and subscriptions. */
  @Post("/logout")
  async logout(@Req() req: IncomingMessage, @Res() res: ServerResponse) {
    const s = requireCookieSession(req);
    this.auth.logout(s);
    await ChannelPublisher.hub?.revoke({ subject: s.userId });
    res.setHeader("set-cookie", clearCookie(appConfig().session.cookieName, appConfig().session.secureCookies));
    return noContent();
  }
}
