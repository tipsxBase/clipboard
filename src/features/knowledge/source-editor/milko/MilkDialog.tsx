import { useId, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { EDITOR_THEMES, MERMAID_THEMES } from './themeChoices';
import type { Preferences } from './preferences';
import { groups, shortcutLabel } from './shortcuts';

const appearances = [
  ['auto', '跟随应用'],
  ['light', '浅色'],
  ['dark', '深色'],
] as const;
const fields = [
  ['appearance', '外观', appearances],
  ['editorTheme', '编辑器主题', EDITOR_THEMES],
  ['mermaidTheme', 'Mermaid 主题', MERMAID_THEMES],
] as const;

function Options({
  initial,
  change,
}: {
  initial: Preferences;
  change: (value: Preferences) => void;
}) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const [size, setSize] = useState(String(initial.fontSize));
  function update(patch: Partial<Preferences>) {
    const next = { ...value, ...patch };
    setValue(next);
    change(next);
  }
  return (
    <>
      {fields.map(([field, label, choices]) => (
        <div className="grid gap-2" key={field}>
          <Label htmlFor={id + field}>{label}</Label>
          <Select value={value[field]} onValueChange={(choice) => update({ [field]: choice })}>
            <SelectTrigger id={id + field} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {choices.map(([key, text]) => (
                <SelectItem key={key} value={key}>
                  {text}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ))}
      <div className="grid gap-2">
        <Label htmlFor={id + 'font'}>字号</Label>
        <Input
          id={id + 'font'}
          type="number"
          min={12}
          max={24}
          value={size}
          onChange={(e) => {
            setSize(e.target.value);
            const fontSize = e.target.valueAsNumber;
            if (Number.isInteger(fontSize) && fontSize >= 12 && fontSize <= 24)
              update({ fontSize });
          }}
          onBlur={() => setSize(String(value.fontSize))}
        />
      </div>
      <div className="flex items-center justify-between">
        <Label htmlFor={id + 'wide'}>宽版写作区</Label>
        <Switch
          id={id + 'wide'}
          checked={value.wide}
          onCheckedChange={(wide) => update({ wide })}
        />
      </div>
    </>
  );
}

function Shortcuts() {
  const keyName = shortcutLabel();
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      {groups.map(([title, items]) => (
        <section key={title}>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">{title}</h3>
          {items.map(([label, keys]) => (
            <div key={label} className="flex items-center justify-between gap-2 py-1 text-sm">
              {label}
              <span className="flex gap-1">
                {keys.map((key) => (
                  <kbd key={key} className="rounded border bg-muted px-1 text-xs">
                    {keyName(key)}
                  </kbd>
                ))}
              </span>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

export function MilkDialog({
  kind,
  initial,
  change,
  close,
}: {
  kind: 'options' | 'shortcuts';
  initial: Preferences;
  change: (next: Preferences) => void;
  close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className={
          kind === 'options'
            ? 'w-sm max-h-[85vh] overflow-y-auto'
            : 'w-2xl max-h-[85vh] overflow-y-auto'
        }
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{kind === 'options' ? '选项' : '快捷键'}</DialogTitle>
        </DialogHeader>
        {kind === 'options' ? <Options initial={initial} change={change} /> : <Shortcuts />}
      </DialogContent>
    </Dialog>
  );
}
