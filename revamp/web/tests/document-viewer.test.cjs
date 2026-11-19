/* eslint-disable @typescript-eslint/no-require-imports -- Node test contract. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");

const read = (file) => readFileSync(join(__dirname, "..", file), "utf8");

test("Transaction documents open in a modal viewer, not a new browser tab", () => {
  const page = read("src/app/admin/transactions/[id]/page.tsx");
  assert.match(page, /<DocumentViewerButton/);
  assert.doesNotMatch(page, /documents\/\$\{[^}]+\}`\}\s*target="_blank"/, "no document link may open a new tab");
  const viewer = read("src/components/document-viewer-button.tsx");
  assert.match(viewer, /<iframe/);
  assert.match(viewer, /Dialog\.Title/, "the modal has an accessible title");
  assert.match(
    viewer,
    /aria-label=\{label \? undefined : name\}/,
    "the icon-only eye button is named for screen readers",
  );
});

test("The email trigger is an icon button that keeps its accessible name", () => {
  const composer = read("src/components/transaction-email-composer.tsx");
  assert.match(composer, /transaction-icon-button--send/);
  assert.match(composer, /"Kirim ulang email"/);
  assert.match(composer, /: "Kirim email"/);
});

test("View, reissue and email buttons each have their own color and a hover and pressed state", () => {
  assert.match(read("src/components/document-viewer-button.tsx"), /transaction-icon-button--view/);
  assert.match(read("src/components/reissue-document-form.tsx"), /transaction-icon-button--reissue/);
  const css = read("src/app/admin/admin-design.css");
  for (const variant of ["view", "reissue", "send"])
    assert.match(css, new RegExp(`transaction-icon-button--${variant}\\s*\\{[^}]*--icon-color`));
  assert.match(css, /transaction-icon-button:hover:not\(:disabled\)/);
  assert.match(css, /transaction-icon-button:active:not\(:disabled\)/);
});

test("The Active/Archive tabs only use colors that exist in the admin theme", () => {
  const css = read("src/app/admin/transactions/transactions.module.css");
  assert.doesNotMatch(css, /--admin-primary\b/, "--admin-primary is not defined, so white text had no background");
  assert.match(css, /\.archiveNav a\[aria-current="page"\]\s*\{[^}]*background: var\(--admin-blue\)/);
});
