import { Paperclip, X } from 'lucide-react';
import { emptyFormField } from '../../lib/requestModel';
import { files } from '../../lib/platform';
import { useUiStore } from '../../store/useUiStore';
import type { FormField } from '../../types/workspace';
import { Checkbox } from '../common/ui';
import { VariableInput } from '../common/VariableInput';

const GRID = 'grid items-center';
const CELL = '-ml-1.5 h-[26px] rounded-xs border border-transparent font-code text-[12px] focus-within:border-accent focus-within:bg-elevated';

function sizeOf(base64?: string): string {
  if (!base64) return '';
  const bytes = Math.floor((base64.length * 3) / 4);
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Key / value rows for form-data (text or file) and x-www-form-urlencoded bodies. */
export function FormFieldsTable({ fields, onChange, allowFiles }: { fields: FormField[]; onChange(f: FormField[]): void; allowFiles: boolean }) {
  const cols = allowFiles ? 'grid-cols-[32px_minmax(0,1fr)_64px_minmax(0,1.6fr)_28px]' : 'grid-cols-[32px_minmax(0,1fr)_minmax(0,1.6fr)_28px]';
  const ensureTrailing = (next: FormField[]) => {
    const last = next[next.length - 1];
    return !last || last.key !== '' || last.value !== '' || last.fileName ? [...next, emptyFormField()] : next;
  };
  const update = (id: string, patch: Partial<FormField>) => onChange(ensureTrailing(fields.map((f) => (f.id === id ? { ...f, ...patch } : f))));
  const remove = (id: string) => onChange(ensureTrailing(fields.filter((f) => f.id !== id)));
  const attach = async (f: FormField) => {
    try {
      const picked = await files.pickFile();
      if (!picked) return;
      update(f.id, {
        type: 'file',
        fileName: picked.name,
        contentType: picked.contentType,
        filePath: picked.path,
        fileData: picked.dataBase64,
        key: f.key || picked.name.replace(/\.[^.]+$/, ''),
        value: '',
      });
    } catch (e) {
      useUiStore.getState().toast(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div role="table">
      <div className={`${GRID} ${cols} label-caps h-[26px] border-b border-border`}>
        <span />
        <span>KEY</span>
        {allowFiles && <span>TYPE</span>}
        <span>VALUE</span>
        <span />
      </div>
      {fields.map((f, i) => {
        const trailing = i === fields.length - 1 && f.key === '' && f.value === '' && !f.fileName;
        const isFile = allowFiles && f.type === 'file';
        return (
          <div key={f.id} className={`${GRID} ${cols} group h-8 border-b border-border hover:bg-surface ${f.enabled || trailing ? '' : 'opacity-50'}`}>
            <span className="flex justify-center">
              {!trailing && <Checkbox checked={f.enabled} onChange={(enabled) => update(f.id, { enabled })} label="Enabled" />}
            </span>
            <VariableInput value={f.key} placeholder="Key" aria-label="Key" padX={6} onChange={(key) => update(f.id, { key })} className={`${CELL} mr-3`} textClass="text-syn-key" />
            {allowFiles && (
              <select
                aria-label="Field type"
                value={f.type}
                onChange={(e) => update(f.id, e.target.value === 'file' ? { type: 'file' } : { type: 'text', fileName: undefined, filePath: undefined, fileData: undefined, contentType: undefined })}
                className="mr-2 h-6 rounded-sm border border-border bg-elevated px-1 text-[11px] text-secondary outline-none focus:border-accent"
              >
                <option value="text">Text</option>
                <option value="file">File</option>
              </select>
            )}
            {isFile ? (
              <button
                type="button"
                onClick={() => void attach(f)}
                title={f.filePath ?? f.fileName ?? 'Choose a file'}
                className="flex h-[26px] min-w-0 items-center gap-1.5 rounded-xs px-1.5 text-left font-code text-[12px] hover:bg-elevated"
              >
                <Paperclip size={12} className="shrink-0 text-muted" />
                {f.fileName ? (
                  <>
                    <span className="truncate text-fg">{f.fileName}</span>
                    <span className="shrink-0 text-[11px] text-muted">{f.filePath ? 'from disk' : sizeOf(f.fileData)}</span>
                  </>
                ) : (
                  <span className="text-muted">Choose file…</span>
                )}
              </button>
            ) : (
              <VariableInput value={f.value} placeholder="Value" aria-label="Value" padX={6} onChange={(value) => update(f.id, { value })} className={CELL} />
            )}
            <span className="flex justify-center">
              {!trailing && (
                <button
                  type="button"
                  aria-label="Remove field"
                  onClick={() => remove(f.id)}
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
