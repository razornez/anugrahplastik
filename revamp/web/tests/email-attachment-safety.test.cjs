/* eslint-disable @typescript-eslint/no-require-imports -- Compile pure TypeScript fixtures without a build. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { resolve } = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { PDFDocument } = require("pdf-lib");
const sharp = require("sharp");

function load(relativePath) {
  const filename = resolve(__dirname, "..", relativePath);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  loaded._compile(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText,
    filename,
  );
  return loaded.exports;
}

const source = (relativePath) => readFileSync(resolve(__dirname, "..", relativePath), "utf8");
const { verifiedAttachmentType, unscannedAttachmentRefusal } = load("src/features/security/attachment-type.ts");

test("Only structurally valid PDFs and raster images are verified attachment types", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  assert.equal(await verifiedAttachmentType(Buffer.from(await pdf.save())), "application/pdf");
  for (const format of ["jpeg", "png", "webp"]) {
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#7744aa" } })
      .toFormat(format)
      .toBuffer();
    assert.equal(await verifiedAttachmentType(image), `image/${format}`);
  }
});

test("Files that merely claim a safe type are not verified", async () => {
  assert.equal(await verifiedAttachmentType(Buffer.from("%PDF-broken")), null, "a PDF header alone is not a PDF");
  assert.equal(
    await verifiedAttachmentType(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><script>alert(1)</script></svg>'),
    ),
    null,
    "SVG can carry script and must not count as an image",
  );
  assert.equal(await verifiedAttachmentType(Buffer.from("PK\u0003\u0004 not really an office file")), null);
  assert.equal(await verifiedAttachmentType(Buffer.from("MZ\u0090\u0000 executable header")), null);
  assert.equal(await verifiedAttachmentType(Buffer.alloc(0)), null);
});

test("The refusal message tells staff what is still allowed", () => {
  assert.match(unscannedAttachmentRefusal, /Pemindai malware sedang tidak aktif/);
  assert.match(unscannedAttachmentRefusal, /PDF dan gambar/);
});

test("Draft uploads refuse unverified types unless the scan is clean, and always refuse a broken PDF", () => {
  const drafts = source("src/features/integrations/email-drafts.ts");
  const upload = drafts.slice(drafts.indexOf("export async function uploadDraftFile"));
  assert.match(upload, /verifiedAttachmentType\(bytes\)/);
  assert.match(upload, /bytes\.subarray\(0, 5\)\.toString\(\) === "%PDF-"\) throw new Error\("PDF tidak valid\."\)/);
  assert.match(upload, /scan\.status !== "clean" && !verifiedType\) throw new Error\(unscannedAttachmentRefusal\)/);
  assert.ok(
    upload.indexOf('scan.status === "malware"') < upload.indexOf('scan.status !== "clean" && !verifiedType'),
    "malware must be reported before the unscanned-type refusal",
  );
});

test("Template attachments apply the same rule before anything is written to private storage", () => {
  const actions = source("src/features/integrations/email-template-actions.ts");
  const guard = actions.indexOf('scan.status !== "clean" && !verifiedType');
  assert.ok(guard > 0, "template upload must refuse unverified types without a clean scan");
  assert.ok(guard < actions.indexOf("writeFile("), "the refusal must happen before the file is stored");
  assert.match(actions, /mimeType: verifiedType \?\? /);
});

test("Sending without a clean scan is recorded in the same transaction that claims the send", () => {
  const drafts = source("src/features/integrations/email-drafts.ts");
  assert.match(drafts, /unscanned\?: \{ filename: string; sha256: string; scanStatus: string \}\[\]/);
  assert.match(drafts, /\.\.\.\(unscanned\.length \? \{ unscanned \} : \{\}\)/);
  const claim = drafts.indexOf('.where(and(eq(csEmailOutbox.id, attemptId), eq(csEmailOutbox.status, "prepared")))');
  const audit = drafts.indexOf("email_workspace.unscanned_send_authorized");
  const processing = drafts.indexOf('set({ status: "processing" })');
  assert.ok(claim > 0 && audit > claim && audit < processing, "audit row sits between the claim and the state change");
  assert.doesNotMatch(
    drafts.slice(audit, audit + 400),
    /content|base64|body/i,
    "the audit row records names and checksums, never attachment content",
  );
});

test("The composers tell staff the attachment is unscanned and that the choice is audited", () => {
  const draft = source("src/components/email-draft-composer.tsx");
  assert.match(draft, /Belum dipindai · perlu konfirmasi saat kirim/);
  assert.match(draft, /Keputusan ini dicatat di audit log/);
  assert.match(draft, /hanya\s+PDF\s+dan\s+gambar\s+yang\s+dapat\s+dilampirkan/);
  assert.match(source("src/components/transaction-email-composer.tsx"), /\(dicatat di audit log\)/);
});
