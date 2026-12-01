// 動作確認用テスト（ニセのGoogleを使うので、本物のメールには触れません）
// 実行: npm test
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { decodeMimeWords, encodeWord, buildRawMessage } from "../src/mime.js";

let passed = 0;
function ok(name, fn) {
  try {
    fn();
    passed++;
    console.log("  ✓", name);
  } catch (e) {
    console.log("  ✗", name, "\n   ", e.message);
    process.exitCode = 1;
  }
}

console.log("■ 文字コードのテスト");
ok("ISO-2022-JPの差出人名を読める", () =>
  assert.equal(decodeMimeWords("=?ISO-2022-JP?B?GyRCOzNFRBsoQiAbJEJCQE86GyhC?="), "山田 太郎"));
ok("UTF-8の件名を読める", () => assert.equal(decodeMimeWords("=?UTF-8?B?44GK6KaL56mN44KC44KK44Gu5Lu2?="), "お見積もりの件"));
ok("長い日本語件名を分割して往復できる", () => {
  const s = "【重要】来週の打ち合わせ日程と見積もり内容の最終確認についてのご連絡";
  const enc = encodeWord(s);
  assert.ok(enc.split("\r\n ").every((w) => w.length <= 76));
  assert.equal(decodeMimeWords(enc.replace(/\r\n /g, " ")), s);
});
ok("ヘッダーに改行を入れられない（なりすまし対策）", () => {
  const raw = Buffer.from(buildRawMessage({ to: "a@example.com\r\nBcc: evil@example.com", subject: "x", body: "y" }), "base64url").toString();
  assert.ok(!/^Bcc:/m.test(raw));
});

// ---- サーバーを起動して、Claudeと同じ手順で呼び出す ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mgm-"));
const draftLog = path.join(tmp, "drafts.jsonl");
const PORT = 3999;
const SECRET = "test-secret-1234567890";
const key = crypto.createHmac("sha256", SECRET).update("mcp-connector").digest("hex").slice(0, 40);

