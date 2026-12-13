import { Decoration, EditorView, hoverTooltip, MatchDecorator, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { dynamicVariable } from '../../lib/dynamicVariables';
import { isKnownVariable, maskSecret, type VariableScope } from '../../lib/variableResolver';

/** `{{variable}}` highlighting + hover value for CodeMirror editors (request body). */
export function variableExtensions(scope: VariableScope) {
  const known = Decoration.mark({ class: 'cm-var' });
  const unknown = Decoration.mark({ class: 'cm-var cm-var-unresolved' });
  const matcher = new MatchDecorator({
    regexp: /\{\{\s*([^{}]+?)\s*\}\}/g,
    decoration: (m) => (isKnownVariable(m[1].trim(), scope) ? known : unknown),
  });
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = matcher.createDeco(view);
      }
      update(u: ViewUpdate) {
        this.decorations = matcher.updateDeco(u, this.decorations);
      }
    },
    { decorations: (v) => v.decorations },
  );

  const tooltip = hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    for (const m of line.text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
      const from = line.from + (m.index ?? 0);
      const to = from + m[0].length;
      if (pos < from || pos > to) continue;
      const name = m[1].trim();
      const v = scope.get(name);
      const dyn = v ? undefined : dynamicVariable(name);
      return {
        pos: from,
        end: to,
        above: false,
        create() {
          const dom = document.createElement('div');
          dom.className = 'cm-var-tip';
          const value = document.createElement('span');
          value.className = v || dyn ? 'cm-var-tip-value' : 'cm-var-tip-value cm-var-tip-missing';
          value.textContent = v
            ? v.isSecret ? maskSecret(v.value) : v.value || '(empty)'
            : dyn ? `${dyn.description} — e.g. ${dyn.generate()}` : 'Unresolved variable';
          const meta = document.createElement('span');
          meta.className = 'cm-var-tip-meta';
          meta.innerHTML = '';
          const n = document.createElement('span');
          n.className = 'cm-var-tip-name';
          n.textContent = name;
          meta.append(n, ` · ${v ? v.source : dyn ? 'dynamic, new value on every send' : 'not defined'}`);
          dom.append(value, meta);
          return { dom };
        },
      };
    }
    return null;
  });

  const theme = EditorView.theme({
    '.cm-var': {
      color: 'var(--color-variable)',
      backgroundColor: 'var(--color-variable-bg)',
      boxShadow: '0 0 0 2px var(--color-variable-bg)',
      borderRadius: '3px',
    },
    '.cm-var-unresolved': { color: 'var(--color-danger)', backgroundColor: 'var(--color-danger-bg)', boxShadow: '0 0 0 2px var(--color-danger-bg)' },
    '.cm-tooltip.cm-tooltip-hover': { backgroundColor: 'transparent', border: 'none' },
    '.cm-var-tip': {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      padding: '6px 8px',
      background: 'var(--color-elevated)',
      border: '1px solid var(--color-border)',
      borderRadius: '6px',
      whiteSpace: 'nowrap',
    },
    '.cm-var-tip-value': { font: "12px 'JetBrains Mono', monospace", color: 'var(--color-fg)' },
    '.cm-var-tip-missing': { color: 'var(--color-danger)' },
    '.cm-var-tip-meta': { font: '11px Inter, sans-serif', color: 'var(--color-secondary)' },
    '.cm-var-tip-name': { fontFamily: "'JetBrains Mono', monospace", color: 'var(--color-variable)' },
  });

  return [plugin, tooltip, theme];
}
