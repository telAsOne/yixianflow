import { SQL } from "bun";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { requireWebAccount, webContext } from "@/lib/webContext";

let database: SQL | undefined;
let secret: Buffer;
let origin: string;
let basePath = "";

export function getWebDatabase() {
  if (!database) throw new Error("网页版数据库尚未初始化");
  return database;
}

export function getWebOrigin() {
  if (!origin) throw new Error("网页版地址尚未配置");
  return origin;
}

export function getWebBasePath() {
  return basePath;
}

export function hashWebToken(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function encryptWebSecret(value: string, scope: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, nonce);
  cipher.setAAD(Buffer.from(scope));
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), encrypted].map(part => part.toString("base64url")).join(".");
}

export function decryptWebSecret(value: string, scope: string) {
  const [nonce, tag, encrypted, extra] = value.split(".");
  if (!nonce || !tag || !encrypted || extra !== undefined) throw new Error("服务端凭据无法解密");
  const decipher = createDecipheriv("aes-256-gcm", secret, Buffer.from(nonce, "base64url"));
  decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}

export async function initializeWebStore() {
  const address = new URL(process.env.TOONFLOW_WEB_ORIGIN || "");
  if (address.protocol !== "https:" || address.username || address.password || address.pathname !== "/" || address.search || address.hash)
    throw new Error("TOONFLOW_WEB_ORIGIN 必须是固定的 HTTPS 站点地址");
  const connection = new URL(process.env.TOONFLOW_WEB_DATABASE_URL || "");
  if (!["postgres:", "postgresql:"].includes(connection.protocol)) throw new Error("网页版必须使用 PostgreSQL");
  const key = process.env.TOONFLOW_WEB_SECRET || "";
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error("TOONFLOW_WEB_SECRET 必须是 32 字节随机密钥的十六进制值");
  secret = Buffer.from(key, "hex");
  origin = address.origin;
  basePath = process.env.TOONFLOW_WEB_BASE_PATH || "";
  if (!/^(?:\/[a-zA-Z0-9_-]+)*$/.test(basePath)) throw new Error("TOONFLOW_WEB_BASE_PATH 必须为空或不带末尾斜杠的子路径");
  database = new SQL(connection.href, { max: 10, connectionTimeout: 10, idleTimeout: 30 });
  const sql = database;
  await sql`CREATE SCHEMA IF NOT EXISTS yixianflow`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.users (
    id INTEGER PRIMARY KEY, credentials TEXT NOT NULL, settings JSONB NOT NULL DEFAULT '{}'
  )`;
  await sql`ALTER TABLE yixianflow.users ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE yixianflow.users ADD COLUMN IF NOT EXISTS role INTEGER`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.sessions (
    hash TEXT PRIMARY KEY, "userId" INTEGER NOT NULL REFERENCES yixianflow.users(id),
    "expiresAt" TIMESTAMPTZ NOT NULL, "seenAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`;
  // 旧会话按签发时的时限处理，空闲超时的旧 Cookie 不会因此恢复有效。
  await sql`ALTER TABLE yixianflow.sessions ADD COLUMN IF NOT EXISTS "extendedLogin" BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE yixianflow.sessions ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid()`;
  await sql`ALTER TABLE yixianflow.sessions ADD COLUMN IF NOT EXISTS "userAgent" TEXT NOT NULL DEFAULT ''`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS "sessionsId" ON yixianflow.sessions (id)`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.logins (
    hash TEXT PRIMARY KEY, "browserHash" TEXT NOT NULL, verifier TEXT NOT NULL, "claimedAt" TIMESTAMPTZ,
    "expiresAt" TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '10 minutes')
  )`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.projects (
    id UUID PRIMARY KEY, "ownerId" INTEGER NOT NULL REFERENCES yixianflow.users(id), name TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "lastOpenedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`;
  await sql`CREATE INDEX IF NOT EXISTS "projectsOwner" ON yixianflow.projects ("ownerId", "lastOpenedAt" DESC)`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.mcpAccess (
    id UUID PRIMARY KEY, "userId" INTEGER NOT NULL REFERENCES yixianflow.users(id),
    "projectId" UUID NOT NULL REFERENCES yixianflow.projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL, permission TEXT NOT NULL CHECK (permission IN ('read', 'edit')), "tokenHash" TEXT NOT NULL UNIQUE,
    revoked BOOLEAN NOT NULL DEFAULT false, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 days')
  )`;
  await sql`CREATE INDEX IF NOT EXISTS "mcpAccessUser" ON yixianflow.mcpAccess ("userId", "createdAt" DESC)`;
  await sql`ALTER TABLE yixianflow.mcpAccess ADD COLUMN IF NOT EXISTS scopes JSONB NOT NULL DEFAULT '[]'`;
  await sql`UPDATE yixianflow.mcpAccess SET scopes = scopes - 'generateAudio' WHERE scopes ? 'generateAudio'`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.mcpOperations (
    "accessId" UUID NOT NULL REFERENCES yixianflow.mcpAccess(id) ON DELETE CASCADE, "requestId" UUID NOT NULL,
    hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running', result JSONB, error TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("accessId", "requestId")
  )`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.projectMembers (
    "projectId" UUID NOT NULL REFERENCES yixianflow.projects(id) ON DELETE CASCADE,
    "userId" INTEGER NOT NULL REFERENCES yixianflow.users(id), role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    "joinedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("projectId", "userId")
  )`;
  await sql`CREATE INDEX IF NOT EXISTS "projectMembersUser" ON yixianflow.projectMembers ("userId")`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.projectInvites (
    hash TEXT PRIMARY KEY, "projectId" UUID NOT NULL REFERENCES yixianflow.projects(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')), "createdBy" INTEGER NOT NULL REFERENCES yixianflow.users(id),
    "expiresAt" TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '7 days'),
    "acceptedBy" INTEGER REFERENCES yixianflow.users(id), revoked BOOLEAN NOT NULL DEFAULT false
  )`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.projectActivity (
    id BIGSERIAL PRIMARY KEY, "projectId" UUID NOT NULL REFERENCES yixianflow.projects(id) ON DELETE CASCADE,
    "userId" INTEGER NOT NULL REFERENCES yixianflow.users(id), name TEXT NOT NULL, action TEXT NOT NULL,
    path TEXT NOT NULL DEFAULT '', "nodeIds" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`;
  await sql`ALTER TABLE yixianflow.projectActivity ADD COLUMN IF NOT EXISTS "platformOnly" BOOLEAN NOT NULL DEFAULT false`;
  await sql`CREATE INDEX IF NOT EXISTS "projectActivityPage" ON yixianflow.projectActivity ("projectId", id DESC)`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.localDevices (
    id UUID PRIMARY KEY, "tokenHash" TEXT NOT NULL UNIQUE, "pairHash" TEXT UNIQUE, "pairExpiresAt" TIMESTAMPTZ,
    name TEXT NOT NULL, "ownerId" INTEGER REFERENCES yixianflow.users(id), "ownerName" TEXT,
    "lastSeenAt" TIMESTAMPTZ, approved BOOLEAN NOT NULL DEFAULT false, paused BOOLEAN NOT NULL DEFAULT false,
    "autoExecute" BOOLEAN NOT NULL DEFAULT false, version TEXT NOT NULL DEFAULT '', revoked BOOLEAN NOT NULL DEFAULT false
  )`;
  await sql`ALTER TABLE yixianflow.sessions ADD COLUMN IF NOT EXISTS "localDeviceId" UUID REFERENCES yixianflow.localDevices(id) ON DELETE SET NULL`;
  await sql`ALTER TABLE yixianflow.mcpAccess ADD COLUMN IF NOT EXISTS "deviceId" UUID REFERENCES yixianflow.localDevices(id) ON DELETE SET NULL`;
  await sql`CREATE TABLE IF NOT EXISTS yixianflow.localCalls (
    id UUID PRIMARY KEY, "deviceId" UUID NOT NULL REFERENCES yixianflow.localDevices(id),
    "ownerId" INTEGER NOT NULL REFERENCES yixianflow.users(id), "sessionHash" TEXT NOT NULL,
    request JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'queued', nonce TEXT, result JSONB, error TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "claimedAt" TIMESTAMPTZ,
    "expiresAt" TIMESTAMPTZ NOT NULL, "finishedAt" TIMESTAMPTZ
  )`;
  await sql`CREATE INDEX IF NOT EXISTS "localCallsDevice" ON yixianflow.localCalls ("deviceId", status, "createdAt")`;
}

export async function getWebSettings(): Promise<Record<string, unknown>> {
  const sql = getWebDatabase();
  const [user] = await sql`SELECT settings FROM yixianflow.users WHERE id = ${requireWebAccount().user.id}`;
  return user?.settings ?? {};
}

export async function saveWebSettings(settings: Record<string, unknown>) {
  const sql = getWebDatabase();
  const content = { ...settings };
  for (const key of ["customProviders", "mediaProviderConfigs", "defaultModels", "yixianConfig"]) delete content[key];
  const [user] = await sql`UPDATE yixianflow.users AS currentUser SET settings = ${content}::jsonb || COALESCE(
    (SELECT jsonb_object_agg(key, value) FROM jsonb_each(currentUser.settings)
      WHERE key IN ('customProviders', 'mediaProviderConfigs', 'defaultModels', 'yixianConfig')), '{}'::jsonb)
    WHERE id = ${requireWebAccount().user.id} RETURNING settings`;
  const context = webContext.getStore();
  if (context) context.settings = user.settings;
}

export async function saveWebManagedSettings(settings: Record<string, unknown>) {
  const sql = getWebDatabase();
  // ACT: 模型目录同步只更新托管字段，保留其他请求刚保存的个人设置。
  const [user] = await sql`UPDATE yixianflow.users SET settings = settings || ${settings}::jsonb
    WHERE id = ${requireWebAccount().user.id} AND settings IS DISTINCT FROM settings || ${settings}::jsonb RETURNING settings`;
  const context = webContext.getStore();
  if (context) context.settings = user?.settings ?? await getWebSettings();
}
