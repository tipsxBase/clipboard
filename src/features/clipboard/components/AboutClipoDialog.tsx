import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import openCodeLicense from '../../../../licenses/OpenCode-MIT.txt?raw';

export function AboutClipoDialog() {
  const { t } = useTranslation();

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="justify-self-start">
          <Info aria-hidden="true" />
          {t('settings.aboutClipo')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('settings.aboutClipo')}</DialogTitle>
        </DialogHeader>
        <details className="min-w-0 rounded-lg border border-border p-3">
          <summary className="cursor-pointer font-medium">
            {t('settings.thirdPartyLicenses')}
          </summary>
          <h3 className="mt-3 mb-1 font-medium">OpenCode</h3>
          <pre className="max-h-[55vh] overflow-auto rounded-md bg-muted px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap">
            {openCodeLicense}
          </pre>
        </details>
      </DialogContent>
    </Dialog>
  );
}
