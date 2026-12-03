import { useCallback, useEffect, useRef, useState } from 'react';
import { Paperclip, Download, Trash2, Upload } from 'lucide-react';
import { useLocale, t } from '../../i18n';
import {
  addDocumentAttachment,
  extractDocumentAttachment,
  inspectDocumentAssets,
  removeDocumentAttachment,
  type AttachmentInfo,
} from '../../core/DocumentAssets';
import { appConfirm, showAppNotice } from '../../store/appDialogStore';
import './AttachmentsPanel.css';

interface AttachmentsPanelProps {
  revision: number;
  disabled?: boolean;
  readPDF: () => Promise<ArrayBuffer>;
  onApply: (label: string, transform: (data: ArrayBuffer) => Promise<Uint8Array>) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3);
  return `${(bytes / 1024 ** exp).toFixed(1)} ${['B', 'KiB', 'MiB', 'GiB'][exp]}`;
}

export function AttachmentsPanel({ revision, disabled = false, readPDF, onApply }: AttachmentsPanelProps) {
  useLocale();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<AttachmentInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await readPDF();
      const assets = await inspectDocumentAssets(data);
      setItems(assets.attachments);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('attachments.panel.loadError'));
    } finally {
      setLoading(false);
    }
  }, [readPDF]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const handleDownload = async (item: AttachmentInfo) => {
    setBusy(true);
    setError(null);
    try {
      const data = await readPDF();
      const extracted = await extractDocumentAttachment(data, item.id);
      const blob = new Blob([new Uint8Array(extracted.data)], { type: extracted.mimeType || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = extracted.name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('attachments.panel.downloadError'));
    } finally {
      setBusy(false);
    }
  };

  const handleAddFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await onApply('Add attachment', data => addDocumentAttachment(data, {
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        data: bytes,
      }));
      showAppNotice(t('attachments.panel.added', { name: file.name }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('attachments.panel.addError'));
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (item: AttachmentInfo) => {
    const confirmed = await appConfirm({
      title: t('attachments.panel.removeTitle'),
      message: t('attachments.panel.removeConfirm', { name: item.name }),
      confirmLabel: t('m.delete.f6fdbe'),
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      await onApply('Remove attachment', data => removeDocumentAttachment(data, item.id));
      showAppNotice(t('attachments.panel.removed', { name: item.name }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('attachments.panel.removeError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="attachments-panel">
      <div className="attachments-panel-header">
        <span className="attachments-panel-count">{t('attachments.panel.count', { count: items.length })}</span>
        <button
          type="button"
          className="attachments-add-btn"
          disabled={disabled || busy || loading}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={13} />
          <span>{t('attachments.panel.add')}</span>
        </button>
        <input ref={fileInputRef} type="file" hidden onChange={e => void handleAddFile(e)} />
      </div>

      {error && <div className="attachments-panel-error" role="alert">{error}</div>}

      <div className="attachments-panel-list">
        {loading ? (
          <div className="attachments-panel-empty">{t('m.loading.b04ba4')}</div>
        ) : items.length === 0 ? (
          <div className="attachments-panel-empty">{t('attachments.panel.empty')}</div>
        ) : (
          items.map(item => (
            <div key={item.id} className="attachment-item">
              <div className="attachment-item-info">
                <div className="attachment-item-name" title={item.name}>
                  <Paperclip size={13} />
                  <span>{item.name}</span>
                </div>
                <div className="attachment-item-meta">
                  <span>{formatBytes(item.size)}</span>
                  {item.description && <span> · {item.description}</span>}
                </div>
              </div>
              <div className="attachment-item-actions">
                <button
                  type="button"
                  disabled={disabled || busy}
                  onClick={() => void handleDownload(item)}
                  title={t('attachments.panel.download')}
                  aria-label={t('attachments.panel.download')}
                >
                  <Download size={14} />
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={disabled || busy}
                  onClick={() => void handleRemove(item)}
                  title={t('m.delete.f6fdbe')}
                  aria-label={t('m.delete.f6fdbe')}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
