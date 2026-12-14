import type { DocumentLayoutData } from "../../../api/medicalDocuments";
import { useI18n } from "../../../lib/i18n";
import { TemplateGrid } from "../templates/TemplateGrid";
import { styleClasses } from "../templates/templateLayout";

function filled(runs: string[]) {
  return runs.map((value, index) => index % 2 ? <span key={index} className="text-brand-700">{value}</span> : value);
}

export function DocumentLayout({ layout }: { layout: DocumentLayoutData }) {
  const { t } = useI18n();
  return <div lang={layout.language || undefined} data-testid="document-layout" className="space-y-4 text-sm leading-6 [overflow-wrap:anywhere]">
    {layout.blocks.map((block, index) => {
      if (block.kind === "table" || block.kind === "plan") {
        const headers = block.headers?.map(filled) ?? [t("medical.editor.step"), t("medical.editor.teeth"), t("medical.editor.description")];
        return <TemplateGrid key={index} index={index} headers={headers} plan={block.kind === "plan"} rows={block.rows.map(row => row.map(filled))} />;
      }
      return <div key={index} className={"whitespace-pre-wrap " + styleClasses(block.style)}>
        {block.kind === "section" && <h4 className="font-semibold">{filled(block.title)}</h4>}
        <p>{filled(block.text)}</p>
      </div>;
    })}
  </div>;
}
