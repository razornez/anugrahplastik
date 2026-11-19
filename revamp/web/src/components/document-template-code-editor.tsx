"use client";

import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { html, htmlLanguage } from "@codemirror/lang-html";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useEffect, useRef, type MutableRefObject } from "react";

type Variable = { name: string; raw: boolean };

// {{name}}, {{{name}}} and the protected {{#if ...}} / {{/if}} blocks get their own color inside the HTML.
const variableMatcher = new MatchDecorator({
  regexp: /{{{?\s*[\w.]+\s*}?}}|{{[#/]\w+[^}]*}}/g,
  decoration: Decoration.mark({ class: "cm-template-variable" }),
});
const variableHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = variableMatcher.createDeco(view);
    }
    update(update: ViewUpdate) {
      this.decorations = variableMatcher.updateDeco(update, this.decorations);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const theme = EditorView.theme({
  "&": { height: "640px", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", lineHeight: "1.6" },
  ".cm-template-variable": {
    color: "#e5c07b",
    backgroundColor: "rgba(229, 192, 123, 0.16)",
    borderRadius: "3px",
    fontWeight: "600",
  },
});

/**
 * Code editor for the template HTML: colors for tags, attributes, CSS and {{variables}}, line numbers,
 * folding, search, and suggestions that appear after typing {{.
 */
export function DocumentTemplateCodeEditor({
  value,
  onChange,
  variables,
  insertRef,
}: {
  value: string;
  onChange: (value: string) => void;
  variables: Variable[];
  /** Filled with a function that types text at the cursor, for the "Sisipkan variabel" menu. */
  insertRef?: MutableRefObject<((text: string) => void) | null>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  });

  useEffect(() => {
    if (!host.current) return;
    const suggest = (context: CompletionContext) => {
      const typed = context.matchBefore(/{{{?[\w.]*/);
      if (!typed || (typed.from === typed.to && !context.explicit)) return null;
      const prefix = typed.text.startsWith("{{{") ? 3 : 2;
      return {
        from: typed.from + prefix,
        options: variables.map((item) => ({
          label: item.name,
          type: "variable",
          detail: item.raw ? "HTML siap pakai" : "teks",
          // Replace everything typed so far, so {{ becomes {{{ for the variables that carry HTML.
          apply: (editor: EditorView, _completion: unknown, _from: number, to: number) => {
            const token = item.raw ? `{{{${item.name}}}}` : `{{${item.name}}}`;
            editor.dispatch({
              changes: { from: typed.from, to, insert: token },
              selection: { anchor: typed.from + token.length },
            });
          },
        })),
      };
    };
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          html(),
          htmlLanguage.data.of({ autocomplete: suggest }),
          autocompletion(),
          oneDark,
          theme,
          variableHighlight,
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    if (insertRef)
      insertRef.current = (text) => {
        editor.dispatch(editor.state.replaceSelection(text));
        editor.focus();
      };
    return () => {
      if (insertRef) insertRef.current = null;
      editor.destroy();
      view.current = null;
    };
    // The editor is created once; later value changes are copied in by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === value) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
  }, [value]);

  return <div className="document-template-code" ref={host} />;
}
