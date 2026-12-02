import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { credentialSchema, getBaseUrl } from "@/utils/account";
import { webContext, type WebAccount } from "@/lib/webContext";
import { accountInfoSchema, userSchema } from "@/types/account";
import { decryptWebSecret, encryptWebSecret, getWebDatabase, getWebOrigin, getWebBasePath, hashWebToken } from "./store";

const sessionCookie = "__Host-yixianflow";
const loginCookie = "__Host-yixianflowLogin";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;
// 普通账号可跨工作日保留会话，能管理其他用户项目的账号仍使用较短的会话。
const ordinaryWebRole = 1;
const extendedSessionSeconds = 7 * 24 * 60 * 60;
const shortSessionSeconds = 12 * 60 * 60;
const webAccountSchema = accountInfoSchema.extend({ user: userSchema.extend({ role: z.number().int(), status: z.number().int() }) });
// ACT: 账户身份按凭据缓存 1 分钟并合并并发校验；平台停用账户最多延迟 1 分钟生效，需要即时生效时改由平台主动通知失效。
const webUserCacheTime = 60_000;
const webUserChecks = new Map<number, { identity: string; expiresAt: number; info: Promise<z.infer<typeof webAccountSchema>> }>();

async function requireWebUser(account: WebAccount, version: string) {
  const unavailable = () => Object.assign(new Error("暂时无法确认账户身份，请稍后重试"), { status: 503 });
  // ACT: 平台更新时只重试网络故障和 5xx 的只读身份查询，最多等待 45 秒；身份校验成功后才继续原请求。
  const retryUntil = Date.now() + 45_000;
  let response: Awaited<ReturnType<typeof fetch>>;
  for (;;) {
    const remaining = retryUntil - Date.now();
    if (remaining <= 0) throw unavailable();
    const received = await fetch(`${account.baseUrl}/v1/toonflow/me`, { cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(Math.min(10000, remaining)), headers: { Authorization: `Bearer ${account.key}`, "X-Toonflow-Version": version } })
      .catch(() => undefined);
    if (received && received.status < 500) {
      response = received;
      break;
    }
    await received?.body?.cancel().catch(() => {});
    await Bun.sleep(Math.min(1000, Math.max(0, retryUntil - Date.now())));
  }
  if (response.status === 401 || response.status === 403)
    throw Object.assign(new Error("登录已失效，请重新登录"), { status: response.status });
  const body = await response.json().catch(() => undefined) as { success?: boolean; data?: { user?: unknown } } | undefined;
  if (!response.ok || body?.success !== true) throw unavailable();
  const info = webAccountSchema.parse(body.data);
  const identity = info.user;
  if (identity.id !== account.user.id) throw Object.assign(new Error("账户身份不匹配，请重新登录"), { status: 401 });
  if (identity.status !== 1)
    throw Object.assign(new Error("当前账户已被停用"), { status: 403, code: "toonflow.account_disabled" });
  return info;
}

function checkWebUser(account: WebAccount, version: string) {
  const identity = hashWebToken(`${account.baseUrl}:${account.key}`);
  const cached = webUserChecks.get(account.user.id);
  if (cached?.identity === identity && cached.expiresAt > Date.now()) return cached.info;
  const info = requireWebUser(account, version);
  webUserChecks.set(account.user.id, { identity, expiresAt: Date.now() + webUserCacheTime, info });
  // 失败不缓存，下一次请求重新向平台确认。
  info.catch(() => { if (webUserChecks.get(account.user.id)?.info === info) webUserChecks.delete(account.user.id); });
  return info;
}

function readCookie(req: Request, name: string) {
  const values = (req.get("cookie") ?? "").split(";").map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  if (values.length !== 1) return;
  const value = values[0]!.slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}

function activeWebSessionCondition() {
  return getWebDatabase()`"expiresAt" > CURRENT_TIMESTAMP AND "seenAt" > CURRENT_TIMESTAMP -
    CASE WHEN "extendedLogin" THEN INTERVAL '24 hours' ELSE INTERVAL '30 minutes' END`;
}

export async function readWebSession(req: Request) {
  const token = readCookie(req, sessionCookie);
  if (!token) return;
  return readWebSessionByHash(hashWebToken(token), req.app.locals.appVersion || process.env.appVersion || "2.0.0", true);
}

export async function readWebSessionByHash(sessionHash: string, version: string, touch = false) {
  const sql = getWebDatabase();
  // 每次仍读数据库确认撤销与过期，活跃时间最多每分钟写一次。
  const [session] = await sql`WITH currentSession AS MATERIALIZED (
      SELECT hash, "userId", "extendedLogin" FROM yixianflow.sessions WHERE hash = ${sessionHash} AND ${activeWebSessionCondition()}
    ), touched AS (
      UPDATE yixianflow.sessions SET "seenAt" = CURRENT_TIMESTAMP FROM currentSession
      WHERE ${touch}::boolean AND sessions.hash = currentSession.hash AND sessions."seenAt" <= CURRENT_TIMESTAMP - INTERVAL '1 minute'
    ) SELECT "userId", "extendedLogin" FROM currentSession`;
  if (!session) return;
  try {
    const account = await readWebAccount(session.userId, version);
    if (!account) return;
    if (session.extendedLogin && account.account.user.role !== ordinaryWebRole) {
      await sql`DELETE FROM yixianflow.sessions WHERE hash = ${sessionHash}`;
      return;
    }
    return { sessionHash, ...account };
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status !== 401 && status !== 403) throw error;
  }
}

