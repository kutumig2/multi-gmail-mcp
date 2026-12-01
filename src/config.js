// 設定の読み込み（Renderの「Environment」で設定した値を読みます）
import crypto from "node:crypto";

export const MAX_ACCOUNTS = 10;

const PORT = Number(process.env.PORT || 3000);

function trimSlash(s) {
  return s.replace(/\/+$/, "");
}

export const config = {
  port: PORT,
  // Renderでは RENDER_EXTERNAL_URL が自動で入ります
  baseUrl: trimSlash(
    process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`
  ),
  clientId: (process.env.GOOGLE_CLIENT_ID || "").trim(),
  clientSecret: (process.env.GOOGLE_CLIENT_SECRET || "").trim(),
  secret: (process.env.MCP_SECRET || "").trim(),
};

// 「秘密の合言葉」(MCP_SECRET) から、URLに使える文字だけの鍵を作る
function derive(purpose) {
  return crypto.createHmac("sha256", config.secret).update(purpose).digest("hex").slice(0, 40);
}

export function secretIsUsable() {
  return config.secret.length >= 16;
}

export function connectorKey() {
  return derive("mcp-connector");
}

export function setupToken() {
  return derive("setup-page");
}

export function sign(value) {
  return crypto.createHmac("sha256", config.secret).update(value).digest("hex").slice(0, 32);
}

export function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export const redirectUri = () => `${config.baseUrl}/auth/callback`;

// ACCOUNT_1_NAME / ACCOUNT_1_REFRESH_TOKEN ... ACCOUNT_10_* を読み込む
export function loadAccounts() {
  const accounts = [];
  for (let i = 1; i <= MAX_ACCOUNTS; i++) {
    const token = (process.env[`ACCOUNT_${i}_REFRESH_TOKEN`] || "").trim();
    if (!token) continue;
    const name = (process.env[`ACCOUNT_${i}_NAME`] || "").trim() || `アカウント${i}`;
    accounts.push({ slot: i, name, refreshToken: token, email: null });
  }
  return accounts;
}
