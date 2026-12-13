import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/** CodeMirror theme matching the design system (12px/20px mono, 44px right-aligned gutter). */
export const editorTheme = EditorView.theme(
  {
    '&': { backgroundColor: 'transparent', color: 'var(--color-fg)', height: '100%', fontSize: '12px' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: "'JetBrains Mono', ui-monospace, monospace",
      lineHeight: '20px',
      fontVariantLigatures: 'none',
      fontVariantNumeric: 'tabular-nums',
    },
    '.cm-content': { padding: '8px 0', caretColor: 'var(--color-fg)' },
    '.cm-line': { padding: '0 16px 0 0' },
    '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--color-muted)' },
    '.cm-lineNumbers .cm-gutterElement': {
      minWidth: '44px',
      boxSizing: 'border-box',
      padding: '0 12px 0 0',
      textAlign: 'right',
    },
    '.cm-foldGutter .cm-gutterElement': { width: '0', padding: '0' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-fg)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--color-selection) !important',
    },
    '.cm-matchingBracket': { backgroundColor: 'rgba(59,130,246,.2)', outline: 'none' },
    '.cm-placeholder': { color: 'var(--color-muted)' },
    // Search panel (⌘F)
    '.cm-panels': { backgroundColor: 'var(--color-surface)', color: 'var(--color-fg)' },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--color-border)' },
    '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--color-border)' },
    '.cm-search': { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', padding: '6px 10px', fontSize: '12px' },
    '.cm-search br': { display: 'none' },
    '.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--color-secondary)', fontSize: '11px' },
    '.cm-search input[type=checkbox]': { accentColor: 'var(--color-accent)' },
    '.cm-textfield': {
      height: '24px',
      padding: '0 6px',
      background: 'var(--color-elevated)',
      border: '1px solid var(--color-border)',
      borderRadius: '4px',
      color: 'var(--color-fg)',
      font: "12px 'JetBrains Mono', monospace",
      outline: 'none',
    },
    '.cm-textfield:focus': { borderColor: 'var(--color-accent)' },
    '.cm-button': {
      height: '24px',
      padding: '0 8px',
      backgroundImage: 'none',
      background: 'transparent',
      border: '1px solid var(--color-border)',
      borderRadius: '4px',
      color: 'var(--color-secondary)',
      fontSize: '11px',
      textTransform: 'none',
    },
    '.cm-button:hover': { background: 'var(--color-elevated)', color: 'var(--color-fg)' },
    '.cm-panel.cm-search [name=close]': { color: 'var(--color-muted)', fontSize: '14px', right: '8px', top: '6px' },
    '.cm-searchMatch': { backgroundColor: 'rgba(245,158,11,.22)', outline: '1px solid rgba(245,158,11,.45)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgba(59,130,246,.45)' },
    // Completion / lint tooltips (GraphQL)
    '.cm-tooltip': { backgroundColor: 'var(--color-elevated)', border: '1px solid var(--color-border)', borderRadius: '6px', color: 'var(--color-fg)' },
    '.cm-tooltip-autocomplete > ul': { fontFamily: "'JetBrains Mono', monospace", fontSize: '12px' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--color-accent)', color: '#fff' },
    '.cm-completionDetail': { color: 'var(--color-muted)', fontStyle: 'normal' },
    '.cm-diagnostic': { padding: '4px 8px' },
  },
);

export const editorHighlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.propertyName, color: 'var(--color-syn-key)' },
    { tag: t.string, color: 'var(--color-syn-string)' },
    { tag: t.number, color: 'var(--color-syn-number)' },
    { tag: [t.bool, t.null, t.keyword, t.atom], color: 'var(--color-syn-keyword)' },
    { tag: [t.punctuation, t.separator, t.brace, t.squareBracket], color: 'var(--color-secondary)' },
    { tag: t.invalid, color: 'var(--color-danger)' },
    { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--color-muted)', fontStyle: 'italic' },
    { tag: [t.variableName, t.definition(t.variableName)], color: 'var(--color-fg)' },
    { tag: [t.typeName, t.className, t.namespace], color: 'var(--color-syn-key)' },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--color-syn-key)' },
    { tag: [t.operator, t.meta], color: 'var(--color-secondary)' },
  ]),
);
