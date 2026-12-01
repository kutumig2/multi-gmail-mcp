// Gmail APIとのやり取り（検索・閲覧・下書き作成のみ。送信の処理はありません）
import { config } from "./config.js";
import {
  headerValue,
  decodeMimeWords,
  extractBody,
  buildRawMessage,
  extractEmailAddress,
} from "./mime.js";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const tokenCache = new Map(); // slot -> { token, expiresAt }

export class GmailError extends Error {}

async function getAccessToken(account) {
  const cached = tokenCache.get(account.slot);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: account.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.error === "invalid_grant") {
      throw new GmailError(
        `「${account.name}」のログイン情報が無効になっています。設定ページからこのアカウントにログインし直して、ACCOUNT_${account.slot}_REFRESH_TOKEN を新しい値に置き換えてください。`
      );
    }
    throw new GmailError(`「${account.name}」の認証に失敗しました（${data.error || res.status}）。`);
  }
  tokenCache.set(account.slot, {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  });
  return data.access_token;
}

async function api(account, path, options = {}, retried = false) {
  const token = await getAccessToken(account);
  const res = await fetch(`${API}/${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  if (res.status === 401 && !retried) {
    tokenCache.delete(account.slot);
    return api(account, path, options, true);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || res.statusText;
    if (res.status === 404) throw new GmailError(`見つかりませんでした（${account.name}）。IDが正しいか、別のアカウントのメールでないか確認してください。`);
    if (res.status === 403) throw new GmailError(`権限がありません（${account.name}）: ${msg}`);
    throw new GmailError(`Gmailでエラーが発生しました（${account.name}）: ${msg}`);
  }
  return data;
}

export async function getEmailAddress(account) {
  if (account.email) return account.email;
  const p = await api(account, "profile");
  account.email = p.emailAddress;
  return account.email;
}

function summarize(msg) {
  const h = msg.payload?.headers || [];
  return {
    id: msg.id,
    threadId: msg.threadId,
    date: decodeMimeWords(headerValue(h, "Date")),
    from: decodeMimeWords(headerValue(h, "From")),
    to: decodeMimeWords(headerValue(h, "To")),
    subject: decodeMimeWords(headerValue(h, "Subject")) || "（件名なし）",
    snippet: msg.snippet || "",
    unread: (msg.labelIds || []).includes("UNREAD"),
  };
}

export async function searchMessages(account, query, maxResults) {
  const params = new URLSearchParams({ maxResults: String(maxResults) });
  if (query) params.set("q", query);
  const list = await api(account, `messages?${params}`);
  const ids = (list.messages || []).map((m) => m.id);
  const meta = "format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date";
  const msgs = await Promise.all(ids.map((id) => api(account, `messages/${id}?${meta}`)));
  return msgs.map(summarize);
}

function fullMessage(msg, maxChars) {
  const s = summarize(msg);
  const h = msg.payload?.headers || [];
  const { body, attachments } = extractBody(msg.payload);
  const truncated = body.length > maxChars;
  return {
    ...s,
    cc: decodeMimeWords(headerValue(h, "Cc")),
    body: truncated ? body.slice(0, maxChars) + "\n…（長いため途中で省略しました）" : body,
    attachments,
  };
}

export async function getMessage(account, id) {
  const msg = await api(account, `messages/${encodeURIComponent(id)}?format=full`);
  return fullMessage(msg, 20000);
}

export async function getThread(account, id) {
  const t = await api(account, `threads/${encodeURIComponent(id)}?format=full`);
  return (t.messages || []).map((m) => fullMessage(m, 6000));
}

export async function createDraft(account, { to, cc, bcc, subject, body, replyToMessageId }) {
  let threadId;
  let inReplyTo;
  let references;

  if (replyToMessageId) {
    const meta =
      "format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Reply-To";
    const orig = await api(account, `messages/${encodeURIComponent(replyToMessageId)}?${meta}`);
    const h = orig.payload?.headers || [];
    threadId = orig.threadId;
    inReplyTo = headerValue(h, "Message-ID");
    references = [headerValue(h, "References"), inReplyTo].filter(Boolean).join(" ");
    if (!to) {
      to = extractEmailAddress(decodeMimeWords(headerValue(h, "Reply-To") || headerValue(h, "From")));
    }
    if (!subject) {
      const s = decodeMimeWords(headerValue(h, "Subject"));
      subject = /^re:/i.test(s) ? s : `Re: ${s}`;
    }
  }

  if (!to) throw new GmailError("宛先（to）を指定してください。");

  const raw = buildRawMessage({ to, cc, bcc, subject: subject || "", body, inReplyTo, references });
  const draft = await api(account, "drafts", {
    method: "POST",
    body: JSON.stringify({ message: threadId ? { raw, threadId } : { raw } }),
  });
  const email = await getEmailAddress(account).catch(() => "");
  return {
    draftId: draft.id,
    threadId: draft.message?.threadId,
    to,
    subject,
    link: `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#drafts`,
  };
}
