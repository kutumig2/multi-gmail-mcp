// テスト用：GoogleのサーバーをまねるMock（本物のGmailには一切つながりません）
import fs from "node:fs";

const realFetch = globalThis.fetch;
const DRAFT_LOG = process.env.MOCK_DRAFT_LOG;

// ISO-2022-JP（日本の古いメールでよく使われる文字コード）で書かれた本文
// 「お世話になっております。\n見積書を添付します。」
const isoBody = Buffer.from(
  "1b2442242a40244f43244b244a24432446242a246a245e243921231b28420a1b2442382b40513d712472453a49552437245e243921231b2842",
  "hex"
);

const messages = {
  acc1: {
    m1: {
      id: "m1",
      threadId: "t1",
      snippet: "見積もりの件です",
      labelIds: ["UNREAD", "INBOX"],
      payload: {
        mimeType: "multipart/mixed",
        headers: [
          { name: "From", value: "=?ISO-2022-JP?B?GyRCOzNFRBsoQiAbJEJCQE86GyhC?= <yamada@example.com>" },
          { name: "To", value: "work@example.com" },
          { name: "Subject", value: "=?UTF-8?B?44GK6KaL56mN44KC44KK44Gu5Lu2?=" },
          { name: "Date", value: "Tue, 3 Nov 2026 10:00:00 +0900" },
          { name: "Message-ID", value: "<orig-123@example.com>" },
        ],
        parts: [
          {
            mimeType: "text/plain",
            headers: [{ name: "Content-Type", value: 'text/plain; charset="ISO-2022-JP"' }],
            body: { data: isoBody.toString("base64url"), size: isoBody.length },
          },
          { mimeType: "application/pdf", filename: "見積書.pdf", body: { size: 20480, attachmentId: "x" } },
        ],
      },
    },
  },
  acc2: {
    m9: {
      id: "m9",
      threadId: "t9",
      snippet: "週末の予定",
      labelIds: ["INBOX"],
      payload: {
        mimeType: "text/html",
        headers: [
          { name: "From", value: "friend@example.com" },
          { name: "Subject", value: "週末" },
          { name: "Date", value: "Mon, 2 Nov 2026 09:00:00 +0900" },
        ],
        body: { data: Buffer.from("<p>こんにちは<br>土曜どう？</p>").toString("base64url") },
      },
    },
  },
};

const tokens = { "refresh-1": "acc1", "refresh-2": "acc2" };
const emails = { acc1: "work@example.com", acc2: "me@example.com" };

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === "string" ? url : url.url);
  if (u.hostname === "oauth2.googleapis.com") {
    const p = new URLSearchParams(opts.body);
    const acc = tokens[p.get("refresh_token")];
    if (!acc) return json({ error: "invalid_grant" }, 400);
    return json({ access_token: `access-${acc}`, expires_in: 3600 });
  }
  if (u.hostname === "gmail.googleapis.com") {
    const acc = String(opts.headers?.Authorization || "").replace("Bearer access-", "");
    const box = messages[acc];
    if (!box) return json({ error: { message: "unauth" } }, 401);
    const path = u.pathname.replace("/gmail/v1/users/me/", "");
    if (path === "profile") return json({ emailAddress: emails[acc] });
    if (path === "messages") return json({ messages: Object.keys(box).map((id) => ({ id })) });
    if (path.startsWith("messages/")) {
      const m = box[decodeURIComponent(path.split("/")[1])];
      return m ? json(m) : json({ error: { message: "not found" } }, 404);
    }
    if (path === "drafts" && opts.method === "POST") {
      if (DRAFT_LOG) fs.appendFileSync(DRAFT_LOG, JSON.stringify({ acc, ...JSON.parse(opts.body) }) + "\n");
      return json({ id: "d1", message: { threadId: JSON.parse(opts.body).message.threadId || "new" } });
    }
    return json({ error: { message: "unknown " + path } }, 404);
  }
  return realFetch(url, opts);
};
