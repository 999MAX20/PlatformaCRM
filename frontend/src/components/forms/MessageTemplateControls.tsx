import type { ReactNode, RefObject } from "react";

import { useI18n } from "../../lib/i18n";
import { Button } from "../ui/Button";

export function MessageTemplateVariables({ names, textarea, text, onChange, inline = false }: {
  names: readonly string[];
  textarea: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onChange: (value: string) => void;
  inline?: boolean;
}) {
  const { t } = useI18n();

  function insert(name: string) {
    const field = textarea.current;
    if (!field || field.readOnly || field.disabled) return;
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const token = "{" + name + "}";
    const next = text.slice(0, start) + token + text.slice(end);
    if (field.maxLength >= 0 && next.length > field.maxLength) return;
    onChange(next);
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return <div className={inline ? "flex flex-wrap items-center gap-x-3 gap-y-2" : undefined}>
    <p className={`text-xs text-platforma-subtle ${inline ? "" : "mb-2"}`}>{t("settings.redesign.insertVariable")}</p>
    <div className="flex flex-wrap gap-2">
      {names.map((name) => <Button key={name} variant="secondary" size="sm" type="button"
        onClick={() => insert(name)}>{t(`settings.redesign.variable.${name}`)}</Button>)}
    </div>
  </div>;
}

export function MessageTemplatePreviewText({ children, testId }: { children: ReactNode; testId?: string }) {
  return <p data-testid={testId} className="whitespace-pre-wrap break-words rounded-card bg-surface-muted p-4 text-sm leading-6">
    {children}
  </p>;
}
