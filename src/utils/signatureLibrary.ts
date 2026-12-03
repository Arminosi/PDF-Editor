import type { PendingImageData } from '../components/Toolbar/CombinedToolbar';

export interface SavedSignature {
  id: string;
  name: string;
  kind: 'drawn' | 'typed' | 'uploaded';
  imageData: string;
  originalWidth: number;
  originalHeight: number;
  mimeType: string;
  fileSize: number;
  createdAt: number;
}

const DB_NAME = 'pdf-editor-signatures';
const DB_VERSION = 1;
const STORE_NAME = 'signatures';
const MAX_SAVED_SIGNATURES = 20;

let fallbackStore: SavedSignature[] = [];

function hasIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error ?? new Error('Could not open signature library.'));
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
  });
}

export async function listSavedSignatures(): Promise<SavedSignature[]> {
  if (!hasIndexedDB()) return [...fallbackStore].sort((a, b) => b.createdAt - a.createdAt);
  try {
    const db = await openDB();
    return await new Promise<SavedSignature[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const items = (req.result as SavedSignature[] | undefined) ?? [];
        resolve(items.sort((a, b) => b.createdAt - a.createdAt));
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    });
  } catch {
    return [...fallbackStore].sort((a, b) => b.createdAt - a.createdAt);
  }
}

export async function saveSignatureToLibrary(
  image: PendingImageData,
  kind: SavedSignature['kind'],
  name?: string,
): Promise<SavedSignature> {
  const entry: SavedSignature = {
    id: `sig-${crypto.randomUUID()}`,
    name: (name?.trim() || image.filename.replace(/\.png$/i, '') || 'Signature').slice(0, 60),
    kind,
    imageData: image.imageData,
    originalWidth: image.originalWidth,
    originalHeight: image.originalHeight,
    mimeType: image.mimeType,
    fileSize: image.fileSize,
    createdAt: Date.now(),
  };

  if (!hasIndexedDB()) {
    fallbackStore = [entry, ...fallbackStore].slice(0, MAX_SAVED_SIGNATURES);
    return entry;
  }

  try {
    const existing = await listSavedSignatures();
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);
      if (existing.length >= MAX_SAVED_SIGNATURES) {
        for (const old of existing.slice(MAX_SAVED_SIGNATURES - 1)) {
          store.delete(old.id);
        }
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  } catch {
    fallbackStore = [entry, ...fallbackStore].slice(0, MAX_SAVED_SIGNATURES);
  }
  return entry;
}

export async function deleteSavedSignature(id: string): Promise<void> {
  fallbackStore = fallbackStore.filter(item => item.id !== id);
  if (!hasIndexedDB()) return;
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  } catch {
    // Ignore storage errors on delete
  }
}

export function savedSignatureToPendingImage(saved: SavedSignature): PendingImageData {
  return {
    imageData: saved.imageData,
    filename: `${saved.name}.png`,
    originalWidth: saved.originalWidth,
    originalHeight: saved.originalHeight,
    mimeType: saved.mimeType,
    fileSize: saved.fileSize,
  };
}

export interface TypedSignatureFont {
  id: string;
  labelKey: string;
  cssFamily: string;
  italic?: boolean;
}

export const TYPED_SIGNATURE_FONTS: readonly TypedSignatureFont[] = [
  { id: 'script', labelKey: 'signature.font.script', cssFamily: '"Brush Script MT", "Segoe Script", "Apple Chancery", "Snell Roundhand", cursive', italic: true },
  { id: 'kaiti', labelKey: 'signature.font.kaiti', cssFamily: '"KaiTi", "STKaiti", "BiauKai", "DFKai-SB", "Noto Serif CJK SC", Georgia, serif', italic: false },
  { id: 'serif', labelKey: 'signature.font.serif', cssFamily: 'Georgia, "Times New Roman", "Songti SC", serif', italic: true },
  { id: 'mono', labelKey: 'signature.font.clean', cssFamily: '"Segoe UI", "Helvetica Neue", "PingFang SC", sans-serif', italic: false },
];

export function formatSignatureDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Render a typed signature in cursive/calligraphy style with optional date stamp. */
export function createTypedSignature(
  text: string,
  fontId: string,
  color: string,
  dateStamp?: string,
): PendingImageData {
  const cleaned = text.trim();
  if (!cleaned) throw new Error('Enter your name to create a typed signature.');
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Invalid signature color.');
  const fontDef = TYPED_SIGNATURE_FONTS.find(f => f.id === fontId) ?? TYPED_SIGNATURE_FONTS[0];
  const fontSize = 56;
  const fontSpec = `${fontDef.italic ? 'italic ' : ''}${fontSize}px ${fontDef.cssFamily}`;

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) throw new Error('Your browser could not create the signature image.');
  measureCtx.font = fontSpec;
  const textWidth = Math.ceil(measureCtx.measureText(cleaned).width);
  const paddingX = 24;
  const paddingTop = 18;
  const textHeight = Math.ceil(fontSize * 1.4);
  const dateExtra = dateStamp ? 28 : 0;
  const logicalWidth = Math.max(160, Math.min(900, textWidth + paddingX * 2));
  const logicalHeight = textHeight + paddingTop + dateExtra;

  const element = document.createElement('canvas');
  element.width = logicalWidth * 2;
  element.height = logicalHeight * 2;
  const context = element.getContext('2d');
  if (!context) throw new Error('Your browser could not create the signature image.');
  context.scale(2, 2);
  context.fillStyle = color;
  context.font = fontSpec;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(cleaned, logicalWidth / 2, paddingTop + textHeight / 2, logicalWidth - paddingX);

  if (dateStamp) {
    context.font = '14px "Segoe UI", system-ui, sans-serif';
    context.textAlign = 'right';
    context.textBaseline = 'bottom';
    context.fillText(dateStamp, logicalWidth - 10, logicalHeight - 4);
  }
  const imageData = element.toDataURL('image/png');
  const encoded = imageData.slice(imageData.indexOf(',') + 1);
  const fileSize = Math.floor(encoded.length * 3 / 4) - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
  return {
    imageData,
    filename: `${cleaned.slice(0, 32).replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_') || 'typed'}-signature.png`,
    originalWidth: element.width,
    originalHeight: element.height,
    mimeType: 'image/png',
    fileSize,
  };
}
