// Claudeから使える「道具」（ツール）の定義
// ※ 安全のため、メールの送信・削除・ラベル変更の道具は入れていません
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadAccounts } from "./config.js";
import {
  GmailError,
  getEmailAddress,
  searchMessages,
  getMessage,
  getThread,
  createDraft,
} from "./gmail.js";

const accounts = loadAccounts();

function text(t) {
  return { content: [{ type: "text", text: t }] };
}

function fail(t) {
  return { content: [{ type: "text", text: t }], isError: true };
}

function accountListText() {
  return accounts.map((a) => `「${a.name}」${a.email ? `（${a.email}）` : ""}`).join("、");
}

async function resolveAccount(input) {
  if (!accounts.length) {
    throw new GmailError("アカウントがまだ設定されていません。設定ページからGmailにログインしてください。");
  }
  if (!input) {
    if (accounts.length === 1) return accounts[0];
    throw new GmailError(`どのアカウントか指定してください。使えるアカウント: ${accountListText()}`);
  }
  const key = String(input).trim().toLowerCase();
  let hit = accounts.find((a) => a.name.toLowerCase() === key);
  if (!hit) {
    await Promise.all(accounts.map((a) => getEmailAddress(a).catch(() => null)));
    hit = accounts.find((a) => (a.email || "").toLowerCase() === key);
  }
  if (!hit) {
    throw new GmailError(`「${input}」というアカウントは見つかりません。使えるアカウント: ${accountListText()}`);
  }
  return hit;
}

function formatSummary(m, accountName) {
  return [
    `■ ${m.subject}${m.unread ? "（未読）" : ""}`,
    `  アカウント: ${accountName}`,
    `  日時: ${m.date}`,
    `  差出人: ${m.from}`,
    `  宛先: ${m.to}`,
    `  概要: ${m.snippet}`,
    `  message_id: ${m.id} / thread_id: ${m.threadId}`,
  ].join("\n");
}

function formatFull(m) {
  const att = m.attachments.length
    ? m.attachments.map((a) => `${a.filename}（${Math.ceil(a.size / 1024)}KB）`).join("、")
    : "なし";
  return [
    `件名: ${m.subject}`,
    `日時: ${m.date}`,
    `差出人: ${m.from}`,
    `宛先: ${m.to}`,
    m.cc ? `CC: ${m.cc}` : null,
    `添付ファイル: ${att}`,
    `message_id: ${m.id} / thread_id: ${m.threadId}`,
    "",
    m.body || "（本文なし）",
  ]
    .filter((x) => x !== null)
    .join("\n");
}

async function wrap(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GmailError) return fail(e.message);
    console.error(e);
    return fail(`予期しないエラーが発生しました: ${e.message}`);
  }
}

const accountParam = z
  .string()
  .optional()
  .describe("使うアカウントの名前（list_accountsで確認できる名前）またはメールアドレス");

