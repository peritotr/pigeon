import { StreamLanguage, type StreamParser } from '@codemirror/language';
import { csharp, dart, java, kotlin } from '@codemirror/legacy-modes/mode/clike';
import { go } from '@codemirror/legacy-modes/mode/go';
import { javascript } from '@codemirror/legacy-modes/mode/javascript';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { python } from '@codemirror/legacy-modes/mode/python';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import type { CodeLanguage } from '../../lib/codegen';

const MODES: Record<CodeLanguage['mode'], StreamParser<unknown>> = {
  shell: shell as StreamParser<unknown>,
  powershell: powerShell as StreamParser<unknown>,
  javascript: javascript as StreamParser<unknown>,
  python: python as StreamParser<unknown>,
  go: go as StreamParser<unknown>,
  rust: rust as StreamParser<unknown>,
  java: java as StreamParser<unknown>,
  kotlin: kotlin as StreamParser<unknown>,
  csharp: csharp as StreamParser<unknown>,
  php: java as StreamParser<unknown>, // C-like highlighting is close enough for the generated snippet
  ruby: ruby as StreamParser<unknown>,
  swift: swift as StreamParser<unknown>,
  dart: dart as StreamParser<unknown>,
};

const cache = new Map<string, StreamLanguage<unknown>>();

export function languageFor(mode: CodeLanguage['mode']): StreamLanguage<unknown> {
  let lang = cache.get(mode);
  if (!lang) {
    lang = StreamLanguage.define(MODES[mode]);
    cache.set(mode, lang);
  }
  return lang;
}
