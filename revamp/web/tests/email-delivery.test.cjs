/* eslint-disable @typescript-eslint/no-require-imports -- Compile pure TypeScript modules without a build. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const net = require("node:net");
const { join } = require("node:path");
const test = require("node:test");
const nodemailer = require("nodemailer");
const ts = require("typescript");

function load(path) {
  const filename = join(__dirname, "..", path);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  const nativeRequire = loaded.require.bind(loaded);
  loaded.require = (name) => (name === "server-only" ? {} : nativeRequire(name));
  loaded._compile(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText,
    filename,
  );
  return loaded.exports;
}

const model = load("src/features/integrations/email-workspace-model.ts");
const source = (path) => readFileSync(join(__dirname, "..", path), "utf8");

/** Minimal SMTP peer that misbehaves at one precise point of the conversation. */
function fakeSmtp(mode) {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      socket.on("error", () => {});
      if (mode === "silent") return;
      socket.write("220 fixture\r\n");
      let receiving = false;
      socket.on("data", (chunk) => {
        const text = chunk.toString();
        if (receiving) {
          if (!text.includes("\r\n.\r\n")) return;
          receiving = false;
          if (mode === "drop-after-data") return socket.destroy();
          if (mode === "hang-after-data") return;
          return socket.write(mode === "reject" ? "550 5.7.1 rejected\r\n" : "250 OK id=queue-1\r\n");
        }
        for (const line of text.split("\r\n").filter(Boolean)) {
          if (/^DATA/i.test(line)) {
            receiving = true;
            socket.write("354 go\r\n");
          } else socket.write("250 ok\r\n");
        }
      });
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function attempt(mode) {
  const { trackHandover } = load("src/features/integrations/smtp-handover.ts");
  const server = await fakeSmtp(mode);
  const { port } = server.address();
  if (mode === "refused") await new Promise((resolve) => server.close(resolve));
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port,
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 500,
    greetingTimeout: 500,
    socketTimeout: 700,
  });
  const handover = trackHandover(transport);
  try {
    const info = await transport.sendMail({
      from: "a@example.invalid",
      to: "b@example.invalid",
      subject: "fixture",
      text: "fixture",
    });
    return { info, handedOver: handover.handedOver };
  } catch (error) {
    return { error, retryable: model.safelyFailedBeforeAcceptance(error, handover.handedOver) };
  } finally {
    transport.close();
    if (server.listening) server.close();
  }
}

test("SMTP outcome is retryable only when the message provably was not accepted", async () => {
  const [refused, silent, rejected, dropped, hung, accepted] = await Promise.all(
    ["refused", "silent", "reject", "drop-after-data", "hang-after-data", "accept"].map(attempt),
  );
  assert.equal(refused.retryable, true, "refused connection never carried the message");
  assert.equal(silent.retryable, true, "a server without greeting never received the message");
  assert.equal(rejected.retryable, true, "a 5xx answer to DATA is a definite refusal");
  assert.equal(dropped.retryable, false, "a drop after DATA may still have been accepted");
  assert.equal(hung.retryable, false, "a timeout after DATA may still have been accepted");
  assert.equal(accepted.handedOver, true);
  assert.deepEqual(model.smtpFailure(rejected.error), {
    code: "EMESSAGE",
    command: "DATA",
    responseCode: 550,
    response: "550 5.7.1 rejected",
  });
});

test("A transport without plugin support keeps the conservative classification", () => {
  const { trackHandover } = load("src/features/integrations/smtp-handover.ts");
  assert.equal(trackHandover({}).handedOver, undefined);
  assert.equal(model.safelyFailedBeforeAcceptance({ code: "ETIMEDOUT" }), false);
});

const sentId = "<11111111-2222-4333-8444-555555555555@anugrahplastik.com>";
const report = (action, { diagnostic = "smtp; 550 5.7.1 [SDC] blocked", original = sentId, headers = "" } = {}) =>
  [
    "From: MAILER-DAEMON@relay.example.invalid",
    "Message-ID: <bounce-own-id@relay.example.invalid>",
    headers,
    'Content-Type: multipart/report; report-type=delivery-status; boundary="b"',
    "",
    "--b",
    "Content-Type: message/delivery-status",
    "",
    "Final-Recipient: rfc822; customer@example.invalid",
    `Action: ${action}`,
    `Diagnostic-Code: ${diagnostic}`,
    "",
    "--b",
    "Content-Type: message/rfc822",
    "",
    original ? `Message-ID: ${original}` : "Subject: no id",
    "",
    "body",
    "--b--",
  ]
    .filter((line, index) => line || index !== 2)
    .join("\r\n");

