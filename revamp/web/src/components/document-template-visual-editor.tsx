"use client";

import "grapesjs/dist/css/grapes.min.css";
import { useEffect, useRef, useState } from "react";
import type { Editor } from "grapesjs";
import {
  buildTemplateDocument,
  encodeTableTokens,
  splitTemplate,
  type TemplateParts,
} from "@/features/operations/document-template-visual";

type Variable = { name: string; raw: boolean };

// Only the editing canvas looks like a sheet of A4 paper; none of this is saved into the template.
const canvasCss = `
  html { background: #e8e8ef; }
  body { box-sizing: border-box; max-width: 794px; min-height: 900px; margin: 12px auto; padding: 16px 20px;
    background: #fff; box-shadow: 0 2px 16px rgba(0,0,0,.18); }
`;

const layoutBlocks = [
  { id: "heading", label: "Judul", content: "<h2>Judul baru</h2>" },
  { id: "paragraph", label: "Paragraf", content: "<p>Tulis teks di sini.</p>" },
  {
    id: "columns",
    label: "Dua kolom",
    content:
      '<div style="display:flex;gap:16px"><div style="flex:1"><p>Kolom kiri</p></div><div style="flex:1"><p>Kolom kanan</p></div></div>',
  },
  { id: "divider", label: "Garis", content: '<hr style="border:0;border-top:1px solid #999" />' },
  {
    id: "logo",
    label: "Logo",
    content: '<img src="{{logo}}" alt="" style="width:52px;height:52px;object-fit:contain" />',
  },
  {
    id: "table",
    label: "Tabel",
    content:
      '<table style="width:100%;border-collapse:collapse"><tr><td style="border:1px solid #999;padding:6px">Isi</td><td style="border:1px solid #999;padding:6px">Isi</td></tr></table>',
  },
];

/**
 * Drag and drop editor for a PDF template, built on GrapesJS. It edits the page the way it will look on paper;
 * `onChange` receives the complete HTML document every time something changes.
 */
export function DocumentTemplateVisualEditor({
  html,
  variables,
  onChange,
}: {
  /** Starting HTML. Later changes to this prop are ignored; remount the editor to load other HTML. */
  html: string;
  variables: Variable[];
  onChange: (html: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    onChangeRef.current = onChange;
  });

  useEffect(() => {
    let editor: Editor | null = null;
    let timer: number | undefined;
    let cancelled = false;
    const parts: TemplateParts = splitTemplate(html);

    void import("grapesjs")
      .then(({ default: grapesjs }) => {
        if (cancelled || !container.current) return;
        editor = grapesjs.init({
          container: container.current,
          height: "720px",
          width: "auto",
          fromElement: false,
          storageManager: false,
          components: encodeTableTokens(parts.body),
          style: "",
          deviceManager: { devices: [] },
          parser: { optionsHtml: { allowScripts: false } },
        });
        const current = editor;
        // Pages here are always A4 paper, so the device picker would only add a dead control.
        current.Panels.removePanel("devices-c");
        for (const block of layoutBlocks)
          current.Blocks.add(block.id, { label: block.label, category: "Tata letak", content: block.content });
        for (const item of variables)
          current.Blocks.add(`var-${item.name}`, {
            label: item.name,
            category: "Variabel data",
            content: `<span>${item.raw ? `{{{${item.name}}}}` : `{{${item.name}}}`}</span>`,
          });

        const emit = () => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            let body = current.getHtml();
            body = body.replace(/^\s*<body[^>]*>/i, "").replace(/<\/body>\s*$/i, "");
            onChangeRef.current(buildTemplateDocument(parts, body, current.getCss({ avoidProtected: true }) ?? ""));
          }, 350);
        };
        current.on("update", emit);
        current.on("load", () => {
          // The original print CSS styles the canvas too, so what you edit looks like the real page.
          const doc = current.Canvas.getDocument();
          if (doc) {
            const style = doc.createElement("style");
            style.textContent = `${parts.css}\n${canvasCss}`;
            doc.head.appendChild(style);
          }
          setStatus("ready");
        });
      })
      .catch(() => setStatus("error"));

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      editor?.destroy();
    };
    // The editor is created once per mount on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className="document-template-visual"
      onKeyDown={(event) => {
        // The editor lives inside the save form; Enter in one of its fields must never save a new version.
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
      }}
    >
      {status === "loading" ? <p className="document-template-visual__status">Menyiapkan editor…</p> : null}
      {status === "ready" ? (
        <p className="document-template-visual__hint">
          Klik sekali untuk memilih bagian, klik dua kali pada teks untuk mengetik. Seret blok dari ikon kotak di kanan
          atas untuk menambah bagian.
        </p>
      ) : null}
      {status === "error" ? (
        <p className="integration-error" role="alert">
          Editor visual belum dapat dimuat. Pakai tab Kode HTML.
        </p>
      ) : null}
      <div ref={container} />
    </div>
  );
}
