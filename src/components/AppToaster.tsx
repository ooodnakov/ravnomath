import { Toaster, toast as sonnerToast } from 'sonner';
import type { CSSProperties } from 'react';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import './app-toast.css';

export type ToastTone = 'success' | 'error' | 'info';

export interface ShowToastOptions {
  title: string;
  description?: string;
  type?: ToastTone;
  timeout?: number;
}

export function showToast({
  title,
  description,
  type = 'info',
  timeout = 4000,
}: ShowToastOptions): void {
  const options = { description, duration: timeout };
  if (type === 'error') {
    sonnerToast.error(title, options);
  } else if (type === 'success') {
    sonnerToast.success(title, options);
  } else {
    sonnerToast(title, options);
  }
}

export function AppToaster() {
  return (
    <Toaster
      className="app-toaster"
      position="bottom-right"
      closeButton
      duration={4000}
      gap={10}
      offset={20}
      mobileOffset={16}
      visibleToasts={4}
      icons={{
        success: <CheckCircle2 size={17} aria-hidden="true" />,
        error: <AlertCircle size={17} aria-hidden="true" />,
        info: <Info size={17} aria-hidden="true" />,
      }}
      toastOptions={{
        classNames: {
          toast: 'app-toast',
          title: 'app-toast__title',
          description: 'app-toast__description',
          icon: 'app-toast__icon',
          closeButton: 'app-toast__close',
        },
        style: {
          background: 'var(--surface)',
          border: '1px solid var(--line-strong)',
          borderRadius: '14px',
          boxShadow: 'var(--shadow-popover)',
          color: 'var(--ink)',
          fontFamily: 'var(--font-ui)',
        },
      }}
      style={
        {
          '--width': '368px',
        } as CSSProperties
      }
    />
  );
}
