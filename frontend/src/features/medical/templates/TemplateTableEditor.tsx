import { Columns3, Rows3, Trash2 } from "lucide-react";
import type { TableBlock } from "../../../api/medicalTemplates";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";
import { limits } from "./templateLayout";
import type { TemplateDraftState } from "./useTemplateDraft";

export function TemplateTableEditor({ block, draft }: { block: TableBlock; draft: TemplateDraftState }) {
  const { t } = useI18n();
  const confirm = useCrmConfirm();
  const { headers, rows } = block;
  const removeRow = async (index: number) => {
    if (rows[index].some(cell => cell.trim()) && !await confirm(t("medical.editor.removeContent"))) return;
    draft.update({ ...block, rows: rows.filter((_, i) => i !== index) },
      { row: Math.min(index, rows.length - 2), col: 0 });
  };
  const removeColumn = async (index: number) => {
    if ((headers[index].trim() || rows.some(row => row[index].trim())) && !await confirm(t("medical.editor.removeContent"))) return;
    const except = (row: string[]) => row.filter((_, i) => i !== index);
    draft.update({ ...block, headers: except(headers), rows: rows.map(except) },
      { row: -1, col: Math.min(index, headers.length - 2) });
  };
  const addColumn = () => {
    const title = t("medical.editor.column", { index: headers.length + 1 });
    draft.update({ ...block, headers: [...headers, title], rows: rows.map(row => [...row, ""]) },
      { row: -1, col: headers.length });
  };
  const addRow = () => draft.update({ ...block, rows: [...rows, headers.map(() => "")] }, { row: rows.length, col: 0 });
  return <div className="min-w-0 space-y-2" data-testid="template-table-editor">
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="secondary" disabled={rows.length >= limits.rows} onClick={addRow}>
        <Rows3 size={16} aria-hidden />{t("medical.editor.addRow")}
      </Button>
      <Button type="button" size="sm" variant="secondary" disabled={headers.length >= limits.columns} onClick={addColumn}>
        <Columns3 size={16} aria-hidden />{t("medical.editor.addColumn")}
      </Button>
    </div>
    <div className="platforma-focus-ring max-h-[38dvh] scroll-pt-16 overflow-auto rounded-control border border-platforma-border"
      tabIndex={0} role="region" aria-label={t("medical.editor.table")}>
      <table className="w-full border-collapse text-left text-sm">
        <thead className="sticky top-0 z-10 bg-surface-muted"><tr>
          {headers.map((_, col) => <th key={col} scope="col" className="min-w-36 p-1.5 font-semibold">
            <div className="flex items-center gap-1">
              <Input className="min-h-9 px-2" aria-label={t("medical.editor.header", { index: col + 1 })}
                maxLength={limits.header} {...draft.bind({ row: -1, col })} />
              <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0" disabled={headers.length <= 1}
                aria-label={t("medical.editor.removeCol", { index: col + 1 })} title={t("medical.editor.removeCol", { index: col + 1 })}
                onClick={() => void removeColumn(col)}><Trash2 size={15} aria-hidden /></Button>
            </div>
          </th>)}
          <th scope="col" className="w-10"><span className="sr-only">{t("medical.editor.table")}</span></th>
        </tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index} className="border-t border-platforma-border">
          {row.map((_, col) => <td key={col} className="min-w-36 p-1.5 align-top">
            <Textarea className="min-h-14! px-2! py-1.5! leading-5!" rows={2} maxLength={limits.cell}
              aria-label={t("medical.editor.cell", { row: index + 1, col: col + 1 })}
              {...draft.bind({ row: index, col })} />
          </td>)}
          <td className="px-1"><Button type="button" variant="ghost" size="icon" disabled={rows.length <= 1}
            aria-label={t("medical.editor.removeRow", { index: index + 1 })} title={t("medical.editor.removeRow", { index: index + 1 })}
            onClick={() => void removeRow(index)}><Trash2 size={16} aria-hidden /></Button></td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="text-xs text-platforma-subtle">{t("medical.editor.variablesHint")}</p>
  </div>;
}
