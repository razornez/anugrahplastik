import { z } from "zod";

export type EmailRecipients = { to: string[]; cc: string[]; bcc: string[] };
export const maxUploadBytes = 15 * 1024 * 1024;

export function parseRecipients(input: { to: string; cc?: string; bcc?: string }, complete = true): EmailRecipients {
  const seen = new Set<string>();
  const parse = (raw = "") =>
    raw
      .split(/[,;]/)
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        if (/[\r\n]/.test(value) || !z.email().safeParse(value).success || value.length > 255)
          throw new Error(`Alamat email tidak valid: ${value.slice(0, 80)}`);
        const key = value.toLowerCase();
        if (seen.has(key)) throw new Error("Alamat penerima berulang pada To, CC, atau BCC.");
        seen.add(key);
        return value;
      });
  const result = { to: parse(input.to), cc: parse(input.cc), bcc: parse(input.bcc) };
  if (complete && !result.to.length) throw new Error("Isi minimal satu penerima To.");
  if (seen.size > 10) throw new Error("Maksimal 10 penerima To dan CC.");
  return result;
}

export type RecipientTypo = { field: keyof EmailRecipients; address: string; suggestion: string };

/** Edit distance where swapping two neighbouring letters counts as one mistake. */
function editDistance(a: string, b: string) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  return rows[a.length][b.length];
}

/**
 * Compares usage instead of asking "was this used before": the relay accepts a
 * mistyped address, so an earlier typo is also in the history.
 */
export function recipientTypos(recipients: EmailRecipients, known: ReadonlyMap<string, number>): RecipientTypo[] {
  const chosen = new Set(Object.values(recipients).flatMap((list) => list.map((item) => item.toLowerCase())));
  return (["to", "cc", "bcc"] as const).flatMap((field) =>
    recipients[field].flatMap((address) => {
      const key = address.toLowerCase();
      const allowed = key.indexOf("@") >= 10 ? 2 : 1;
      const [match] = [...known]
        .filter(
          ([other, uses]) =>
            !chosen.has(other) &&
            uses >= Math.max(1, 3 * (known.get(key) ?? 0)) &&
            Math.abs(other.length - key.length) <= allowed &&
            editDistance(key, other) <= allowed,
        )
        .sort((a, b) => b[1] - a[1]);
      return match ? [{ field, address, suggestion: match[0] }] : [];
    }),
  );
}

export function mailThreadKey(messageId: string | null, inReplyTo: string | null, references?: string | null) {
  const ids = (references ?? "").match(/<[^<>\s]{1,498}>/g) ?? [];
  const valid = (value: string | null) => (value && /^<[^<>\s]{1,498}>$/.test(value) ? value : null);
  return ids[0] ?? valid(inReplyTo) ?? valid(messageId);
}

export function outgoingStatusLabel(status: string) {
  const labels: Record<string, string> = {
    prepared: "Siap diperiksa",
    pending: "Sedang diproses",
    sent: "Diterima server email",
    partial: "Ditolak sebagian",
    failed: "Gagal sebelum diterima",
    bounced: "Gagal diterima",
    attachment_blocked: "Lampiran diblokir",
    uncertain: "Status belum pasti",
    simulated: "Uji lokal, tidak dikirim",
    stale: "Pratinjau perlu diperbarui",
  };
  return labels[status] ?? "Status perlu ditinjau";
}

/**
 * True only when the server provably did not take the message, so sending again
 * cannot create a duplicate. `handedOver` comes from `trackHandover`.
 */
export function safelyFailedBeforeAcceptance(error: unknown, handedOver?: boolean) {
  if (handedOver === false) return true;
  const item = error as { code?: string; command?: string; responseCode?: number };
  if (item?.command === "DATA" && (item.responseCode ?? 0) >= 500) return true;
  // The connection dropped without an answer while the message was in transit.
  if (handedOver && !item?.responseCode) return false;
  return (
    ["EAUTH", "EDNS", "ECONNECTION"].includes(item?.code ?? "") ||
    (["CONN", "AUTH", "EHLO", "HELO", "STARTTLS", "MAIL FROM", "RCPT TO"].includes(item?.command ?? "") &&
      (item?.responseCode ?? 0) >= 400)
  );
}