const child = spawn(process.execPath, ["--import", "./test/mock-google.js", "src/server.js"], {
  env: {
    ...process.env,
    PORT: String(PORT),
    MCP_SECRET: SECRET,
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "csec",
    ACCOUNT_1_NAME: "仕事用",
    ACCOUNT_1_REFRESH_TOKEN: "refresh-1",
    ACCOUNT_2_NAME: "個人用",
    ACCOUNT_2_REFRESH_TOKEN: "refresh-2",
    MOCK_DRAFT_LOG: draftLog,
  },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise((r) => child.stdout.once("data", r));

const base = `http://localhost:${PORT}`;
let rpcId = 0;
async function rpc(method, params, k = key) {
  const res = await fetch(`${base}/mcp/${k}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const t = await res.text();
  if (res.status !== 200) return { status: res.status };
  const line = t.split("\n").find((l) => l.startsWith("data: "));
  return JSON.parse(line ? line.slice(6) : t);
}
const call = async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).result;

console.log("■ Claudeとの接続テスト");
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
ok("初期化に成功する", () => assert.equal(init.result.serverInfo.name, "multi-gmail"));

const list = await rpc("tools/list", {});
const names = list.result.tools.map((t) => t.name).sort();
ok("道具は5つで、送信系の道具はない", () =>
  assert.deepEqual(names, ["create_draft", "list_accounts", "read_email", "read_thread", "search_emails"]));

const bad = await rpc("tools/list", {}, "wrongkey");
ok("間違った鍵 → 404", () => assert.equal(bad.status, 404));

const acc = await call("list_accounts");
ok("2つのアカウントが見える", () => {
  assert.match(acc.content[0].text, /仕事用: work@example.com/);
  assert.match(acc.content[0].text, /個人用: me@example.com/);
});

const all = await call("search_emails", { query: "" });
ok("全アカウントまとめて検索できる", () => {
  const t = all.content[0].text;
  assert.match(t, /【仕事用】1件/);
  assert.match(t, /【個人用】1件/);
  assert.match(t, /山田 太郎/);
  assert.match(t, /お見積もりの件（未読）/);
});

const one = await call("read_email", { account: "仕事用", message_id: "m1" });
ok("ISO-2022-JPの本文と添付ファイル名を読める", () => {
  assert.match(one.content[0].text, /お世話になっております。/);
  assert.match(one.content[0].text, /見積書\.pdf（20KB）/);
});

const html = await call("read_email", { account: "me@example.com", message_id: "m9" });
ok("メールアドレスでもアカウント指定でき、HTMLメールを文字にできる", () =>
  assert.match(html.content[0].text, /こんにちは\n土曜どう？/));

const wrongAcc = await call("read_email", { account: "仕事用", message_id: "m9" });
ok("別アカウントのメールIDはエラーで教えてくれる", () => {
  assert.equal(wrongAcc.isError, true);
  assert.match(wrongAcc.content[0].text, /別のアカウント/);
});

const noAcc = await call("read_email", { message_id: "m1" });
ok("アカウント未指定のときは選択肢を返す", () => assert.match(noAcc.content[0].text, /仕事用.*個人用/));

const draft = await call("create_draft", { account: "仕事用", reply_to_message_id: "m1", body: "山田様\n\nご連絡ありがとうございます。\n確認いたします。" });
ok("返信の下書きを作れる（送信はしない）", () => assert.match(draft.content[0].text, /まだ送信されていません/));

const logged = fs.readFileSync(draftLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const raw = Buffer.from(logged[0].message.raw, "base64url").toString();
ok("下書きは正しいアカウント・スレッドに入る", () => {
  assert.equal(logged[0].acc, "acc1");
  assert.equal(logged[0].message.threadId, "t1");
});
ok("返信先・件名・返信ヘッダーが自動で入る", () => {
  assert.match(raw, /^To: yamada@example\.com$/m);
  assert.match(raw, /^In-Reply-To: <orig-123@example\.com>$/m);
  assert.equal(decodeMimeWords(/^Subject: (.*)$/m.exec(raw)[1]), "Re: お見積もりの件");
  const body = Buffer.from(raw.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString();
  assert.match(body, /ご連絡ありがとうございます。/);
});

console.log("■ 設定ページのテスト");
const setup = await fetch(`${base}/setup`).then((r) => r.text());
ok("設定ページの入口が開く", () => assert.match(setup, /MCP_SECRET/));
const badPost = await fetch(`${base}/setup`, { method: "POST", body: new URLSearchParams({ secret: "nope" }), redirect: "manual" });
ok("合言葉が違うと入れない", () => assert.equal(badPost.status, 403));
const goodPost = await fetch(`${base}/setup`, { method: "POST", body: new URLSearchParams({ secret: SECRET }), redirect: "manual" });
const home = await fetch(base + goodPost.headers.get("location")).then((r) => r.text());
ok("正しい合言葉で設定ページが開き、接続用URLが表示される", () => {
  assert.match(home, /設定済み<\/span>：仕事用/);
  assert.match(home, new RegExp(`/mcp/${key}`));
  assert.match(home, /\/auth\/callback/);
});
const start = await fetch(`${base}/auth/start?t=${new URL(base + goodPost.headers.get("location")).searchParams.get("t")}&slot=3`, { redirect: "manual" });
ok("Googleログインに正しい権限で飛ぶ（送信専用の権限は求めない）", () => {
  const loc = new URL(start.headers.get("location"));
  assert.equal(loc.hostname, "accounts.google.com");
  const scope = loc.searchParams.get("scope");
  assert.match(scope, /gmail\.readonly/);
  assert.match(scope, /gmail\.compose/);
  assert.doesNotMatch(scope, /gmail\.send|mail\.google\.com/);
  assert.equal(loc.searchParams.get("access_type"), "offline");
});
const forged = await fetch(`${base}/auth/callback?code=x&state=1.${Date.now()}.forged`);
ok("偽のログイン応答ははじく", () => assert.equal(forged.status, 400));

child.kill();
console.log(`\n結果: ${passed}件 成功${process.exitCode ? "、失敗あり" : "、すべてOK"}`);
