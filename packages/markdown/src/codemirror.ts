import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import {
  bracketMatching,
  defaultHighlightStyle,
  HighlightStyle,
  LanguageDescription,
  syntaxHighlighting,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder as placeholderExt,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";

// CodeMirror 6 설정 (T2.25 notes 에디터, T2.20 퀵룩 코드 보기). 색은 셸 테마 토큰(CSS 변수)을 따른다.

const theme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "14px",
    backgroundColor: "transparent",
    color: "var(--foreground)",
  },
  ".cm-scroller": {
    fontFamily: "inherit",
    lineHeight: "1.7",
  },
  ".cm-content": { padding: "16px 0", caretColor: "var(--primary)" },
  ".cm-line": { padding: "0 20px" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor": { borderLeftColor: "var(--primary)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in oklab, var(--primary) 22%, transparent) !important",
  },
  ".cm-activeLine": { backgroundColor: "color-mix(in oklab, var(--primary) 5%, transparent)" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--muted-foreground)",
    border: "none",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    border: "1px solid var(--border)",
    borderRadius: "8px",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-foreground)",
  },
  ".cm-panels": { backgroundColor: "var(--muted)", color: "var(--foreground)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in oklab, var(--primary) 30%, transparent)" },
});

const codeTheme = EditorView.theme({
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
  ".cm-line": { padding: "0 12px" },
  ".cm-content": { padding: "8px 0" },
});

const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.6em", fontWeight: "700" },
  { tag: tags.heading2, fontSize: "1.35em", fontWeight: "700" },
  { tag: tags.heading3, fontSize: "1.15em", fontWeight: "600" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: "600" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, color: "var(--primary)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--muted-foreground)" },
  { tag: tags.monospace, fontFamily: "ui-monospace, monospace", color: "var(--primary)" },
  { tag: tags.quote, color: "var(--muted-foreground)", fontStyle: "italic" },
  { tag: [tags.processingInstruction, tags.meta], color: "var(--muted-foreground)" },
]);

/** `[[` 입력 시 노트 이름 자동 완성 */
function wikilinkCompletion(getNames: () => string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const m = context.matchBefore(/\[\[[^[\]\n|#]*$/);
    if (m === null) return null;
    return {
      from: m.from + 2,
      options: getNames().map((label) => ({ label, apply: `${label}]]`, type: "text" })),
      validFor: /^[^[\]\n|#]*$/,
    };
  };
}

export interface MarkdownEditorOptions {
  parent: HTMLElement;
  doc: string;
  onChange: (doc: string) => void;
  onSave?: () => void;
  /** 클립보드 이미지 붙여넣기. 삽입할 마크다운을 돌려준다 */
  onPasteFile?: (file: File) => Promise<string | null>;
  noteNames?: () => string[];
  placeholder?: string;
}

export interface MarkdownEditorHandle {
  view: EditorView;
  setDoc: (doc: string) => void;
  insert: (text: string) => void;
  destroy: () => void;
}

export function createMarkdownEditor(opts: MarkdownEditorOptions): MarkdownEditorHandle {
  let suppress = false;
  const extensions: Extension[] = [
    history(),
    drawSelection(),
    highlightActiveLine(),
    bracketMatching(),
    closeBrackets(),
    highlightSelectionMatches(),
    EditorView.lineWrapping,
    // 맨 앞의 --- YAML 블록(프론트매터)을 마크다운 제목으로 오인하지 않게 한다
    yamlFrontmatter({ content: markdown({ base: markdownLanguage, codeLanguages: languages }) }),
    syntaxHighlighting(markdownHighlight),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    autocompletion({ override: [wikilinkCompletion(opts.noteNames ?? (() => []))] }),
    keymap.of([
      ...(opts.onSave === undefined
        ? []
        : [
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                opts.onSave?.();
                return true;
              },
            },
          ]),
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && !suppress) opts.onChange(u.state.doc.toString());
    }),
    EditorView.domEventHandlers({
      paste: (event, view) => {
        const file = [...(event.clipboardData?.files ?? [])].find((f) =>
          f.type.startsWith("image/"),
        );
        if (file === undefined || opts.onPasteFile === undefined) return false;
        event.preventDefault();
        void opts.onPasteFile(file).then((text) => {
          if (text !== null) view.dispatch(view.state.replaceSelection(text));
        });
        return true;
      },
    }),
    theme,
  ];
  if (opts.placeholder !== undefined) extensions.push(placeholderExt(opts.placeholder));
  const view = new EditorView({
    parent: opts.parent,
    state: EditorState.create({ doc: opts.doc, extensions }),
  });
  return {
    view,
    setDoc: (doc) => {
      if (doc === view.state.doc.toString()) return;
      suppress = true;
      const head = Math.min(view.state.selection.main.head, doc.length);
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: doc },
        selection: { anchor: head },
      });
      suppress = false;
    },
    insert: (text) => {
      view.dispatch(view.state.replaceSelection(text));
      view.focus();
    },
    destroy: () => view.destroy(),
  };
}

/** 읽기 전용 코드 보기. 파일 이름으로 언어를 찾아 필요할 때만 불러온다 */
export function createCodeViewer(parent: HTMLElement, doc: string, filename: string): () => void {
  const lang = new Compartment();
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        lineNumbers(),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        highlightSelectionMatches(),
        keymap.of(searchKeymap),
        lang.of([]),
        // 앞에 둔 확장이 우선한다
        codeTheme,
        theme,
      ],
    }),
  });
  const desc = LanguageDescription.matchFilename(languages, filename);
  let alive = true;
  if (desc !== null) {
    void desc.load().then((support) => {
      if (alive) view.dispatch({ effects: lang.reconfigure(support) });
    });
  }
  return () => {
    alive = false;
    view.destroy();
  };
}