export async function readWebAccount(userId: number, version: string) {
  const sql = getWebDatabase();
  const [record] = await sql`SELECT credentials, settings, name, role FROM yixianflow.users WHERE id = ${userId}`;
  if (!record) return;
  const baseUrl = getBaseUrl();
  const account = credentialSchema.parse(JSON.parse(decryptWebSecret(record.credentials, `account:${baseUrl}:${userId}`)));
  if (account.baseUrl !== baseUrl || account.user.id !== userId) throw new Error("服务端账户凭据不匹配");
  const accountInfo = await checkWebUser(account, version).catch(async (error: { status?: number }) => {
    if (error.status === 401 || error.status === 403) {
      // 会话共享平台凭据。忽略重新登录前的旧校验结果，避免撤销用新凭据建立的会话。
      await sql`DELETE FROM yixianflow.sessions WHERE "userId" = ${userId} AND hash NOT LIKE 'mcp:%'
        AND EXISTS (SELECT 1 FROM yixianflow.users WHERE id = ${userId} AND credentials = ${record.credentials})`;
    }
    throw error;
  });
  account.user = accountInfo.user;
  const name = account.user.display_name || account.user.username;
  if (record.name !== name || record.role !== account.user.role) {
    await sql`UPDATE yixianflow.users SET name = ${name}, role = ${account.user.role!} WHERE id = ${userId}`;
    if (account.user.role! >= 10) await sql`UPDATE yixianflow.projectActivity SET "platformOnly" = true WHERE "userId" = ${userId} AND NOT "platformOnly"`;
  }
  return { account, settings: record.settings as Record<string, unknown>, accountInfo };
}

export async function initializeWebUserRoles() {
  const sql = getWebDatabase();
  const baseUrl = getBaseUrl();
  // ACT: 迁移只使用服务端已保存的身份；角色未知的旧账号保持隐藏，下一次平台身份校验后补齐。
  for (const record of await sql`SELECT id, credentials FROM yixianflow.users WHERE role IS NULL`) {
    try {
      const account = credentialSchema.parse(JSON.parse(decryptWebSecret(record.credentials, `account:${baseUrl}:${record.id}`)));
      if (account.baseUrl !== baseUrl || account.user.id !== record.id || account.user.role === undefined) continue;
      await sql`UPDATE yixianflow.users SET role = ${account.user.role} WHERE id = ${record.id} AND role IS NULL`;
    } catch { console.warn(`[web] account role could not be restored userId=${record.id}`); }
  }
  await sql`UPDATE yixianflow.projectActivity AS activity SET "platformOnly" = true
    FROM yixianflow.users AS account WHERE account.id = activity."userId" AND account.role >= 10 AND NOT activity."platformOnly"`;
}

export async function startWebLogin(req: Request, res: Response, screen: "signin" | "signup") {
  const sql = getWebDatabase();
  const state = randomBytes(32).toString("base64url");
  const browser = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const hash = hashWebToken(state);
  const previous = readCookie(req, loginCookie);
  await sql`DELETE FROM yixianflow.logins WHERE "expiresAt" <= CURRENT_TIMESTAMP OR "browserHash" = ${hashWebToken(previous ?? "")}`;
  await sql`INSERT INTO yixianflow.logins (hash, "browserHash", verifier)
    VALUES (${hash}, ${hashWebToken(browser)}, ${encryptWebSecret(verifier, `login:${hash}`)})`;
  res.cookie(loginCookie, browser, { ...cookieOptions, maxAge: 10 * 60_000 });
  const url = new URL("/toonflow/authorize", getBaseUrl());
  url.search = new URLSearchParams({ client_id: "toonflow", redirect_uri: `${getWebOrigin()}${getWebBasePath()}/api/account/callback`, state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", screen,
    client_version: req.app.locals.appVersion || process.env.appVersion || "2.0.0" }).toString();
  return { url: url.href, browserOpened: false };
}