export function buildMcpServer() {
  const server = new McpServer({ name: "multi-gmail", version: "1.0.0" });

  server.registerTool(
    "list_accounts",
    {
      title: "アカウント一覧",
      description:
        "このコネクタで使えるGmailアカウントの一覧（名前とメールアドレス）を返す。どのアカウントを使うか分からないときは最初にこれを呼ぶ。",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      wrap(async () => {
        if (!accounts.length) return text("アカウントがまだ設定されていません。");
        const lines = await Promise.all(
          accounts.map(async (a) => {
            try {
              return `・${a.name}: ${await getEmailAddress(a)}`;
            } catch (e) {
              return `・${a.name}: 接続エラー（${e.message}）`;
            }
          })
        );
        return text(`使えるアカウント（${accounts.length}件）\n${lines.join("\n")}`);
      })
  );

  server.registerTool(
    "search_emails",
    {
      title: "メール検索",
      description:
        "Gmailの検索式（例: from:taro@example.com, subject:請求書, is:unread, newer_than:7d, has:attachment）でメールを探す。accountを省略すると全アカウントをまとめて検索する。結果のmessage_idはread_emailやcreate_draftで使う。",
      inputSchema: {
        query: z.string().optional().describe("Gmailの検索式。空なら新しい順"),
        account: z
          .string()
          .optional()
          .describe("アカウント名またはメールアドレス。省略または 'all' で全アカウント"),
        max_results: z.number().int().min(1).max(25).optional().describe("アカウントごとの最大件数（初期値10）"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, account, max_results }) =>
      wrap(async () => {
        const max = max_results || 10;
        const targets =
          !account || account.toLowerCase() === "all" ? accounts : [await resolveAccount(account)];
        if (!targets.length) return fail("アカウントがまだ設定されていません。");
        const parts = await Promise.all(
          targets.map(async (a) => {
            try {
              const msgs = await searchMessages(a, query || "", max);
              if (!msgs.length) return `【${a.name}】該当するメールはありません。`;
              return `【${a.name}】${msgs.length}件\n` + msgs.map((m) => formatSummary(m, a.name)).join("\n\n");
            } catch (e) {
              return `【${a.name}】検索できませんでした: ${e.message}`;
            }
          })
        );
        return text(parts.join("\n\n"));
      })
  );

  server.registerTool(
    "read_email",
    {
      title: "メールを読む",
      description: "message_idを指定して、メール1通の本文・差出人・添付ファイル名などを読む。",
      inputSchema: {
        account: accountParam,
        message_id: z.string().describe("search_emailsで得たmessage_id"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ account, message_id }) =>
      wrap(async () => {
        const a = await resolveAccount(account);
        return text(`アカウント: ${a.name}\n` + formatFull(await getMessage(a, message_id)));
      })
  );

  server.registerTool(
    "read_thread",
    {
      title: "スレッドを読む",
      description: "thread_idを指定して、やり取り全体（返信を含む複数のメール）を古い順に読む。",
      inputSchema: {
        account: accountParam,
        thread_id: z.string().describe("search_emailsで得たthread_id"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ account, thread_id }) =>
      wrap(async () => {
        const a = await resolveAccount(account);
        const msgs = await getThread(a, thread_id);
        return text(
          `アカウント: ${a.name} / ${msgs.length}通のやり取り\n\n` +
            msgs.map((m, i) => `---- ${i + 1}通目 ----\n${formatFull(m)}`).join("\n\n")
        );
      })
  );

  server.registerTool(
    "create_draft",
    {
      title: "下書きを作成",
      description:
        "指定したアカウントのGmailに下書きを保存する（送信はしない。送信は本人がGmailで行う）。返信の下書きにするときはreply_to_message_idを指定すると、同じスレッドに入り、宛先と件名（Re:）も自動で入る。",
      inputSchema: {
        account: accountParam,
        to: z.string().optional().describe("宛先メールアドレス。複数はカンマ区切り。返信時は省略可"),
        cc: z.string().optional(),
        bcc: z.string().optional(),
        subject: z.string().optional().describe("件名。返信時は省略可"),
        body: z.string().describe("本文（プレーンテキスト）"),
        reply_to_message_id: z.string().optional().describe("返信の下書きにする場合、元メールのmessage_id"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) =>
      wrap(async () => {
        const a = await resolveAccount(args.account);
        const d = await createDraft(a, {
          to: args.to,
          cc: args.cc,
          bcc: args.bcc,
          subject: args.subject,
          body: args.body,
          replyToMessageId: args.reply_to_message_id,
        });
        return text(
          [
            `「${a.name}」に下書きを保存しました（まだ送信されていません）。`,
            `宛先: ${d.to}`,
            `件名: ${d.subject}`,
            `下書きID: ${d.draftId}`,
            `Gmailの下書きフォルダ: ${d.link}`,
          ].join("\n")
        );
      })
  );

  return server;
}

export { accounts };
