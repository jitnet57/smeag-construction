import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useI18n } from '../i18n';

// Shows a QR code of this website's address so a co-worker can scan it with
// their phone camera and open the app straight away.
export default function SiteQrModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const url = `${window.location.origin}/`;
  const [src, setSrc] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    QRCode.toDataURL(url, { width: 512, margin: 2, errorCorrectionLevel: 'M' })
      .then(setSrc)
      .catch(() => setSrc(''));
  }, [url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt(t('qr.copyPrompt'), url);
    }
  };

  const share = async () => {
    try {
      await navigator.share({ title: 'BRIGHTEM', url });
    } catch {
      /* cancelled */
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl p-5 w-full max-w-xs space-y-3 text-center" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold text-dark">{t('qr.title')}</h3>
        <p className="text-xs text-muted">{t('qr.hint')}</p>
        {src ? (
          <img src={src} alt="QR" className="w-full aspect-square border border-line rounded" />
        ) : (
          <div className="w-full aspect-square bg-bg rounded" />
        )}
        <a href={url} className="block text-sm text-primary underline break-all">{url}</a>
        <div className="flex justify-center gap-2">
          <button className="btn ghost" onClick={copy}>{copied ? t('qr.copied') : t('qr.copy')}</button>
          {typeof navigator.share === 'function' && (
            <button className="btn ghost" onClick={share}>{t('qr.share')}</button>
          )}
          <button className="btn" onClick={onClose}>{t('qr.close')}</button>
        </div>
      </div>
    </div>
  );
}
