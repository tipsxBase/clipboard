import { useTranslation } from 'react-i18next';
import openCodeLicense from '../../../licenses/OpenCode-MIT.txt?raw';
export function AboutClipo() {
  const { t } = useTranslation();
  return (
    <details className="min-w-0 rounded-lg border border-border p-3">
      <summary className="cursor-pointer font-medium">{t('settings.thirdPartyLicenses')}</summary>
      <h3 className="mt-3 mb-1 font-medium">OpenCode</h3>
      <pre className="max-h-[55vh] overflow-auto rounded-md bg-muted px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap">
        {openCodeLicense}
      </pre>
    </details>
  );
}
