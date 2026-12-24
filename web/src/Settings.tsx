import { useEffect, useRef } from 'react';
import { useBackdropClose } from './backdrop.ts';

const CHAINSAW_KEY = 'session-board.chainsaw-mode';

export function readChainsawMode(): boolean {
  try {
    return localStorage.getItem(CHAINSAW_KEY) === 'on';
  } catch {
    return false;
  }
}

export function saveChainsawMode(on: boolean): void {
  try {
    localStorage.setItem(CHAINSAW_KEY, on ? 'on' : 'off');
  } catch {
    // The choice just won't survive a reload.
  }
}

export function CogIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <circle cx="10" cy="10" r="5.2" />
      <circle cx="10" cy="10" r="1.9" />
      <path d="M10 1.8v3M10 15.2v3M1.8 10h3M15.2 10h3M4.2 4.2l2.1 2.1M13.7 13.7l2.1 2.1M4.2 15.8l2.1-2.1M13.7 6.3l2.1-2.1" />
    </svg>
  );
}

interface SettingsDialogProps {
  chainsawMode: boolean;
  onChainsawMode: (on: boolean) => void;
  onClose: () => void;
}

export function SettingsDialog({ chainsawMode, onChainsawMode, onClose }: SettingsDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdrop = useBackdropClose(ref);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog ref={ref} className="card-dialog settings-dialog" onClose={onClose} aria-labelledby="settings-title" {...backdrop}>
      <button type="button" className="close" aria-label="Close" onClick={() => ref.current?.close()}>
        ×
      </button>
      <h2 id="settings-title">Settings</h2>
      <label className="setting">
        <span>
          <span className="setting-name">Chainsaw mode</span>
          <span className="muted">Count sessions as chainsaws on the cards.</span>
        </span>
        <input type="checkbox" role="switch" className="switch" checked={chainsawMode} onChange={(e) => onChainsawMode(e.target.checked)} />
      </label>
    </dialog>
  );
}
