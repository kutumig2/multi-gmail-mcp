// サーバー本体：設定ページ・Googleログイン・Claude用の接続口（/mcp/...）
import crypto from "node:crypto";
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  config,
  MAX_ACCOUNTS,
  secretIsUsable,
  connectorKey,
  setupToken,
  sign,
  safeEqual,
  redirectUri,
} from "./config.js";
import { buildMcpServer, accounts } from "./tools.js";

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly", // 読む
  "https://www.googleapis.com/auth/gmail.compose", // 下書きを作る
];

const app = express();
app.disable("x-powered-by");

// ---------- 画面の共通部品 ----------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function page(title, inner) {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--text:#1d2430;--muted:#5b6575;--line:#dde2ea;--accent:#1f6feb;--ok:#1a7f37;--ng:#cf222e}
@media (prefers-color-scheme: dark){:root{--bg:#0f1318;--card:#171c23;--text:#e6e9ee;--muted:#9aa4b2;--line:#2a313b;--accent:#4c8dff;--ok:#3fb950;--ng:#f85149}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif;line-height:1.7}
main{max-width:720px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:1.4rem;margin:0 0 16px}h2{font-size:1.1rem;margin:28px 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:12px 0}
.muted{color:var(--muted);font-size:.92rem}.ok{color:var(--ok);font-weight:600}.ng{color:var(--ng);font-weight:600}
code,textarea,.copy{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.88rem}
.copybox{display:flex;gap:8px;align-items:stretch;margin:6px 0}
.copybox input,textarea{flex:1;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text)}
textarea{min-height:90px;word-break:break-all}
button,.btn{display:inline-block;padding:8px 14px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;text-decoration:none;font-size:.95rem;cursor:pointer;white-space:nowrap}
.btn.sub{background:transparent;color:var(--accent)}
table{width:100%;border-collapse:collapse}td{padding:10px 6px;border-top:1px solid var(--line);vertical-align:middle}
.warn{border-color:var(--ng)}
</style></head><body><main>${inner}</main>
<script>
document.querySelectorAll("[data-copy]").forEach(b=>b.addEventListener("click",()=>{
 const el=document.getElementById(b.dataset.copy);
 navigator.clipboard.writeText(el.value).then(()=>{const t=b.textContent;b.textContent="コピーしました";setTimeout(()=>b.textContent=t,1500)}).catch(()=>{el.select()});
}));
</script></body></html>`;
}

function copyBox(id, value, multiline = false) {
  const field = multiline
    ? `<textarea id="${id}" readonly>${esc(value)}</textarea>`
    : `<input id="${id}" value="${esc(value)}" readonly>`;
  return `<div class="copybox">${field}<button type="button" data-copy="${id}">コピー</button></div>`;
}

function setupLink() {
  return `/setup/home?t=${setupToken()}`;
}

// ---------- ふつうのページ ----------
app.get("/health", (req, res) => res.type("text").send("ok"));

app.get("/", (req, res) => {
  res.send(
    page(
      "複数Gmailコネクタ",
      `<h1>複数Gmailコネクタは動いています</h1>
       <div class="card">設定は <a href="/setup">設定ページ</a> から行います。</div>`
    )
  );
});

// 設定ページの入口：合言葉（MCP_SECRET）を入力してもらう
app.get("/setup", (req, res) => {
  if (!secretIsUsable()) {
    return res.send(
      page(
        "設定エラー",
        `<h1>最初に「合言葉」を設定します</h1>
         <div class="card">Renderの「Environment」に、次の1つを追加して「Save changes」を押してください。
         <p style="margin:8px 0 0">名前（Key）</p>${copyBox("sk", "MCP_SECRET")}
         <p style="margin:8px 0 0">値（Value）※このページを開くたびに新しく作られます。どれを使ってもOK</p>${copyBox("sv", crypto.randomBytes(24).toString("base64url"))}
         <p class="muted" style="margin-bottom:0">再起動（1〜3分）が終わったら、このページを開き直してください。<br>
         この値は設定ページを開くときに毎回使うので、パスワード管理アプリなどに控えておくと便利です。</p></div>`
      )
    );
  }
  res.send(
    page(
      "設定ページ",
      `<h1>設定ページ</h1>
       <div class="card">
         <p>Renderの「Environment」にある <code>MCP_SECRET</code> の値を貼り付けてください。</p>
         <form method="post" action="/setup">
           <div class="copybox"><input type="password" name="secret" autocomplete="off" required>
           <button type="submit">開く</button></div>
         </form>
       </div>`
    )
  );
});

app.post("/setup", express.urlencoded({ extended: false }), (req, res) => {
  if (!secretIsUsable() || !safeEqual((req.body?.secret || "").trim(), config.secret)) {
    return res
      .status(403)
      .send(page("違います", `<h1>合言葉が違います</h1><div class="card"><a href="/setup">もう一度入力する</a></div>`));
  }
  res.redirect(303, setupLink());
});

function requireSetupToken(req, res) {
  if (!secretIsUsable() || !safeEqual(req.query.t || "", setupToken())) {
    res.status(403).send(page("開けません", `<h1>このページは開けません</h1><div class="card"><a href="/setup">設定ページの入口へ</a></div>`));
    return false;
  }
  return true;
}

app.get("/setup/home", (req, res) => {
  if (!requireSetupToken(req, res)) return;

  const googleOk = config.clientId && config.clientSecret;
  const used = new Map(accounts.map((a) => [a.slot, a]));
  const highest = Math.max(0, ...accounts.map((a) => a.slot));
  const slots = Math.min(MAX_ACCOUNTS, Math.max(2, highest + 1));

  let rows = "";
  for (let i = 1; i <= slots; i++) {
    const a = used.get(i);
    const status = a ? `<span class="ok">設定済み</span>：${esc(a.name)}` : `<span class="muted">未設定</span>`;
    const btn = googleOk
      ? `<a class="btn ${a ? "sub" : ""}" href="/auth/start?t=${setupToken()}&slot=${i}">${a ? "ログインし直す" : "Googleでログイン"}</a>`
      : "";
    rows += `<tr><td>${i}番目</td><td>${status}</td><td style="text-align:right">${btn}</td></tr>`;
  }

  const connectorUrl = `${config.baseUrl}/mcp/${connectorKey()}`;

  res.send(
    page(
      "設定ページ",
      `<h1>設定ページ</h1>

       <h2>① Googleの設定</h2>
       <div class="card ${googleOk ? "" : "warn"}">
         ${
           googleOk
             ? `<span class="ok">✓ GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET は設定済みです</span>`
             : `<span class="ng">GOOGLE_CLIENT_ID と GOOGLE_CLIENT_SECRET をRenderの「Environment」に入れてください。</span>`
         }
         <p class="muted" style="margin-bottom:0">Google Cloudの「承認済みのリダイレクトURI」には、これを登録します：</p>
         ${copyBox("redirect", redirectUri())}
       </div>

       <h2>② Gmailアカウントにログイン</h2>
       <div class="card">
         <table>${rows}</table>
         <p class="muted" style="margin-bottom:0">アカウントは最大${MAX_ACCOUNTS}個まで。1つ設定すると、次の枠が表示されます。</p>
       </div>

       <h2>③ Claudeに登録するURL</h2>
       <div class="card ${accounts.length ? "" : "warn"}">
         ${accounts.length ? "" : `<p class="ng">先に②でアカウントを1つ以上設定してください。</p>`}
         ${copyBox("connector", connectorUrl)}
         <p class="muted" style="margin-bottom:0">⚠ このURLを知っている人は、あなたのメールを読めます。人に教えたり、画面共有で映したりしないでください。</p>
       </div>`
    )
  );
});

// ---------- Googleログイン ----------
app.get("/auth/start", (req, res) => {
  if (!requireSetupToken(req, res)) return;
  const slot = Number(req.query.slot);
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_ACCOUNTS) return res.status(400).send("slotが不正です");
  if (!config.clientId) return res.status(400).send("GOOGLE_CLIENT_ID が未設定です");

  const payload = `${slot}.${Date.now()}`;
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "false",
    state: `${payload}.${sign(payload)}`,
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

app.get("/auth/callback", async (req, res) => {
  const fail = (msg) =>
    res.status(400).send(page("ログイン失敗", `<h1>ログインできませんでした</h1><div class="card warn">${msg}</div>
      <div class="card"><a href="/setup">設定ページへ戻る</a></div>`));

  if (req.query.error) {
    return fail(`Googleからの応答: <code>${esc(req.query.error)}</code><br>途中でキャンセルした場合は、もう一度お試しください。`);
  }
  const [slotStr, ts, sig] = String(req.query.state || "").split(".");
  const payload = `${slotStr}.${ts}`;
  if (!secretIsUsable() || !sig || !safeEqual(sig, sign(payload))) return fail("ページの有効期限が切れたか、正しくない手順で開かれました。設定ページからやり直してください。");
  if (Date.now() - Number(ts) > 15 * 60 * 1000) return fail("時間が経ちすぎました（15分）。設定ページからやり直してください。");
  const slot = Number(slotStr);

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: String(req.query.code || ""),
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: redirectUri(),
        grant_type: "authorization_code",
      }),
    });
    const tok = await tokenRes.json();
    if (!tokenRes.ok) return fail(`トークン取得に失敗しました: <code>${esc(tok.error_description || tok.error)}</code>`);

    const granted = String(tok.scope || "");
    const missing = SCOPES.filter((s) => !granted.includes(s));
    if (missing.length) {
      return fail("Gmailへのアクセス許可のチェックが外れていました。もう一度ログインし、<b>すべての項目にチェックを入れて</b>「続行」を押してください。");
    }
    if (!tok.refresh_token) {
      return fail("長期間使うための情報（リフレッシュトークン）が受け取れませんでした。<br>Googleアカウントの「サードパーティ製のアプリとサービス」からこのアプリへのアクセスを一度削除して、もう一度ログインしてください。");
    }

    const prof = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    }).then((r) => r.json());

    res.send(
      page(
        "ログイン成功",
        `<h1>ログインできました</h1>
         <div class="card"><b>${esc(prof.emailAddress || "")}</b> を <b>${slot}番目</b> のアカウントとして使う準備ができました。<br>
         最後に、下の2つをRenderの「Environment」に追加してください。</div>

         <div class="card">
           <p style="margin:0">1. 名前（Key）</p>${copyBox("k1", `ACCOUNT_${slot}_NAME`)}
           <p class="muted">値（Value）には、あなたが分かる呼び名を入れます（例：仕事用、個人用）。Claudeにはこの名前で指示します。</p>
         </div>

         <div class="card">
           <p style="margin:0">2. 名前（Key）</p>${copyBox("k2", `ACCOUNT_${slot}_REFRESH_TOKEN`)}
           <p style="margin:8px 0 0">値（Value）</p>${copyBox("v2", tok.refresh_token, true)}
           <p class="muted" style="margin-bottom:0">⚠ この値は、あなたのGmailを開ける鍵です。Render以外には貼らないでください。</p>
         </div>

         <div class="card">
           3. Renderで「Save changes」を押すと自動で再起動します（1〜3分）。<br>
           終わったら <a href="${setupLink()}">設定ページ</a> を開き直し、「設定済み」になっていることを確認してください。
         </div>`
      )
    );
  } catch (e) {
    console.error(e);
    fail(`予期しないエラー: ${esc(e.message)}`);
  }
});

// ---------- Claude用の接続口 ----------
const mcpGuard = (req, res, next) => {
  if (!secretIsUsable() || !safeEqual(req.params.key || "", connectorKey())) {
    return res.status(404).json({ error: "not found" });
  }
  next();
};

app.post("/mcp/:key", mcpGuard, express.json({ limit: "2mb" }), async (req, res) => {
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  }
});

const notAllowed = (req, res) =>
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
app.get("/mcp/:key", mcpGuard, notAllowed);
app.delete("/mcp/:key", mcpGuard, notAllowed);

app.listen(config.port, () => {
  console.log(`複数Gmailコネクタ起動: ${config.baseUrl}`);
  console.log(`設定済みアカウント: ${accounts.length}件`);
  if (!secretIsUsable()) console.log("注意: MCP_SECRET が未設定または短すぎます");
  if (!config.clientId || !config.clientSecret) console.log("注意: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET が未設定です");
});
