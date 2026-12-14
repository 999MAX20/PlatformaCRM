import type { TemplateBlock, TemplateLayout, TemplateTextStyle } from "../../../api/medicalTemplates";

// Same limits and separators as apps.medical.template_layout. Plain text remains the clinical contract.
export const limits = { blocks: 64, columns: 6, rows: 40, cells: 600, header: 128, cell: 2048, text: 131072 };
export const plain: TemplateTextStyle = { bold: false, italic: false, underline: false, align: "left" };
export const planField = "clinical.plan_steps";

export function textLayout(text: string): TemplateLayout {
  return { schema: 1, blocks: [{ kind: "text", text }] };
}

export function projectBlock(block: TemplateBlock) {
  switch (block.kind) {
    case "text": return block.text;
    case "section": return block.title + "\n" + block.text;
    case "table": return [block.headers, ...block.rows].map(row => row.join(" | ")).join("\n");
    case "plan": return "{{clinical.plan_steps}}";
  }
}

export function project(layout: TemplateLayout) {
  return layout.blocks.map(projectBlock).join("\n\n");
}

// The encrypted snapshot sorts object keys. Object order is not an edit, row and block order are.
export function sameLayout(left: TemplateLayout, right: TemplateLayout) {
  return left.blocks.length === right.blocks.length && left.blocks.every((block, i) => {
    const other = right.blocks[i];
    if (block === other) return true;
    if (block.kind !== other.kind) return false;
    if (block.kind === "table" && other.kind === "table") {
      return JSON.stringify([block.headers, block.rows]) === JSON.stringify([other.headers, other.rows]);
    }
    if ("text" in block && "text" in other) {
      return projectBlock(block) === projectBlock(other) && styleClasses(block.style) === styleClasses(other.style);
    }
    return block.kind === "plan";
  });
}

export function styleClasses(style = plain) {
  // The application font has no italic face. Allow slant only on blocks that request it.
  return [style.bold && "font-bold", style.italic && "italic [font-synthesis:style]", style.underline && "underline",
    style.align === "center" ? "text-center" : style.align === "right" ? "text-right" : "text-left"].filter(Boolean).join(" ");
}

export type LayoutIssue = { block: number; key: string; field?: string; position?: Position };
const markers = () => /\{\{([^{}]{1,128})\}\}|\{\{|\}\}/g;

export function fieldCodes(text: string) {
  return Array.from(new Set(Array.from(text.matchAll(markers()), match => match[1]?.trim() ?? "")));
}

export function inspectLayout(layout: TemplateLayout, fields: string[] | null): LayoutIssue | null {
  const allowed = new Set(fields);
  let size = 0, cells = 0;
  for (const [block, entry] of layout.blocks.entries()) {
    const literal = projectBlock(entry);
    size += literal.length + (block ? 2 : 0);
    if (size > limits.text) return { block, key: "medical.fields.tooLong" };
    if (entry.kind === "section" && !entry.title.trim()) return { block, position: "title", key: "medical.editor.needTitle" };
    if (entry.kind === "text" && !entry.text.trim() && layout.blocks.length > 1) return { block, key: "medical.editor.emptyBlock" };
    if (entry.kind === "table") {
      cells += entry.headers.length * (entry.rows.length + 1);
      if (cells > limits.cells) return { block, key: "medical.editor.cellLimit" };
      const col = entry.headers.findIndex(header => !header.trim());
      if (col >= 0) return { block, position: { row: -1, col }, key: "medical.editor.needHeader" };
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u.test(literal)) return { block, key: "medical.editor.invalidText" };
    const chunks = entry.kind === "table" ? [...entry.headers, ...entry.rows.flat()] :
      entry.kind === "section" ? [entry.title, entry.text] : [literal];
    for (const [index, chunk] of chunks.entries()) {
      const position: Position = entry.kind === "table"
        ? { row: Math.floor(index / entry.headers.length) - 1, col: index % entry.headers.length }
        : entry.kind === "section" && !index ? "title" : "text";
      for (const code of fieldCodes(chunk)) {
        if (!code) return { block, position, key: "medical.editor.incomplete" };
        if (fields && !allowed.has(code)) return { block, position, key: "medical.editor.unknown", field: code };
      }
    }
  }
  return null;
}

export type Position = "text" | "title" | { row: number; col: number };

export function valueAt(block: TemplateBlock, at: Position): string {
  if (block.kind === "table" && typeof at !== "string") {
    return (at.row < 0 ? block.headers : block.rows[at.row])?.[at.col] ?? "";
  }
  if (block.kind === "section" && at === "title") return block.title;
  return "text" in block ? block.text : "";
}

export function withValue(block: TemplateBlock, at: Position, value: string): TemplateBlock {
  if (block.kind === "table" && typeof at !== "string") {
    const change = (row: string[]) => row.map((item, i) => i === at.col ? value : item);
    return at.row < 0 ? { ...block, headers: change(block.headers) } :
      { ...block, rows: block.rows.map((row, i) => i === at.row ? change(row) : row) };
  }
  if (block.kind === "section" && at === "title") return { ...block, title: value };
  return "text" in block ? { ...block, text: value } : block;
}

export function positionName(at: Position) {
  return typeof at === "string" ? at : `cell-${at.row}-${at.col}`;
}

export function initialPosition(block: TemplateBlock): Position {
  return block.kind === "table" ? { row: 0, col: 0 } : "text";
}
