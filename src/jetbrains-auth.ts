import { createServer, type Server } from "node:http";
import type { OAuthCredentials, OAuthLoginCallbacks } from "@earendil-works/pi-ai";
import { config } from "./config.js";

const OAUTH_BASE = config.oauthBaseUrl;
const CLIENT_ID = "junie-cli";
const SCOPE = "offline_access openid jb-authn-service";
const LOGIN_TIMEOUT_MS = config.loginTimeoutMs;
/** The Junie permanent token does not expire; keep Pi from scheduling refreshes. */
const PERMANENT_TOKEN_TTL_MS = 10 * 365 * 24 * 60 * 60_000;

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

function base64url(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

function randomBase64url(bytes: number): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomBase64url(48);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

async function postForm(path: string, values: Record<string, string>, signal?: AbortSignal): Promise<TokenResponse> {
  const response = await fetch(`${OAUTH_BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(values),
    signal,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`JetBrains OAuth failed (${response.status}): ${text}`);
  return JSON.parse(text) as TokenResponse;
}

async function createPermanentToken(accessToken: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`${OAUTH_BASE}/api/rest/users/me/permanenttokens?fields=token,name,id`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({
      name: `pi-jetbrains-ai-${new Date().toISOString().replace(/[:.]/g, "-")}`,
      scope: [{ id: "jb-authn-service" }],
    }),
    signal,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Could not create a Junie permanent token (${response.status}): ${text}`);
  const token = (JSON.parse(text) as { token?: unknown }).token;
  if (typeof token !== "string" || !token) throw new Error("JetBrains did not return a permanent token");
  return token;
}

function callbackServer(state: string): Promise<{ server: Server; redirectUri: string; code: Promise<string> }> {
  return new Promise((resolve, reject) => {
    let settleCode!: (code: string) => void;
    let rejectCode!: (error: Error) => void;
    const code = new Promise<string>((ok, fail) => { settleCode = ok; rejectCode = fail; });
    const server = createServer((request, response) => {
      try {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const error = url.searchParams.get("error");
        const incomingState = url.searchParams.get("state");
        const authCode = url.searchParams.get("code");
        if (error) throw new Error(`JetBrains authorization failed: ${error}`);
        if (incomingState !== state || !authCode) throw new Error("Invalid JetBrains OAuth callback");
        response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        response.end("JetBrains authorization completed. You can close this tab.\n");
        settleCode(authCode);
      } catch (error) {
        response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        response.end("JetBrains authorization failed. Return to Pi for details.\n");
        rejectCode(error instanceof Error ? error : new Error(String(error)));
      }
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Could not allocate OAuth callback port"));
      resolve({ server, redirectUri: `http://localhost:${address.port}`, code });
    });
  });
}

function codeFromManualInput(input: string, state: string): string {
  const value = input.trim();
  if (!value) throw new Error("No authorization code supplied");
  if (!/^https?:/i.test(value)) return value;
  const url = new URL(value);
  if (url.searchParams.get("state") !== state) throw new Error("OAuth state mismatch");
  const code = url.searchParams.get("code");
  if (!code) throw new Error("Callback URL has no authorization code");
  return code;
}

export async function loginJetBrains(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials> {
  const { verifier, challenge } = await pkce();
  const state = randomBase64url(24);
  const { server, redirectUri, code: callbackCode } = await callbackServer(state);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    redirect_uri: redirectUri,
  });

  const method = await callbacks.onSelect({
    message: "How should JetBrains Account return to Pi?",
    options: [
      { id: "browser", label: "Automatic browser callback (recommended)" },
      { id: "manual", label: "Paste callback URL or authorization code" },
    ],
  });
  if (!method) {
    server.close();
    throw new Error("JetBrains login cancelled");
  }

  callbacks.onAuth({ url: `${OAUTH_BASE}/oauth2/auth?${params}` });
  callbacks.onProgress?.("Waiting for JetBrains Account authorization…");

  const timeout = new Promise<string>((_, reject) => {
    setTimeout(() => reject(new Error("JetBrains login timed out")), LOGIN_TIMEOUT_MS).unref();
  });
  const aborted = new Promise<string>((_, reject) => {
    if (callbacks.signal?.aborted) reject(new Error("JetBrains login cancelled"));
    else callbacks.signal?.addEventListener("abort", () => reject(new Error("JetBrains login cancelled")), { once: true });
  });

  try {
    const code = method === "manual"
      ? codeFromManualInput(await callbacks.onPrompt({ message: "Paste the JetBrains callback URL or authorization code:" }), state)
      : await Promise.race([callbackCode, timeout, aborted]);
    const token = await postForm("/oauth2/token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    });
    const permanentToken = await createPermanentToken(token.access_token);
    // Ingrazzio accepts the permanent Junie token directly. It does not expire like
    // the short-lived JBA access token, so no refresh exchange is necessary.
    return { refresh: permanentToken, access: permanentToken, expires: Date.now() + PERMANENT_TOKEN_TTL_MS };
  } finally {
    server.close();
  }
}

export async function keepPermanentToken(credentials: OAuthCredentials, signal: AbortSignal): Promise<OAuthCredentials> {
  signal.throwIfAborted();
  return { ...credentials, expires: Date.now() + PERMANENT_TOKEN_TTL_MS };
}
