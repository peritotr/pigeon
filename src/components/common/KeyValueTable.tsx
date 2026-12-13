import { X } from 'lucide-react';
import { emptyRow } from '../../lib/urlParams';
import type { KeyValueRow } from '../../types/http';
import { Checkbox } from './ui';
import { VariableInput } from './VariableInput';

interface Props {
  rows: KeyValueRow[];
  onChange(rows: KeyValueRow[]): void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
}

const GRID = 'grid grid-cols-[32px_minmax(0,1fr)_minmax(0,1.6fr)_28px] items-center';
const CELL =
  '-ml-1.5 h-[26px] rounded-xs border border-transparent font-code text-[12px] focus-within:border-accent focus-within:bg-elevated';

/** Editable key/value grid (design: 32px | 1fr | 1.6fr, 26px header, 32px rows) with a trailing blank row. */
export function KeyValueTable({ rows, onChange, keyPlaceholder = 'Key', valuePlaceholder = 'Value' }: Props) {
  const ensureTrailing = (next: KeyValueRow[]) => {
    const last = next[next.length - 1];
    return !last || last.key !== '' || last.value !== '' ? [...next, emptyRow()] : next;
  };
  const update = (id: string, patch: Partial<KeyValueRow>) =>
    onChange(ensureTrailing(rows.map((r) => (r.id === id ? { ...r, ...patch } : r))));
  const remove = (id: string) => onChange(ensureTrailing(rows.filter((r) => r.id !== id)));

  return (
    <div role="table">
      <div role="row" className={`${GRID} label-caps h-[26px] border-b border-border`}>
        <span />
        <span role="columnheader">KEY</span>
        <span role="columnheader">VALUE</span>
        <span />
      </div>
      {rows.map((row, i) => {
        const trailing = i === rows.length - 1 && row.key === '' && row.value === '';
        return (
          <div
            key={row.id}
            role="row"
            className={`${GRID} group h-8 border-b border-border hover:bg-surface ${row.enabled || trailing ? '' : 'opacity-50'}`}
          >
            <span className="flex justify-center">
              {!trailing && (
                <Checkbox checked={row.enabled} onChange={(enabled) => update(row.id, { enabled })} label="Enabled" />
              )}
            </span>
            <VariableInput
              value={row.key}
              placeholder={keyPlaceholder}
              aria-label="Key"
              padX={6}
              onChange={(key) => update(row.id, { key })}
              className={`${CELL} mr-3`}
              textClass="text-syn-key"
            />
            <VariableInput
              value={row.value}
              placeholder={valuePlaceholder}
              aria-label="Value"
              padX={6}
              onChange={(value) => update(row.id, { value })}
              className={CELL}
            />
            <span className="flex justify-center">
              {!trailing && (
                <button
                  type="button"
                  aria-label="Remove row"
                  onClick={() => remove(row.id)}
                  className="hidden size-[22px] items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-danger group-hover:flex"
                >
                  <X size={13} />
                </button>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
