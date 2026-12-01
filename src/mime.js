// メールの文字コード処理（日本語メールの ISO-2022-JP / Shift_JIS にも対応）

export function decodeBytes(buf, charset) {
  const cs = (charset || "utf-8").toLowerCase().replace(/^"|"$/g, "");
  try {
    return new TextDecoder(cs).decode(buf);
  } catch {
    return new TextDecoder("utf-8").decode(buf);
  }
}

// =?ISO-2022-JP?B?...?= のような件名・差出人名をふつうの文字に戻す
export function decodeMimeWords(str) {
  if (!str || !str.includes("=?")) return str || "";
  const joined = str.replace(/(\?=)\s+(=\?)/g, "$1$2");
  return joined.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (m, charset, enc, text) => {
    try {
      let bytes;
      if (enc.toUpperCase() === "B") {
        bytes = Buffer.from(text, "base64");
      } else {
        const q = text
          .replace(/_/g, " ")
          .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        bytes = Buffer.from(q, "binary");
      }
      return decodeBytes(bytes, charset);
    } catch {
      return m;
    }
  });
}

function charsetOf(part) {
  const ct = headerValue(part.headers, "Content-Type") || part.mimeType || "";
  const m = /charset\s*=\s*"?([^";\s]+)"?/i.exec(ct);
  return m ? m[1] : "utf-8";
}

export function headerValue(headers, name) {
  if (!headers) return "";
  const h = headers.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : "";
}

export function htmlToText(html) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Gmail APIのメッセージから本文と添付ファイル名を取り出す
export function extractBody(payload) {
  const plain = [];
  const html = [];
  const attachments = [];

  function walk(part) {
    if (!part) return;
    if (part.filename) {
      attachments.push({ filename: decodeMimeWords(part.filename), size: part.body?.size || 0 });
      return;
    }
    if (part.parts && part.parts.length) {
      part.parts.forEach(walk);
      return;
    }
    const data = part.body?.data;
    if (!data) return;
    const text = decodeBytes(Buffer.from(data, "base64url"), charsetOf(part));
    if (part.mimeType === "text/plain") plain.push(text);
    else if (part.mimeType === "text/html") html.push(text);
  }
  walk(payload);

  let body = plain.join("\n").trim();
  if (!body && html.length) body = htmlToText(html.join("\n"));
  return { body, attachments };
}

// ---- 下書きを作るときの処理 ----

const isAscii = (s) => /^[\x00-\x7F]*$/.test(s);

// 日本語の件名などを =?UTF-8?B?...?= の形にする（長い場合は分割）
export function encodeWord(text) {
  if (isAscii(text)) return text;
  const chunks = [];
  let cur = "";
  for (const ch of text) {
    if (Buffer.byteLength(cur + ch, "utf8") > 45) {
      chunks.push(cur);
      cur = ch;
    } else {
      cur += ch;
    }
  }
  if (cur) chunks.push(cur);
  return chunks.map((c) => `=?UTF-8?B?${Buffer.from(c, "utf8").toString("base64")}?=`).join("\r\n ");
}

// "山田太郎 <taro@example.com>, b@example.com" の名前部分を変換する
export function encodeAddressList(list) {
  if (!list) return "";
  return list
    .split(/[,、]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((item) => {
      const m = /^(.*)<([^>]+)>$/.exec(item);
      if (!m) return item;
      const name = m[1].trim().replace(/^"|"$/g, "");
      return name ? `${encodeWord(name)} <${m[2].trim()}>` : `<${m[2].trim()}>`;
    })
    .join(", ");
}

export function extractEmailAddress(str) {
  const m = /<([^>]+)>/.exec(str || "");
  return (m ? m[1] : str || "").trim();
}

function stripCrLf(s) {
  return String(s || "").replace(/[\r\n]+/g, " ").trim();
}

export function buildRawMessage({ to, cc, bcc, subject, body, inReplyTo, references }) {
  const lines = [];
  lines.push(`To: ${encodeAddressList(stripCrLf(to))}`);
  if (cc) lines.push(`Cc: ${encodeAddressList(stripCrLf(cc))}`);
  if (bcc) lines.push(`Bcc: ${encodeAddressList(stripCrLf(bcc))}`);
  lines.push(`Subject: ${encodeWord(stripCrLf(subject))}`);
  if (inReplyTo) lines.push(`In-Reply-To: ${stripCrLf(inReplyTo)}`);
  if (references) lines.push(`References: ${stripCrLf(references)}`);
  lines.push("MIME-Version: 1.0");
  lines.push("Content-Type: text/plain; charset=UTF-8");
  lines.push("Content-Transfer-Encoding: base64");
  lines.push("");
  const b64 = Buffer.from(String(body || "").replace(/\r?\n/g, "\r\n"), "utf8").toString("base64");
  lines.push(b64.replace(/.{1,76}/g, "$&\r\n").trimEnd());
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}
