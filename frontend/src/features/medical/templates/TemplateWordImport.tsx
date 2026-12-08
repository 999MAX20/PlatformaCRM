import { useRef, useState } from "react";
import { medicalTemplatesApi } from "../../../api/medicalTemplates";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { documentFieldLabel } from "./TemplateFields";
import type { ImportedLine } from "./templateDocxImport";

type Choice = { value: string; label: string };
type Draft = { name: string; lines: ImportedLine[]; fields: Choice[]; bindings: Record<number, string> };

export function TemplateWordImport({ businessId, onApply }: {
  businessId: number;
  onApply: (title: string, text: string, fieldLabels: Record<string, string>) => boolean | Promise<boolean>;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<"file" | "fields" | null>(null);
  const [draft, setDraft] = useState<Draft>();

  async function read(file: File) {
    if (request.current) return;
    request.current = true;
    setLoading(true);
    setFailed(null);
    let stage: "file" | "fields" = "file";
    try {
      if (!file.name.toLowerCase().endsWith(".docx") || file.size > 4 * 1024 * 1024) throw new Error("docx-file");
      const { parseTemplateDocx, suggestTemplateField } = await import("./templateDocxImport");
      const lines = parseTemplateDocx(new Uint8Array(await file.arrayBuffer()));
      stage = "fields";
      const allowed = await medicalTemplatesApi.fields(businessId);
      const fields = allowed.fields.flatMap(value => {
        const label = documentFieldLabel(value, t);
        return label ? [{ value, label }] : [];
      });
      const bindings = Object.fromEntries(lines.flatMap((line, index) =>
        line.label ? [[index, suggestTemplateField(line.label, fields)]] : []));
      setDraft({ name: file.name.replace(/\.docx$/i, ""), lines, fields, bindings });
    } catch {
      setFailed(stage);
    } finally {
      request.current = false;
      setLoading(false);
    }
  }

  async function apply() {
    if (!draft) return;
    try {
      const { bindTemplateFields } = await import("./templateDocxImport");
      const text = bindTemplateFields(draft.lines, draft.bindings);
      if (await onApply(draft.name, text, Object.fromEntries(draft.fields.map(field => [field.value, field.label])))) {
        setDraft(undefined);
      }
    } catch {
      setFailed("file");
    }
  }

  return <>
    <input type="file" ref={input} hidden accept=".docx" onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (file) void read(file);
    }} />
    <Button type="button" variant="secondary" isLoading={loading} onClick={() => input.current?.click()}
      data-focus-return-id="medical-template-word-import">{t("medical.wordImport.open")}</Button>
    {!draft && failed && <ErrorState message={t(failed === "file" ? "medical.wordImport.invalid" : "medical.wordImport.fieldsError")} />}
    {draft && <Modal open title={t("medical.wordImport.review")} size="lg" closeOnBackdrop={false}
      onClose={() => { setFailed(null); setDraft(undefined); }} focusReturnId="medical-template-word-import"
      footer={<Button type="button" onClick={() => void apply()}>{t("medical.wordImport.apply")}</Button>}>
      <div className="space-y-3">
        <p className="break-words font-semibold">{draft.name}</p>
        <p className="text-sm text-platforma-subtle">{t("medical.wordImport.help")}</p>
        {draft.lines.map((line, index) => line.label ? <div key={index} className="grid gap-2 border-t border-platforma-border py-2 sm:grid-cols-2">
          <div className="min-w-0 break-words">
            <p className="font-semibold">{line.label}</p>
            <p className="whitespace-pre-wrap text-sm text-platforma-subtle">{line.value}</p>
          </div>
          <Select aria-label={line.label} value={draft.bindings[index] ?? ""}
            options={[{ value: "", label: t("medical.wordImport.keep") }, ...draft.fields]}
            onChange={event => setDraft({ ...draft, bindings: { ...draft.bindings, [index]: event.target.value } })} />
        </div> : line.text.trim() ? <p key={index} className="whitespace-pre-wrap break-words text-sm">{line.text}</p> : null)}
        {failed && <ErrorState message={t("medical.wordImport.invalid")} />}
      </div>
    </Modal>}
  </>;
}
