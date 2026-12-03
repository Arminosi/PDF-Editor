import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ShieldCheck, ShieldAlert, ShieldQuestion, KeyRound, Download } from 'lucide-react';
import { useLocale, t } from '../../i18n';
import { LanguageSwitcher } from '../Workspace/LanguageSwitcher';
import { ErrorMessage } from '../Feedback/ErrorMessage';
import {
  generateLocalSigningIdentity,
  importPemSigningIdentity,
  inspectPDFSignatures,
  signPDFDocument,
  type LocalSigningIdentity,
  type PDFSignatureInspection,
} from '../../core/DigitalSignature';
import { downloadPDF } from '../../core/PDFManipulator';
import { downloadTextFile } from '../../annotations/AnnotationExporter';
import { showAppNotice } from '../../store/appDialogStore';
import './DigitalSignatureDialog.css';

export interface DigitalSignatureDialogProps {
  readPDF: () => Promise<{ data: ArrayBuffer; fileName: string }>;
  onClose: () => void;
}

export function DigitalSignatureDialog({ readPDF, onClose }: DigitalSignatureDialogProps) {
  useLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'inspect' | 'sign'>('inspect');
  const [loading, setLoading] = useState(true);
  const [signatures, setSignatures] = useState<PDFSignatureInspection[]>([]);
  const [fileName, setFileName] = useState('document.pdf');
  const [error, setError] = useState<string | null>(null);

  // Signing options
  const [keySource, setKeySource] = useState<'generate' | 'pem'>('generate');
  const [commonName, setCommonName] = useState('');
  const [organization, setOrganization] = useState('');
  const [certPem, setCertPem] = useState('');
  const [privateKeyPem, setPrivateKeyPem] = useState('');
  const [reason, setReason] = useState('');
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const [generatedIdentity, setGeneratedIdentity] = useState<LocalSigningIdentity | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    el?.showModal();
    let mounted = true;
    void (async () => {
      try {
        const { data, fileName: name } = await readPDF();
        if (!mounted) return;
        setFileName(name);
        const found = await inspectPDFSignatures(data);
        if (mounted) setSignatures(found);
      } catch (cause) {
        if (mounted) setError(cause instanceof Error ? cause.message : t('digsig.inspectError'));
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
      el?.close();
    };
  }, [readPDF]);

  const handleSign = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      let identity: LocalSigningIdentity;
      if (keySource === 'generate') {
        if (!commonName.trim()) {
          setError(t('digsig.cnRequired'));
          setBusy(false);
          return;
        }
        identity = await generateLocalSigningIdentity(commonName.trim(), organization.trim());
        setGeneratedIdentity(identity);
      } else {
        if (!certPem.trim() || !privateKeyPem.trim()) {
          setError(t('digsig.pemRequired'));
          setBusy(false);
          return;
        }
        identity = await importPemSigningIdentity(certPem, privateKeyPem);
      }

      const { data, fileName: currentName } = await readPDF();
      const signedBytes = await signPDFDocument(data, {
        identity,
        reason: reason.trim() || undefined,
        location: location.trim() || undefined,
      });
      const outName = `${currentName.replace(/\.pdf$/i, '') || 'document'}-signed.pdf`;
      await downloadPDF(signedBytes, outName);
      showAppNotice(t('digsig.signedNotice', { fileName: outName }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('digsig.signError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="digsig-dialog"
      aria-labelledby="digsig-title"
      onCancel={e => { e.preventDefault(); onClose(); }}
      onKeyDown={e => e.stopPropagation()}
    >
      <header>
        <div>
          <h2 id="digsig-title">{t('digsig.title')}</h2>
          <p>{t('digsig.subtitle')}</p>
        </div>
        <div className="dialog-language"><LanguageSwitcher /></div>
        <button type="button" aria-label={t('m.close.bbfa77')} onClick={onClose}>×</button>
      </header>

      <div className="digsig-tabs" role="tablist" aria-label={t('digsig.title')}>
        <button type="button" role="tab" aria-selected={tab === 'inspect'} onClick={() => setTab('inspect')}>
          {t('digsig.tab.inspect', { count: signatures.length })}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'sign'} onClick={() => setTab('sign')}>
          {t('digsig.tab.sign')}
        </button>
      </div>

      <div className="digsig-body">
        {error && <div className="digsig-error" role="alert"><ErrorMessage error={error} /></div>}

        {tab === 'inspect' ? (
          loading ? (
            <p className="digsig-empty">{t('m.loading.b04ba4')}</p>
          ) : signatures.length === 0 ? (
            <div className="digsig-empty">
              <p>{t('digsig.noneFound', { fileName })}</p>
              <button type="button" className="digsig-primary" onClick={() => setTab('sign')}>
                <KeyRound size={14} /> {t('digsig.goToSign')}
              </button>
            </div>
          ) : (
            <div className="digsig-list">
              {signatures.map(sig => (
                <div key={sig.id} className={`digsig-card digsig-${sig.summaryStatus}`}>
                  <div className="digsig-card-head">
                    {sig.summaryStatus === 'verified' ? <ShieldCheck size={18} />
                      : sig.summaryStatus === 'modified' ? <ShieldAlert size={18} />
                        : <ShieldQuestion size={18} />}
                    <strong>{sig.signerName}</strong>
                    <span className="digsig-badge">{t(`digsig.status.${sig.summaryStatus}`)}</span>
                  </div>
                  <dl className="digsig-meta">
                    <dt>{t('digsig.field.field')}</dt><dd>{sig.fieldName}</dd>
                    {sig.issuerName && <><dt>{t('digsig.field.issuer')}</dt><dd>{sig.issuerName}</dd></>}
                    {sig.signingTime && <><dt>{t('digsig.field.time')}</dt><dd>{sig.signingTime}</dd></>}
                    {sig.subFilter && <><dt>{t('digsig.field.subFilter')}</dt><dd>{sig.subFilter}</dd></>}
                    {sig.reason && <><dt>{t('digsig.field.reason')}</dt><dd>{sig.reason}</dd></>}
                    {sig.location && <><dt>{t('digsig.field.location')}</dt><dd>{sig.location}</dd></>}
                    <dt>{t('digsig.field.coverage')}</dt>
                    <dd>{sig.coversWholeDocument ? t('digsig.coverage.full') : t('digsig.coverage.partial')}</dd>
                    {sig.certificateValidFrom && sig.certificateValidTo && (
                      <>
                        <dt>{t('digsig.field.validity')}</dt>
                        <dd>{sig.certificateValidFrom} — {sig.certificateValidTo}</dd>
                      </>
                    )}
                  </dl>
                </div>
              ))}
            </div>
          )
        ) : (
          <form id="digsig-sign-form" className="digsig-form" onSubmit={e => void handleSign(e)}>
            <div className="digsig-source-toggle" role="group" aria-label={t('digsig.keySource')}>
              <button type="button" aria-pressed={keySource === 'generate'} onClick={() => setKeySource('generate')}>
                {t('digsig.source.generate')}
              </button>
              <button type="button" aria-pressed={keySource === 'pem'} onClick={() => setKeySource('pem')}>
                {t('digsig.source.pem')}
              </button>
            </div>

            {keySource === 'generate' ? (
              <div className="digsig-grid">
                <label>
                  {t('digsig.signerName')}
                  <input value={commonName} onChange={e => setCommonName(e.target.value)} placeholder={t('digsig.signerPlaceholder')} />
                </label>
                <label>
                  {t('digsig.organization')}
                  <input value={organization} onChange={e => setOrganization(e.target.value)} placeholder={t('digsig.orgPlaceholder')} />
                </label>
              </div>
            ) : (
              <>
                <label>
                  {t('digsig.certPem')}
                  <textarea rows={4} value={certPem} onChange={e => setCertPem(e.target.value)} placeholder={t('digsig.certPemPlaceholder')} />
                </label>
                <label>
                  {t('digsig.keyPem')}
                  <textarea rows={4} value={privateKeyPem} onChange={e => setPrivateKeyPem(e.target.value)} placeholder={t('digsig.keyPemPlaceholder')} />
                </label>
              </>
            )}

            <div className="digsig-grid">
              <label>
                {t('digsig.field.reason')}
                <input value={reason} onChange={e => setReason(e.target.value)} placeholder={t('digsig.reasonPlaceholder')} />
              </label>
              <label>
                {t('digsig.field.location')}
                <input value={location} onChange={e => setLocation(e.target.value)} placeholder={t('digsig.locationPlaceholder')} />
              </label>
            </div>

            <p className="digsig-note">{t('digsig.localNote')}</p>

            {generatedIdentity && (
              <div className="digsig-backup-bar">
                <span>{t('digsig.backupHint')}</span>
                <button type="button" onClick={() => downloadTextFile(generatedIdentity.certPem, 'signing-cert.pem', 'application/x-pem-file')}>
                  <Download size={13} /> {t('digsig.downloadCert')}
                </button>
                <button type="button" onClick={() => downloadTextFile(generatedIdentity.privateKeyPem, 'signing-key.pem', 'application/x-pem-file')}>
                  <Download size={13} /> {t('digsig.downloadKey')}
                </button>
              </div>
            )}
          </form>
        )}
      </div>

      <footer>
        <button type="button" onClick={onClose}>{t('m.close.bbfa77')}</button>
        {tab === 'sign' && (
          <button type="submit" form="digsig-sign-form" className="digsig-primary" disabled={busy}>
            {busy ? t('digsig.signing') : t('digsig.signAndDownload')}
          </button>
        )}
      </footer>
    </dialog>
  );
}

export default DigitalSignatureDialog;
