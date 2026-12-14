import { useState } from "react";
import { Eye } from "lucide-react";
import type { TemplateVersion } from "../../../api/medicalTemplates";
import { Button } from "../../../components/ui/Button";
import { useI18n } from "../../../lib/i18n";
import { TemplateSheet } from "./TemplateSheet";

type Body = Pick<TemplateVersion, "template" | "layout" | "metadata" | "library_source">;

export function TemplateVersionBody({ version }: { version: Body }) {
  const { t, language } = useI18n();
  const [preview, setPreview] = useState(false);
  const { layout, template, metadata, library_source } = version;
  const single = layout?.blocks.length === 1 && layout.blocks[0].kind === "text" && !layout.blocks[0].style;
  return <div className="min-w-0 space-y-3">
    {layout && !single ? <TemplateSheet layout={layout} title={template.title} sourceCode={library_source?.code}
      locale={metadata?.language || language} initialMode="sourceMode" /> :
      <>
        <div className="whitespace-pre-wrap break-words text-sm">{template.text}</div>
        {layout && <Button type="button" size="sm" variant="secondary" aria-expanded={preview} onClick={() => setPreview(value => !value)}>
          <Eye size={16} aria-hidden />{t("medical.templateStarters.preview")}</Button>}
        {preview && layout && <TemplateSheet layout={layout} title={template.title} sourceCode={library_source?.code}
          locale={metadata?.language || language} initialMode={library_source?.code === "history_child" ? "child" : "adult"} />}
      </>}
  </div>;
}
