import { useRef, useState, type ClipboardEvent, type InputHTMLAttributes } from 'react';
import { useVariableScope } from '../../store/useEnvStore';
import { dynamicVariable } from '../../lib/dynamicVariables';
import { isKnownVariable, maskSecret, tokenizeVariables, type VariableScope } from '../../lib/variableResolver';

type NativeProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'className'>;

interface Props extends NativeProps {
  value: string;
  onChange(value: string): void;
  /** Classes for the wrapper (size, font). Must use a monospace font for hover hit-testing. */
  className?: string;
  /** Plain text colour class. */
  textClass?: string;
  /** Plain text from this offset on is rendered secondary (URL query part). */
  dimFrom?: number;
  /** Horizontal padding in px (shared by mirror and input). */
  padX?: number;
  onPasteText?(text: string, e: ClipboardEvent<HTMLInputElement>): void;
}

interface Tip {
  left: number;
  name: string;
}

let measureCtx: CanvasRenderingContext2D | null = null;
function charWidth(el: HTMLElement): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return 7.2;
  const cs = getComputedStyle(el);
  measureCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  return measureCtx.measureText('0000000000').width / 10;
}

/**
 * Text input that highlights `{{variables}}` (design: #7DB7FF on a 16% blue pill) and shows the
 * resolved value on hover. A transparent input sits over a coloured mirror that follows its scroll.
 */
export function VariableInput({
  value,
  onChange,
  className = '',
  textClass = 'text-fg',
  dimFrom,
  padX = 10,
  onPasteText,
  ...rest
}: Props) {
  const scope = useVariableScope();
  const inputRef = useRef<HTMLInputElement>(null);
  const [scroll, setScroll] = useState(0);
  const [tip, setTip] = useState<Tip | null>(null);
  const sync = () => setScroll(inputRef.current?.scrollLeft ?? 0);
  const parts = tokenizeVariables(value);

  const onMouseMove = (e: React.MouseEvent<HTMLInputElement>) => {
    const el = inputRef.current;
    if (!el || !value.includes('{{')) return setTip(null);
    const w = charWidth(el);
    const x = e.clientX - el.getBoundingClientRect().left - padX + el.scrollLeft;
    const offset = Math.floor(x / w);
    const hit = parts.find((p) => p.variable && offset >= p.start && offset < p.start + p.text.length);
    setTip(hit?.variable ? { left: Math.max(0, hit.start * w - el.scrollLeft + padX - 2), name: hit.variable } : null);
  };

  return (
    <div className={`relative min-w-0 ${className}`}>
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
        <div
          className="flex h-full items-center whitespace-pre"
          style={{ paddingLeft: padX, paddingRight: padX, transform: `translateX(${-scroll}px)` }}
        >
          {parts.map((p) => {
            if (p.variable) {
              const known = isKnownVariable(p.variable, scope);
              return (
                <span
                  key={p.start}
                  className={`rounded-xs ${
                    known
                      ? 'bg-variable-bg text-variable shadow-[0_0_0_2px_var(--color-variable-bg)]'
                      : 'bg-danger-bg text-danger shadow-[0_0_0_2px_var(--color-danger-bg)]'
                  }`}
                >
                  {p.text}
                </span>
              );
            }
            if (dimFrom === undefined || p.start + p.text.length <= dimFrom) {
              return <span key={p.start} className={textClass}>{p.text}</span>;
            }
            const cut = Math.max(0, dimFrom - p.start);
            return (
              <span key={p.start}>
                <span className={textClass}>{p.text.slice(0, cut)}</span>
                <span className="text-secondary">{p.text.slice(cut)}</span>
              </span>
            );
          })}
        </div>
      </div>
      <input
        {...rest}
        ref={inputRef}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value);
          requestAnimationFrame(sync);
        }}
        onPaste={(e) => onPasteText?.(e.clipboardData.getData('text'), e)}
        onScroll={sync}
        onKeyUp={sync}
        onSelect={sync}
        onMouseMove={onMouseMove}
        onMouseLeave={() => setTip(null)}
        style={{ paddingLeft: padX, paddingRight: padX }}
        className="absolute inset-0 size-full bg-transparent text-transparent caret-fg outline-none placeholder:text-muted selection:bg-accent/35 selection:text-fg"
      />
      {tip && <VariableTooltip name={tip.name} scope={scope} left={tip.left} />}
    </div>
  );
}

export function VariableTooltip({ name, scope, left }: { name: string; scope: VariableScope; left: number }) {
  const v = scope.get(name);
  const dyn = v ? undefined : dynamicVariable(name);
  return (
    <div
      role="tooltip"
      style={{ left }}
      className="pointer-events-none absolute top-[calc(100%+6px)] z-30 flex flex-col gap-0.5 whitespace-nowrap rounded-md border border-border bg-elevated px-2 py-1.5"
    >
      <span className={`font-mono text-[12px] ${v || dyn ? 'text-fg' : 'text-danger'}`}>
        {v
          ? v.isSecret ? maskSecret(v.value) : v.value || '(empty)'
          : dyn ? `${dyn.description} — e.g. ${dyn.generate()}` : 'Unresolved variable'}
      </span>
      <span className="flex items-center gap-1.5 font-sans text-[11px] text-secondary">
        <span className="font-mono text-variable">{name}</span>
        <span>·</span>
        <span>{v ? v.source : dyn ? 'Dynamic · new value on every send' : 'not defined in the active environment or Global'}</span>
      </span>
    </div>
  );
}