export type SmtpFailure = { code?: string; command?: string; responseCode?: number; response?: string };
export type DeliveryResult = {
  accepted: string[];
  rejected: string[];
  /** Server answer to an accepted message; carries the queue ID used by the provider's delivery log. */
  response?: string;
  error?: SmtpFailure;
  /** Diagnostic from a later delivery report. */
  bounce?: string;
};

export function smtpFailure(error: unknown): SmtpFailure {
  const item = (error ?? {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" && value ? value.slice(0, 500) : undefined);
  return {
    code: text(item.code),
    command: text(item.command),
    responseCode: typeof item.responseCode === "number" ? item.responseCode : undefined,
    response: text(item.response),
  };
}

export function smtpFailureLabel(failure: SmtpFailure) {
  if (failure.response) return failure.response;
  const labels: Record<string, string> = {
    EAUTH: "Server email menolak kredensial mailbox.",
    EDNS: "Alamat server email tidak ditemukan.",
    ESOCKET: "Server email tidak dapat dihubungi.",
    ECONNECTION: "Koneksi ke server email terputus.",
    ETIMEDOUT: "Server email tidak merespons dalam batas waktu.",
    ETLS: "Koneksi aman ke server email gagal.",
  };
  return labels[failure.code ?? ""] ?? "Server email tidak memberi alasan.";
}

export type DeliveryReport = { action: "failed" | "delayed" | null; diagnostic: string | null; messageIds: string[] };

/** Reads an RFC 3464 report. Many relays omit References, so the enclosed original identifies the message. */
export function parseDeliveryReport(source: string): DeliveryReport {
  const text = source
    .replaceAll("\0", "")
    .replace(/\r\n/g, "\n")
    .replace(/\n[ \t]+/g, " ");
  const boundary = text.indexOf("\n\n");
  const head = boundary < 0 ? text : text.slice(0, boundary);
  const body = boundary < 0 ? "" : text.slice(boundary);
  const ids = (value: string) => value.match(/<[^<>\s]{1,498}>/g) ?? [];
  const originals = [...body.matchAll(/^Message-ID:(.*)$/gim)].flatMap((match) => ids(match[1]));
  const referenced = [...head.matchAll(/^(?:In-Reply-To|References):(.*)$/gim)].flatMap((match) =>
    ids(match[1]).slice(-1),
  );
  const actions = [...body.matchAll(/^Action:\s*([a-z]+)/gim)].map((match) => match[1].toLowerCase());
  const diagnostic = body.match(/^Diagnostic-Code:\s*(.+)$/im)?.[1].trim();
  return {
    action: actions.includes("failed") ? "failed" : actions.includes("delayed") ? "delayed" : null,
    diagnostic: diagnostic ? diagnostic.slice(0, 500) : null,
    messageIds: [...new Set(originals.length ? originals : referenced)].slice(0, 10),
  };
}

export function bounceOutcome(report: DeliveryReport | null, subject: string): "failed" | "delayed" {
  return report?.action ?? (/\bdelay(?:ed)?\b|still being retried/i.test(subject) ? "delayed" : "failed");
}

/** One oversized header must not stop every later message from being synchronized. */
export function mailColumn(value: string | null | undefined, max: number) {
  return value?.replaceAll("\0", "").slice(0, max) || null;
}

export function mailDate(value: unknown) {
  if (!value) return null;
  const date = new Date(value instanceof Date ? value.getTime() : String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function appendToEmailBody(html: string, addition: string) {
  const end = html.toLowerCase().lastIndexOf("</body>");
  return end < 0 ? html + addition : html.slice(0, end) + addition + html.slice(end);
}

export function replyRecipients(
  sender: string,
  replyTo: string | null,
  to: string | null,
  cc: string | null,
  own: string,
  all: boolean,
) {
  const primary = (replyTo || sender)
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter((item) => z.email().safeParse(item).success);
  const others = all ? `${to ?? ""},${cc ?? ""}`.split(/[,;]/) : [];
  const seen = new Set(primary.map((item) => item.toLowerCase()));
  const copies = others
    .map((item) => item.trim())
    .filter((item) => {
      const key = item.toLowerCase();
      if (!z.email().safeParse(item).success || key === own.toLowerCase() || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return {
    to: primary.filter((item) => item.toLowerCase() !== own.toLowerCase()).join(", "),
    cc: copies.join(", "),
    bcc: "",
  };
}
