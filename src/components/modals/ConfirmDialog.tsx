import { useUiStore } from '../../store/useUiStore';
import { Button } from '../common/ui';
import { Modal } from './Modal';

export function ConfirmDialog() {
  const req = useUiStore((s) => s.confirmRequest);
  const resolve = useUiStore((s) => s.resolveConfirm);
  if (!req) return null;
  return (
    <Modal
      title={req.title}
      onClose={() => resolve(false)}
      footer={
        <>
          <Button onClick={() => resolve(false)}>Cancel</Button>
          <Button variant={req.danger ? 'danger' : 'primary'} onClick={() => resolve(true)} autoFocus>
            {req.confirmLabel}
          </Button>
        </>
      }
    >
      <p className="leading-5 text-secondary">{req.message}</p>
    </Modal>
  );
}
