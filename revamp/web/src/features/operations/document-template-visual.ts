/**
 * Helpers for the visual (drag and drop) template editor. A PDF template is a whole HTML document with its
 * own print CSS, so the visual editor only edits the body; the head and the original CSS are kept verbatim.
 */

export type TemplateParts = {
  /** Everything in <head> except the <style> blocks. */
  head: string;
  /** The original CSS, copied back unchanged (it carries @page and the print rules). */
  css: string;
  /** What sits inside <body>. */
  body: string;
};

const styleBlock = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;

export function splitTemplate(html: string): TemplateParts {
  const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html);
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const headInner = headMatch?.[1] ?? '<meta charset="utf-8" />';
  const css = [...headInner.matchAll(styleBlock)].map((match) => match[1].trim()).join("\n");
  return {
    head: headInner.replace(styleBlock, "").trim(),
    css,
    body: (bodyMatch?.[1] ?? html).trim(),
  };
}

/**
 * Browsers move loose text out of a table while parsing, so the row variables ({{{baris_barang}}} and the like)
 * that sit directly inside a table would end up outside it. They are parked in comments while editing.
 */
const tableToken = /(<\/(?:th|td|tr)>|<(?:tbody|thead|tr|table)\b[^>]*>)(\s*)({{{\s*[\w.]+\s*}}})/g;

export function encodeTableTokens(body: string) {
  return body.replace(
    tableToken,
    (_whole, tag: string, space: string, token: string) => `${tag}${space}<!--tpl:${token}-->`,
  );
}

export function decodeTableTokens(body: string) {
  return body.replace(/<!--tpl:({{{\s*[\w.]+\s*}}})-->/g, "$1");
}

/** Puts the edited body back into a complete document. */
export function buildTemplateDocument(parts: TemplateParts, body: string, editorCss = "") {
  const styles = [parts.css, editorCss.trim()].filter(Boolean).join("\n");
  return `<!doctype html>
<html lang="id">
  <head>
    ${parts.head}
    <style>
${styles}
    </style>
  </head>
  <body>
${decodeTableTokens(body)}
  </body>
</html>
`;
}
