import CodeMirror from '@uiw/react-codemirror';
import { json } from '@codemirror/lang-json';
import { EditorView } from '@codemirror/view';
import { useMemo } from 'react';
import type { Extension } from '@codemirror/state';
import { editorHighlight, editorTheme } from './codeTheme';
import { variableExtensions } from './codeVariables';
import type { VariableScope } from '../../lib/variableResolver';

interface Props {
  value: string;
  onChange?(value: string): void;
  language?: 'json' | 'text';
  readOnly?: boolean;
  wrap?: boolean;
  placeholder?: string;
  /** When set, `{{variables}}` are highlighted and show their value on hover. */
  variables?: VariableScope;
  /** Overrides `language` with any CodeMirror language support. */
  languageExtension?: Extension;
  /** Receives the editor view (e.g. to open the search panel). */
  onView?(view: EditorView | null): void;
  /** Enables the completion popup (used by language extensions that provide completions). */
  autocomplete?: boolean;
}

export function CodeEditor({
  value,
  onChange,
  language = 'text',
  readOnly = false,
  wrap = false,
  placeholder,
  variables,
  languageExtension,
  onView,
  autocomplete = false,
}: Props) {
  const extensions = useMemo(() => {
    const ext: Extension[] = [editorTheme, editorHighlight];
    if (languageExtension) ext.push(languageExtension);
    else if (language === 'json') ext.push(json());
    if (wrap) ext.push(EditorView.lineWrapping);
    if (variables) ext.push(...variableExtensions(variables));
    return ext;
  }, [language, wrap, variables, languageExtension]);

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      theme="none"
      extensions={extensions}
      readOnly={readOnly}
      editable={!readOnly}
      placeholder={placeholder}
      onCreateEditor={(view) => onView?.(view)}
      height="100%"
      className="h-full"
      basicSetup={{
        foldGutter: false,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        autocompletion: autocomplete,
        searchKeymap: true,
      }}
    />
  );
}
