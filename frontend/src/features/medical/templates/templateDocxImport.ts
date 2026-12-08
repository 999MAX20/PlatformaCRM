import { strFromU8, unzipSync } from "fflate";

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const maxBytes = 4 * 1024 * 1024;
const maxText = 131072;

export type ImportedLine = { text: string; label?: string; value?: string };
const normalize = (label: string) => label.toLowerCase().replace(/ё/g, "е").replace(/[.\s]+/g, " ").trim();

export function parseTemplateDocx(bytes: Uint8Array): ImportedLine[] {
  if (!bytes.length || bytes.length > maxBytes) throw new Error("docx-size");
  const xml = unzipSync(bytes, { filter: entry => entry.name === "word/document.xml" &&
    entry.originalSize > 0 && entry.originalSize <= maxBytes })["word/document.xml"];
  if (!xml || xml.length > maxBytes) throw new Error("docx-format");
  const document = new DOMParser().parseFromString(strFromU8(xml), "application/xml");
  const body = document.getElementsByTagNameNS(word, "body")[0];
  if (!body || document.getElementsByTagName("parsererror").length) throw new Error("docx-xml");
  const paragraphText = (paragraph: Element) => [...paragraph.getElementsByTagNameNS(word, "*")].map(node => {
      if (node.localName === "t") return node.textContent;
      if (node.localName === "tab") return "\t";
      if (node.localName === "br") return "\n";
      return "";
    }).join("");
  const lines = [...body.children].flatMap(element => {
    if (element.namespaceURI !== word) return [];
    if (element.localName === "p") return [paragraphText(element)];
    if (element.localName !== "tbl") return [];
    return [...element.children].filter(row => row.localName === "tr").map(row =>
      [...row.children].filter(cell => cell.localName === "tc").map(cell => [...cell.getElementsByTagNameNS(word, "p")].map(paragraphText).join("\n")).join("\t"));
  });
  const text = lines.join("\n");
  if (!text.trim() || text.length > maxText || lines.length > 1000) throw new Error("docx-text");
  return lines.map(line => {
    const split = /^([^:\t\n]{1,100})[:\t][ \t]*(.*)$/s.exec(line);
    return split ? { text: line, label: split[1].trim(), value: split[2] } : { text: line };
  });
}

const aliases: Record<string, string> = {
  "фио": "patient.full_name", "ф и о пациента": "patient.full_name", "фамилия имя отчество": "patient.full_name",
  "адрес пациента": "patient.address", "иин пациента": "patient.iin", "диагноз": "clinical.diagnosis",
  "осмотр": "clinical.examination", "выполненное лечение": "clinical.procedures", "план лечения": "clinical.plan",
};

export function suggestTemplateField(label: string, fields: { value: string; label: string }[]) {
  const key = normalize(label);
  const alias = aliases[key];
  if (alias && fields.some(field => field.value === alias)) return alias;
  const matches = fields.filter(field => normalize(field.label) === key);
  return matches.length === 1 ? matches[0].value : "";
}

export function bindTemplateFields(lines: ImportedLine[], bindings: Record<number, string>) {
  const text = lines.map((line, index) => line.label && bindings[index] ?
    `${line.label}: {{${bindings[index]}}}` : line.text).join("\n");
  if (text.length > maxText) throw new Error("template-size");
  return text;
}
