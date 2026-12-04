import type { ReactNode } from 'react';
import { Button, ErrorBanner, Modal } from '../ui';

/**
 * The confirm step after a validated form: shows what is about to happen and the API's refusal, if any, inside the
 * dialog (as ConfirmButton does for one-click actions).
 */
export function ReviewDialog({ title, children, confirmLabel, danger, pending, error, onConfirm, onClose }: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  pending: boolean;
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="modal-text">{children}</div>
      <ErrorBanner error={error} />
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose} disabled={pending}>
          Back
        </button>
        <Button className={danger ? 'btn btn-danger' : 'btn btn-primary'} pending={pending} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
