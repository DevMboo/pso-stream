/** A complete, syntactically valid configuration for tests. None of these values is a real credential. */
export function testEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    APP_ENV: "test",
    APP_PUBLIC_URL: "http://localhost:4200",
    DISCORD_BOT_TOKEN: "test-bot-token-not-real",
    DISCORD_CLIENT_ID: "100000000000000001",
    DISCORD_CLIENT_SECRET: "test-client-secret-not-real",
    DISCORD_GUILD_ID: "200000000000000001",
    DISCORD_ANNOUNCEMENT_CHANNEL_ID: "300000000000000001",
    SESSION_SECRET: "test-session-secret-0123456789-abcdefghij",
    ...overrides,
  };
}
