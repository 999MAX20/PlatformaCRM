import type { ReactNode } from "react";

export function TemplateGrid({ headers, rows, index, plan = false }: { index: number; headers: ReactNode[]; rows: ReactNode[][]; plan?: boolean }) {
  return <table data-template-block={index} className="w-full table-fixed border-collapse text-left text-[13px] leading-5">
    {plan && <colgroup><col className="w-[22%] sm:w-[17%]" /><col className="w-[24%]" /><col /></colgroup>}
    <thead><tr>{headers.map((header, index) => <th key={index} scope="col"
      className="whitespace-pre-wrap border border-platforma-control bg-surface-muted p-2 align-top font-semibold">{header}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, column) =>
      <td className="whitespace-pre-wrap border border-platforma-control p-2 align-top" key={column}>{cell}</td>)}</tr>)}</tbody>
  </table>;
}