export async function completeWebLogin(req: Request, res: Response, state: string, code?: string, error?: string) {
  const browser = readCookie(req, loginCookie);
  if (!browser) throw Object.assign(new Error("登录已过期，请重新登录"), { status: 400 });
  const sql = getWebDatabase();
  const hash = hashWebToken(state);
  // 原子领取后保留记录，退出或重新登录仍能取消正在交换凭据的请求。
  const [login] = await sql`UPDATE yixianflow.logins SET "claimedAt" = CURRENT_TIMESTAMP WHERE hash = ${hash}
    AND "browserHash" = ${hashWebToken(browser)} AND "expiresAt" > CURRENT_TIMESTAMP AND "claimedAt" IS NULL RETURNING verifier`;
  if (!login) throw Object.assign(new Error("登录已过期或状态不匹配"), { status: 400 });
  res.clearCookie(loginCookie, cookieOptions);
  if (error === "access_denied") {
    await sql`DELETE FROM yixianflow.logins WHERE hash = ${hash}`;
    return;
  }
  if (error || !code) throw Object.assign(new Error("授权未完成，请重新登录"), { status: 400 });
  const baseUrl = getBaseUrl();
  const response = await fetch(`${baseUrl}/api/toonflow/auth/token`, { method: "POST", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(30000), headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, code_verifier: decryptWebSecret(login.verifier, `login:${hash}`),
      redirect_uri: `${getWebOrigin()}${getWebBasePath()}/api/account/callback`, client_version: req.app.locals.appVersion || process.env.appVersion || "2.0.0" }) });
  const body = await response.json() as { success?: boolean; data?: unknown; error_code?: string };
  if (!response.ok || body.success !== true) throw Object.assign(new Error("UnionAIGC 授权失败，请重新登录"), { status: 400 });
  const account = credentialSchema.parse({ ...body.data as object, baseUrl });
  account.user = (await requireWebUser(account, req.app.locals.appVersion || process.env.appVersion || "2.0.0")).user;
  const extendedLogin = account.user.role === ordinaryWebRole;
  const sessionSeconds = extendedLogin ? extendedSessionSeconds : shortSessionSeconds;
  const token = randomBytes(32).toString("base64url");
  const oldToken = readCookie(req, sessionCookie);
  await sql.begin(async transaction => {
    const remaining = await transaction`DELETE FROM yixianflow.logins WHERE hash = ${hash}
      AND "browserHash" = ${hashWebToken(browser)} AND "claimedAt" IS NOT NULL AND "expiresAt" > CURRENT_TIMESTAMP RETURNING hash`;
    if (!remaining.length) throw Object.assign(new Error("此次登录已取消，请重新登录"), { status: 400 });
    await transaction`INSERT INTO yixianflow.users (id, credentials, name, role)
      VALUES (${account.user.id}, ${encryptWebSecret(JSON.stringify(account), `account:${baseUrl}:${account.user.id}`)}, ${account.user.display_name || account.user.username}, ${account.user.role!})
      ON CONFLICT (id) DO UPDATE SET credentials = EXCLUDED.credentials, name = EXCLUDED.name, role = EXCLUDED.role`;
    if (account.user.role! >= 10) await transaction`UPDATE yixianflow.projectActivity SET "platformOnly" = true WHERE "userId" = ${account.user.id} AND NOT "platformOnly"`;
    await transaction`DELETE FROM yixianflow.sessions WHERE hash = ${hashWebToken(oldToken ?? "")} OR "expiresAt" <= CURRENT_TIMESTAMP`;
    await transaction`INSERT INTO yixianflow.sessions (hash, "userId", "expiresAt", "extendedLogin", "userAgent")
      VALUES (${hashWebToken(token)}, ${account.user.id}, CURRENT_TIMESTAMP + ${sessionSeconds}::integer * INTERVAL '1 second',
        ${extendedLogin}, ${(req.get("user-agent") ?? "").slice(0, 512)})`;
  });
  res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionSeconds * 1000 });
  console.info(`[web] login userId=${account.user.id}`);
}

export async function logoutWebSession(res?: Response, req?: Request) {
  const sql = getWebDatabase();
  const current = webContext.getStore();
  // 平台暂时不可用时退出请求没有会话上下文，按 Cookie 删除当前会话。
  const token = req && readCookie(req, sessionCookie);
  const sessionHash = current?.sessionHash ?? (token ? hashWebToken(token) : undefined);
  if (sessionHash) await sql`DELETE FROM yixianflow.sessions WHERE hash = ${sessionHash}`;
  if (current) console.info(`[web] logout userId=${current.account.user.id}`);
  const browser = req && readCookie(req, loginCookie);
  if (browser) await sql`DELETE FROM yixianflow.logins WHERE "browserHash" = ${hashWebToken(browser)}`;
  res?.clearCookie(sessionCookie, cookieOptions);
  res?.clearCookie(loginCookie, cookieOptions);
}

export async function listWebSessions() {
  const current = webContext.getStore();
  if (!current) throw Object.assign(new Error("请先登录"), { status: 401 });
  return getWebDatabase()`SELECT id, "userAgent", "seenAt", hash = ${current.sessionHash} AS current FROM yixianflow.sessions
    WHERE "userId" = ${current.account.user.id} AND hash NOT LIKE 'mcp:%' AND ${activeWebSessionCondition()} ORDER BY "seenAt" DESC`;
}

export async function revokeWebSession(id: string) {
  const current = webContext.getStore();
  if (!current) throw Object.assign(new Error("请先登录"), { status: 401 });
  await getWebDatabase()`DELETE FROM yixianflow.sessions WHERE id = ${id} AND "userId" = ${current.account.user.id} AND hash <> ${current.sessionHash}`;
}
