/* eslint-disable @typescript-eslint/no-require-imports -- Isolated Node test loads TypeScript without a build. */
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const { join } = require("node:path");
const ts = require("typescript");

// The render-data builders import "./document-labels"; tests that compile them by hand reuse this copy.
const filename = join(__dirname, "../../src/features/operations/document-labels.ts");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = module.paths;
loaded._compile(
  ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  filename,
);
module.exports = loaded.exports;