test("Delivery reports identify the original message without References headers", () => {
  const parsed = model.parseDeliveryReport(report("failed"));
  assert.equal(parsed.action, "failed");
  assert.deepEqual(parsed.messageIds, [sentId], "the bounce's own Message-ID is not the original");
  assert.equal(parsed.diagnostic, "smtp; 550 5.7.1 [SDC] blocked");
  const folded = model.parseDeliveryReport(report("failed", { diagnostic: "smtp; 550-5.7.1 first\r\n 550 second" }));
  assert.equal(folded.diagnostic, "smtp; 550-5.7.1 first 550 second");
  assert.deepEqual(model.parseDeliveryReport(report("failed", { original: `\r\n ${sentId}` })).messageIds, [sentId]);
});

test("Delivery reports fall back to the latest referenced message", () => {
  const parsed = model.parseDeliveryReport(
    report("failed", { original: "", headers: `References: <root@example.invalid> ${sentId}` }),
  );
  assert.deepEqual(parsed.messageIds, [sentId]);
  assert.deepEqual(model.parseDeliveryReport("Subject: hi\r\n\r\nplain").messageIds, []);
});

test("A delay notice is never a failed delivery", () => {
  assert.equal(model.bounceOutcome(model.parseDeliveryReport(report("delayed")), "Delayed Mail"), "delayed");
  assert.equal(model.bounceOutcome(model.parseDeliveryReport(report("failed")), "Undelivered Mail"), "failed");
  assert.equal(model.bounceOutcome(null, "Undelivered Mail Returned to Sender"), "failed");
  assert.equal(model.bounceOutcome(null, "Warning: message 1xGa5q delayed 24 hours"), "delayed");
  assert.equal(model.bounceOutcome(null, "Delivery Status Notification (Delay)"), "delayed");
});

test("Header values are bounded to their database columns", () => {
  assert.equal(model.mailColumn("a\0b", 10), "ab");
  assert.equal(model.mailColumn("x".repeat(2000), 1000).length, 1000);
  assert.equal(model.mailColumn("", 10), null);
  assert.equal(model.mailColumn(undefined, 10), null);
  assert.equal(model.mailDate("not a date"), null);
  assert.equal(model.mailDate(undefined), null);
  assert.equal(model.mailDate("2026-12-24T04:11:05Z").toISOString(), "2026-12-24T04:11:05.000Z");
});

test("Inline template images keep their real MIME type and links stay inside the document", () => {
  assert.doesNotMatch(source("src/features/integrations/email-drafts.ts"), /contentType: "image\/jpeg"/);
  assert.equal(
    model.appendToEmailBody("<html><body><p>a</p></body></html>", "<p>b</p>"),
    "<html><body><p>a</p><p>b</p></body></html>",
  );
  assert.equal(model.appendToEmailBody("<p>a</p>", "<p>b</p>"), "<p>a</p><p>b</p>");
});

test("Inbox list refreshes itself without disturbing reading or writing", () => {
  const component = source("src/components/inbox-auto-refresh.tsx");
  assert.match(component, /router\.refresh\(\)/);
  assert.match(component, /visibilityState/);
  assert.match(component, /clearInterval/);
  assert.match(source("src/app/admin/email/page.tsx"), /folder === "inbox" && !picked && !params\.compose/);
});

test("Every mailbox connection is bounded so a stalled server cannot hold the sync lock", () => {
  const service = source("src/features/integrations/mail-service.ts");
  assert.equal((service.match(/new ImapFlow\(/g) ?? []).length, 1);
  assert.match(service, /socketTimeout: 30_000/);
  assert.match(service, /greetingTimeout: 10_000/);
  assert.match(service, /client\.on\("error"/, "an unhandled ImapFlow error event terminates the server process");
});
