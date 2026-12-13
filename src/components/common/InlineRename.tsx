import { useEffect, useRef, useState } from 'react';

interface Props {
  initial: string;
  onCommit(value: string): void;
  onCancel(): void;
}

export function InlineRename({ initial, onCommit, onCancel }: Props) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit && value.trim() && value.trim() !== initial) onCommit(value);
    else onCancel();
  };

  return (
    <input
      ref={ref}
      value={value}
      aria-label="Name"
      spellCheck={false}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }}
      onBlur={() => finish(true)}
      className="h-5 min-w-0 flex-1 rounded-xs border border-accent bg-canvas px-1 text-[12px] text-fg outline-none"
    />
  );
}
