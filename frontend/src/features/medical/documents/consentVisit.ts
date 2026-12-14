import type { DocumentPreview } from "../../../api/medicalDocuments";

type VisitInput = { block: number; label: string; start: number; end: number };

// Use only literal writing lines in a clinic-approved consent. Neither patient
// values nor decision/signature lines can introduce a new control.
export function consentInputs(preview: DocumentPreview): VisitInput[] {
  const { library_source: origin, layout } = preview.template;
  const rendered = preview.document_layout;
  if (!origin?.code.endsWith("_consent") || origin.revision !== 2 || !layout || !rendered) return [];
  const text = preview.document_text;
  return layout.blocks.flatMap((source, block) => {
    const shown = rendered.blocks[block];
    if (source.kind !== "section" || !/^_{32}$/.test(source.text) ||
        shown?.kind !== "section" || shown.title.length !== 1 || shown.text.length !== 1 ||
        shown.text[0] !== source.text || shown.title[0] !== source.title) return [];
    // A customized template may also have tables, reordered sections and multiline
    // plan values. Match a complete, unique paragraph and keep offsets in the original.
    const prefix = (block === 0 ? "" : "\n\n") + source.title + "\n";
    const marker = prefix + source.text + (block === layout.blocks.length - 1 ? "" : "\n\n");
    const index = text.indexOf(marker);
    if (index < 0 || text.lastIndexOf(marker) !== index) return [];
    const start = index + prefix.length;
    return [{ block, label: source.title, start, end: start + source.text.length }];
  }).sort((a, b) => a.start - b.start);
}

export function fillConsent(preview: DocumentPreview, inputs: VisitInput[], answers: Record<number, string>) {
  const layout = preview.document_layout;
  if (!layout || !inputs.length) return { text: preview.document_text, layout };
  const blocks = [...layout.blocks];
  let text = "", cursor = 0;
  for (const { block, start, end } of inputs) {
    const value = answers[block]?.trim();
    const original = blocks[block];
    if (!value || original.kind !== "section") continue;
    blocks[block] = { ...original, text: [value] };
    text += preview.document_text.slice(cursor, start) + value;
    cursor = end;
  }
  return { text: text + preview.document_text.slice(cursor), layout: { ...layout, blocks } };
}
