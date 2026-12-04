import { useState, type ReactNode } from 'react';
import { useAction } from '../lib/hooks';
import { ErrorBanner, Modal } from './ui';

// Every admin action carries a reason, kept in the audit log. This dialog asks for it,
// runs the action, and shows the API's error in place when it is refused.

export function ReasonDialog({
  open,
  title,
  intro,
  label = 'Reason',
  placeholder = 'Say why; it is kept in the audit log',
  confirm,
  danger,
  minLength = 3,
  maxLength = 500,
  onClose,
  onSubmit,
  children,
}: {
  open: boolean;
  title: ReactNode;
  intro?: ReactNode;
  label?: string;
  placeholder?: string;
  confirm: string;
  danger?: boolean;
  minLength?: number;
  maxLength?: number;
  onClose: () => void;
  /** Throws an ApiError to keep the dialog open with the message. */
  onSubmit: (reason: string) => Promise<unknown>;
  children?: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const action = useAction(async (r: string) => {
    await onSubmit(r);
    return true;
  });
  const tooShort = reason.trim().length < minLength;

  const close = () => {
    setReason('');
    action.clearError();
    onClose();
  };

  return (
    <Modal title={title} open={open} onClose={close}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (tooShort) return;
          const done = await action.run(reason.trim());
          if (done) close();
        }}
      >
        {intro && <div className="sub">{intro}</div>}
        {children}
        <label className="field">
          <span>{label}</span>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={placeholder}
            maxLength={maxLength}
            rows={3}
            required={minLength > 0}
            autoFocus
          />
        </label>
        <ErrorBanner error={action.error} />
        <div className="actions">
          <button type="button" className="btn out" onClick={close} disabled={action.busy}>
            Cancel
          </button>
          <button type="submit" className={`btn${danger ? ' red' : ''}`} disabled={action.busy || tooShort}>
            {action.busy ? 'Saving…' : confirm}
          </button>
        </div>
      </form>
    </Modal>
  );
}
