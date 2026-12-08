import { normalizeFormyName } from "./navigationCommand";

export type PageGuideCommand = { kind: "overview" } | { kind: "diagnosis" } | { kind: "locate"; label: string };
export type PageGuideTarget = { element: HTMLElement; label: string; issue?: string; required?: boolean };
export type PageGuide = {
  kind: "overview" | "errors" | "blocked" | "noErrors" | "found" | "choices" | "missing" | "unavailable";
  title: string;
  targets: PageGuideTarget[];
  notice?: string;
};

const modalSelector = '[role="dialog"][aria-modal="true"]';
const fieldSelector = 'input:not([type="hidden"], [type="password"]), textarea, select, [role="combobox"]';
const controlSelector = 'button, a[href], [role="tab"], [role="heading"], h1, h2, h3, [data-formy-guide-label]';
const excluded = '.formy-dock, [data-testid="voice-panel-content"], [data-formy-guide-ignore], [hidden], [inert], [aria-hidden="true"]';

function clean(value: string | null | undefined, max = 100) {
  return value?.replace(/\s+/gu, " ").trim().slice(0, max) ?? "";
}

function visible(element: HTMLElement) {
  return element.isConnected && !element.closest(excluded) && element.getClientRects().length > 0
    && getComputedStyle(element).visibility === "visible";
}

export function currentGuideDialog() {
  return Array.from(document.querySelectorAll<HTMLElement>(modalSelector)).filter(visible).at(-1);
}

function guideRoots() {
  const dialog = currentGuideDialog();
  if (dialog) return [dialog];
  const workspace = document.querySelector<HTMLElement>("[data-workspace-content]");
  const header = document.querySelector<HTMLElement>("[data-app-header]");
  return workspace ? [workspace, ...(header ? [header] : [])] : [];
}

function labelledBy(element: HTMLElement) {
  return element.getAttribute("aria-labelledby")?.split(/\s+/u).find(Boolean);
}

function labelFor(element: HTMLElement, field: boolean) {
  const explicit = element.getAttribute("data-formy-guide-label");
  if (explicit) return clean(explicit);
  if (field) {
    const labelId = labelledBy(element);
    const nativeLabel = "labels" in element ? (element as HTMLInputElement).labels?.[0] : element.closest("label");
    return clean((labelId && document.getElementById(labelId)?.textContent)
      || nativeLabel?.firstElementChild?.textContent || element.getAttribute("aria-label") || element.getAttribute("placeholder"));
  }
  return clean(element.getAttribute("aria-label") || element.textContent);
}

function fieldIssue(element: HTMLElement) {
  if (element.matches(":disabled, [aria-disabled='true'], [readonly]")) return {};
  const references = [element.getAttribute("aria-errormessage"), element.getAttribute("aria-describedby")].join(" ").split(/\s+/u);
  const error = references.map(id => document.getElementById(id)).find(node =>
    node && visible(node) && node.matches('[role="alert"], [data-formy-field-error]'));
  const native = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
    ? element : undefined;
  if (error) return { issue: clean(error.textContent, 180) };
  if (native?.validity.valueMissing) return { required: true };
  if (native && !native.validity.valid) return { issue: clean(native.validationMessage, 180) };
  if (element.getAttribute("aria-invalid") === "true") return { required: element.getAttribute("aria-required") === "true", issue: "" };
  return {};
}

export function pageGuideCommand(message: string): PageGuideCommand | undefined {
  const text = normalizeFormyName(message).replace(/[.!?…]+$/u, "");
  const question = text.replace(/^в чем проблема[?.!]+\s*|^подскажи(?:те)?[,\s]+/u, "");
  if (/^(?:почему(?:[,\s]+допустим)?[,\s]+(?:(?:я )?не могу сохранить(?: .+)?|не (?:получается|удается) сохранить(?: .+)?|не сохраняется.*|не (?:работает|активна) кнопка сохранить)|(?:что|в чем) (?:здесь |тут )?мешает сохранению|в чем проблема(?: на (?:этой|текущей) странице)?|why (?:can.t i|can i not) save|неге сақтай алмаймын)$/u.test(question)) {
    return { kind: "diagnosis" };
  }
  if (/^(?:что (?:на (?:этой|текущей) странице|на экране)|(?:посмотри|проверь|опиши) (?:эту|текущую) страницу|обзор текущей страницы|помощь по текущей странице|show (?:this|the current) page|осы бетті көрсет(?:іңіз)?)$/u.test(text)) {
    return { kind: "overview" };
  }
  const field = /^(?:(?:подсвети(?:те)?|укажи(?:те)?)(?: (?:поле|кнопку|пункт|вкладку|раздел))?|(?:покажи(?:те)?|где(?: находится)?) (?:поле|кнопка|кнопку|пункт|вкладка|вкладку|раздел)|(?:highlight|show me) (?:the )?(?:field|button|tab|section)) (.+)$/u.exec(text);
  if (!field) return undefined;
  const label = field[1].replace(/^["«]|["»]$/gu, "");
  return label ? { kind: "locate", label } : undefined;
}

export function isCurrentGuideTarget(element: HTMLElement) {
  return visible(element) && guideRoots().some(root => root.contains(element));
}

export function inspectFormyPage(command: PageGuideCommand, pageTitle: string): PageGuide {
  const roots = guideRoots();
  if (!roots.length) return { kind: "unavailable", title: pageTitle, targets: [] };
  const modalTitle = roots[0].matches(modalSelector) ? roots[0].getAttribute("aria-labelledby") : null;
  const title = clean((modalTitle && document.getElementById(modalTitle)?.textContent) || pageTitle);
  const scan = (selector: string, field: boolean) => roots.flatMap(root => Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter(visible).map(element => ({ element, label: labelFor(element, field), ...(field ? fieldIssue(element) : {}) })))
    .filter(item => item.label);
  const fields = scan(fieldSelector, true);
  const controls = scan(controlSelector, false).filter(item => !item.element.matches(fieldSelector));
  if (command.kind === "diagnosis") {
    const errors = fields.filter(item => item.issue !== undefined || item.required);
    if (errors.length) return { kind: "errors", title, targets: errors.slice(0, 6) };
    const blocked = controls.find(({ element, label }) => element.matches(":disabled, [aria-disabled='true']")
      && /^(?:сохранить|save|сақтау)(?: |$)/iu.test(label));
    const alerts = roots[0].querySelectorAll<HTMLElement>(
      'form [role="alert"], [role="dialog"][aria-modal="true"] [role="alert"], [data-formy-page-error]');
    const notice = Array.from(alerts).find(visible);
    if (notice) return { kind: "errors", title, targets: [], notice: clean(notice.textContent, 180) };
    return { kind: blocked ? "blocked" : "noErrors", title, targets: blocked ? [blocked] : [] };
  }
  if (command.kind === "overview") {
    const distinct = new Map<string, PageGuideTarget>();
    for (const item of [...fields, ...controls]) if (!distinct.has(item.label)) distinct.set(item.label, item);
    return { kind: "overview", title, targets: [...distinct.values()].slice(0, 6) };
  }
  const all = [...fields, ...controls];
  const matching = (item: PageGuideTarget) => normalizeFormyName(item.label);
  const exact = all.filter(item => matching(item) === command.label);
  const targets = exact.length ? exact : all.filter(item => matching(item).includes(command.label));
  return { kind: targets.length === 1 ? "found" : targets.length ? "choices" : "missing", title, targets: targets.slice(0, 6) };
}
