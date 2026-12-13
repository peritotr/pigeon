import { useMemo, useState } from 'react';
import { diffLines, diffStats, normalizeForDiff, type DiffLine } from '../../lib/diff';
import { formatClock } from '../../lib/historyGroups';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useUiStore } from '../../store/useUiStore';
import type { HistoryEntry } from '../../types/workspace';
import { formatMs, METHOD_TEXT, statusTone, TONE_BADGE } from '../common/methodColors';
import { Button, Segmented } from '../common/ui';
import { Modal } from './Modal';

type Part = 'body' | 'headers';

export function DiffModal() {
  const open = useUiStore((s) => s.modal === 'diff');
  const pair = useUiStore((s) => s.diffPair);
  const history = useCollectionStore((s) => s.history);
  if (!open || !pair) return null;
  const left = history.find((h) => h.id === pair[0]);
  const right = history.find((h) => h.id === pair[1]);
  if (!left?.response || !right?.response) return null;
  return <Diff left={left} right={right} />;
}

function headersText(h: HistoryEntry): string {
  return (h.response?.headers ?? [])
    .map((x) => `${x.key.toLowerCase()}: ${x.value}`)
    .sort()
    .join('\n');
}

/** Side labels + unified line diff of two stored responses (older on the left). */
function Diff({ left, right }: { left: HistoryEntry; right: HistoryEntry }) {
  const close = useUiStore((s) => s.closeModal);
  const [part, setPart] = useState<Part>('body');
  const [older, newer] = left.createdAt <= right.createdAt ? [left, right] : [right, left];
  const lines = useMemo(() => {
    if (part === 'headers') return diffLines(headersText(older), headersText(newer));
    return diffLines(normalizeForDiff(older.response?.body ?? ''), normalizeForDiff(newer.response?.body ?? ''));
  }, [part, older, newer]);
  const stats = diffStats(lines);
  const truncated = older.response?.truncated || newer.response?.truncated;

  return (
    <Modal
      title={
        <>
          Compare Responses
          <span className="font-mono text-[11px] font-normal">
            <span className="text-success">+{stats.added}</span> <span className="text-danger">−{stats.removed}</span>
          </span>
        </>
      }
      onClose={close}
      width={960}
      height={660}
      padded={false}
      footerLeft={truncated ? <span className="text-[11px] text-warning">One body was truncated when stored (256 KB limit)</span> : undefined}
      footer={<Button onClick={close}>Close</Button>}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="grid shrink-0 grid-cols-2 border-b border-border bg-surface">
          <Side entry={older} label="Before" />
          <Side entry={newer} label="After" />
        </div>
        <div className="flex h-[34px] shrink-0 items-center gap-2 border-b border-border px-3">
          <Segmented<Part>
            value={part}
            onChange={setPart}
            options={[
              { value: 'body', label: 'Body' },
              { value: 'headers', label: 'Headers' },
            ]}
          />
          {stats.added + stats.removed === 0 && <span className="text-[11px] text-muted">Identical</span>}
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-canvas py-2 font-code text-[12px] leading-5">
          {lines.map((l, i) => (
            <Row key={i} line={l} />
          ))}
        </div>
      </div>
    </Modal>
  );
}

function Side({ entry, label }: { entry: HistoryEntry; label: string }) {
  const r = entry.response;
  return (
    <div className="flex min-w-0 items-center gap-2 border-r border-border px-3 py-2 last:border-r-0">
      <span className="label-caps w-12 shrink-0">{label}</span>
      {r && (
        <span className={`inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 font-mono text-[11px] font-semibold ${TONE_BADGE[statusTone(r.status)]}`}>
          {r.status}
        </span>
      )}
      <span className={`shrink-0 font-mono text-[10px] font-semibold ${METHOD_TEXT[entry.request.method]}`}>{entry.request.method}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-secondary">{entry.request.url}</span>
      <span className="shrink-0 font-mono text-[11px] text-muted">
        {formatClock(entry.createdAt)}
        {r ? ` · ${formatMs(r.timeMs)}` : ''}
      </span>
    </div>
  );
}

const ROW_STYLE: Record<DiffLine['op'], string> = {
  equal: 'text-secondary',
  add: 'bg-success-bg text-fg',
  del: 'bg-danger-bg text-fg',
};

function Row({ line }: { line: DiffLine }) {
  return (
    <div className={`flex min-w-max ${ROW_STYLE[line.op]}`}>
      <span className="w-11 shrink-0 select-none pr-2 text-right text-muted">{line.a ?? ''}</span>
      <span className="w-11 shrink-0 select-none pr-2 text-right text-muted">{line.b ?? ''}</span>
      <span className={`w-5 shrink-0 select-none text-center ${line.op === 'add' ? 'text-success' : line.op === 'del' ? 'text-danger' : 'text-muted'}`}>
        {line.op === 'add' ? '+' : line.op === 'del' ? '−' : ''}
      </span>
      <span className="whitespace-pre pr-4">{line.text}</span>
    </div>
  );
}
