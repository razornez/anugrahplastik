/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the real editor serializer without a build. */
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { resolve } = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { Schema } = require("@tiptap/pm/model");

const filename = resolve(__dirname, "../src/components/email-editor-document.ts");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = module.paths;
loaded._compile(
  ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  filename,
);
const { serializableEmailDocument } = loaded.exports;

function linkedDocument() {
  const schema = new Schema({
    nodes: { doc: { content: "text*" }, text: {} },
    marks: { link: { attrs: { href: {} }, toDOM: (mark) => ["a", { href: mark.attrs.href }, 0] } },
  });
  return schema.nodes.doc
    .create(null, [schema.text("Lihat spesifikasi", [schema.marks.link.create({ href: "https://example.com/spec" })])])
    .toJSON();
}

test("editor document replaces ProseMirror null-prototype link attributes with plain JSON", () => {
  const raw = linkedDocument();
  assert.equal(Object.getPrototypeOf(raw.content[0].marks[0].attrs), null);
  const safe = serializableEmailDocument(raw);
  assert.equal(Object.getPrototypeOf(safe.content[0].marks[0].attrs), Object.prototype);
  assert.equal(safe.content[0].marks[0].attrs.href, "https://example.com/spec");
  assert.match(
    readFileSync(resolve(__dirname, "../src/components/rich-email-editor.tsx"), "utf8"),
    /serializableEmailDocument\(instance\.getJSON\(\) as EmailNode\)/,
  );
});

test("normalized editor document survives the React Server Action transport that rejected links", () => {
  const script = `
    const assert = require('node:assert/strict');
    const { readFileSync } = require('node:fs');
    const Module = require('node:module');
    const ts = require('typescript');
    const { Schema } = require('@tiptap/pm/model');
    const client = require('next/dist/compiled/react-server-dom-webpack/client.node');
    const server = require('next/dist/compiled/react-server-dom-webpack/server.node');
    const filename = ${JSON.stringify(filename)};
    const loaded = new Module(filename, module);
    loaded.filename = filename;
    loaded.paths = module.paths;
    loaded._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText, filename);
    const { serializableEmailDocument } = loaded.exports;
    const schema = new Schema({
      nodes: { doc: { content: 'text*' }, text: {} },
      marks: { link: { attrs: { href: {} }, toDOM: mark => ['a', { href: mark.attrs.href }, 0] } },
    });
    const raw = schema.nodes.doc.create(null, [schema.text('Lihat spesifikasi', [
      schema.marks.link.create({ href: 'https://example.com/spec' }),
    ])]).toJSON();
    async function transport(value) {
      const encoded = await client.encodeReply(value, { temporaryReferences: client.createTemporaryReferenceSet() });
      return server.decodeReply(encoded, {}, { temporaryReferences: server.createTemporaryReferenceSet() });
    }
    (async () => {
      const broken = await transport(raw);
      assert.throws(() => broken.content[0].marks[0].attrs.href, /Cannot access href on the server/);
      const repaired = await transport(serializableEmailDocument(raw));
      assert.equal(repaired.content[0].marks[0].attrs.href, 'https://example.com/spec');
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  execFileSync(process.execPath, ["--conditions=react-server", "-e", script], {
    cwd: resolve(__dirname, ".."),
    stdio: "pipe",
  });
});
