import type { PDFFileHandle } from '../core/DocumentFile';

interface LaunchParamsLike {
  files?: ReadonlyArray<PDFFileHandle>;
}
interface LaunchQueueLike {
  setConsumer: (consumer: (params: LaunchParamsLike) => void | Promise<void>) => void;
}
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const installListeners = new Set<(available: boolean) => void>();

export function initPWAInstallListener() {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    for (const listener of installListeners) listener(true);
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    for (const listener of installListeners) listener(false);
  });
}

export function subscribePWAInstallable(listener: (available: boolean) => void): () => void {
  installListeners.add(listener);
  listener(deferredPrompt !== null);
  return () => { installListeners.delete(listener); };
}

export async function promptPWAInstall(): Promise<boolean> {
  if (!deferredPrompt) return false;
  await deferredPrompt.prompt();
  const choice = await deferredPrompt.userChoice;
  deferredPrompt = null;
  for (const listener of installListeners) listener(false);
  return choice.outcome === 'accepted';
}

export function registerOfflineServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  // Register only over HTTPS or localhost (and skip in Vitest/jsdom)
  if (!window.isSecureContext) return;
  const swUrl = new URL(`${import.meta.env.BASE_URL}sw.js`, window.location.href).href;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(swUrl).catch(() => {
      // Service worker registration is optional enhancement
    });
  }, { once: true });
}

export function registerLaunchQueueFileHandler(onOpen: (file: File, handle?: PDFFileHandle) => void | Promise<void>) {
  if (typeof window === 'undefined') return;
  const queue = (window as unknown as { launchQueue?: LaunchQueueLike }).launchQueue;
  if (!queue?.setConsumer) return;
  queue.setConsumer(async params => {
    const handle = params.files?.[0];
    if (!handle) return;
    try {
      const file = await handle.getFile();
      if (file) await onOpen(file, handle);
    } catch {
      // Ignore unreadable launch handles
    }
  });
}
