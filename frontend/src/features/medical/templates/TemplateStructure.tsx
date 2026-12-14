import { useEffect, useRef } from "react";
import { AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowUp, Bold, ClipboardList, Copy,
  Heading2, Italic, Redo2, Table2, Trash2, Type, Underline, Undo2, type LucideIcon } from "lucide-react";
import type { TemplateBlock, TextBlock } from "../../../api/medicalTemplates";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";
import { cn } from "../../../lib/cn";
import { documentFieldLabel, TemplateFields, type useTemplateFields } from "./TemplateFields";
import { limits, plain, planField, styleClasses } from "./templateLayout";
import { TemplateTableEditor } from "./TemplateTableEditor";
import type { TemplateDraftState } from "./useTemplateDraft";

type Kind = TemplateBlock["kind"];
const icons = { text: Type, section: Heading2, table: Table2, plan: ClipboardList };

function Action({ name, icon: Icon, onClick, pressed, disabled = false }: {
  name: string; icon: LucideIcon; onClick?: () => void; pressed?: boolean; disabled?: boolean;
}) {
  const { t } = useI18n();
  const label = t(`medical.editor.${name}`);
  return <Button type="button" size="icon" variant="ghost" className={cn("h-9 w-9 shrink-0 disabled:ring-0",
    pressed && "bg-surface-muted text-brand-700 ring-1 ring-inset ring-brand-500")}
    title={label} aria-label={label} aria-pressed={pressed} disabled={disabled || !onClick} onClick={onClick}>
    <Icon size={16} aria-hidden />
  </Button>;
}

export function TemplateOutline({ draft, hasPlan }: { draft: TemplateDraftState; hasPlan: boolean }) {
  const { t } = useI18n();
  const { blocks } = draft.layout;
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const item = selected.current, list = item?.parentElement;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop || item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop;
  }, [draft.active]);
  function add(kind: Kind) {
    if (kind === "section") draft.append({ kind, title: t("medical.editor.newSection"), text: "" });
    else if (kind === "table") draft.append({ kind, headers: [1, 2].map(index => t("medical.editor.column", { index })),
      rows: [["", ""], ["", ""]] });
    else if (kind === "plan") draft.append({ kind });
    else draft.append({ kind, text: "" });
  }
  function name(block: TemplateBlock) {
    if (block.kind === "section") return block.title || t("medical.editor.section");
    if (block.kind === "table") return block.headers.join(" / ");
    if (block.kind === "plan") return t("medical.editor.plan");
    const line = block.text.trim().split("\n")[0];
    return line.replace(/\{\{([^{}]{1,128})\}\}/g, (_, code: string) => {
      const label = documentFieldLabel(code.trim(), t) ?? code;
      return line.includes(label) ? "" : label;
    }).trim() || t("medical.editor.text");
  }
  return <section className="min-w-0 space-y-3" aria-label={t("medical.editor.blocks")} data-testid="template-outline">
    <div className="flex min-h-9 items-center justify-between">
      <h3 className="text-sm font-semibold">{t("medical.editor.blocks")}</h3>
      <div className="flex gap-1">
        <Action name="undo" icon={Undo2} onClick={draft.undo} />
        <Action name="redo" icon={Redo2} onClick={draft.redo} />
      </div>
    </div>
    <div role="group" aria-label={t("medical.editor.blocks")} className="relative max-h-36 space-y-1 overflow-y-auto p-1 lg:max-h-[clamp(10rem,28dvh,24rem)]">
      {blocks.map((block, index) => {
        const Icon = icons[block.kind];
        const active = draft.active === index;
        const label = name(block).slice(0, 120);
        return <Button type="button" key={index} size="sm" ref={active ? selected : undefined}
          variant="ghost" aria-pressed={active} title={label} onClick={() => draft.select(index)}
          className={cn("w-full justify-start px-2 text-left", active && "bg-surface-muted text-brand-700 ring-1 ring-inset ring-brand-500")}>
          <Icon size={15} aria-hidden className="shrink-0" /><span className="truncate">{label}</span>
        </Button>;
      })}
    </div>
    <div className="border-t border-platforma-border pt-3">
      <p className="mb-2 text-sm font-semibold">{t("medical.editor.add")}</p>
      <div role="group" aria-label={t("medical.editor.add")} className="flex flex-wrap gap-1 sm:grid sm:grid-cols-2 lg:grid-cols-1">
        {(["text", "section", "table", "plan"] as const).map(kind => {
          const Icon = icons[kind];
          return <Button type="button" size="sm" className="justify-start px-2 text-left" variant="ghost"
            disabled={blocks.length >= limits.blocks || (kind === "plan" && !hasPlan)}
            key={kind} onClick={() => add(kind)}><Icon size={16} className="shrink-0 text-brand-700" aria-hidden />{t(`medical.editor.${kind}`)}</Button>;
        })}
      </div>
      {blocks.length >= limits.blocks && <p className="text-sm text-platforma-subtle">{t("medical.editor.blockLimit")}</p>}
    </div>
  </section>;
}

function Format({ block, draft }: { block: TextBlock; draft: TemplateDraftState }) {
  const { t } = useI18n();
  const value = block.style ?? plain;
  const change = (style: typeof plain) => {
    const { style: _previous, ...data } = block;
    draft.update(style.bold || style.italic || style.underline || style.align !== "left" ? { ...data, style } : data);
  };
  return <div role="group" aria-label={t("medical.editor.format")} className="flex flex-wrap items-center gap-1 border-y border-platforma-border py-1">
    {([["bold", Bold], ["italic", Italic], ["underline", Underline]] as const).map(([name, Icon]) =>
      <Action key={name} name={name} icon={Icon} pressed={value[name]} onClick={() => change({ ...value, [name]: !value[name] })} />)}
    <span aria-hidden className="mx-1 h-5 border-l border-platforma-border" />
    {([["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]] as const).map(([align, Icon]) =>
      <Action key={align} name={align} icon={Icon} pressed={align === value.align} onClick={() => change({ ...value, align })} />)}
  </div>;
}

export function TemplateBlockEditor({ draft, catalog }: { draft: TemplateDraftState; catalog: ReturnType<typeof useTemplateFields> }) {
  const { t } = useI18n();
  const confirm = useCrmConfirm();
  const { selected: block, active, layout: { blocks } } = draft;
  return <div ref={draft.root} tabIndex={-1} className="min-w-0 space-y-3 outline-none [&_[data-position]]:scroll-mb-16" data-testid="template-block-editor">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{t("medical.editor.goTo", { index: active + 1 })}</h3>
      <div className="flex gap-1">
        <Action name="up" icon={ArrowUp} disabled={!active} onClick={() => draft.move(active - 1)} />
        <Action name="down" icon={ArrowDown} disabled={active === blocks.length - 1} onClick={() => draft.move(active + 1)} />
        <Action name="copy" icon={Copy} disabled={blocks.length >= limits.blocks} onClick={() => draft.append(block)} />
        <Action name="remove" icon={Trash2} onClick={async () => {
          if (await confirm(t("medical.editor.confirmBlock"))) draft.remove();
        }} />
      </div>
    </div>
    {(block.kind !== "plan" || !catalog.fields?.includes(planField)) &&
      <TemplateFields catalog={catalog} onInsert={draft.insert} disabled={block.kind === "plan"} />}
    {draft.error && <p role="alert" className="text-sm text-platforma-danger">{t(draft.error)}</p>}
    {block.kind === "table" ? <TemplateTableEditor block={block} draft={draft} /> : block.kind === "plan" ?
      <div className="space-y-2 text-sm">
        <p className="font-semibold">{t("medical.editor.plan")}</p>
        <p className="text-platforma-subtle">{t("medical.editor.planHelp")}</p>
        <p className="break-words text-brand-700">{"{{clinical.plan_steps}}"}</p>
      </div> : <>
        <Format draft={draft} block={block} />
        {block.kind === "section" && <Input label={t("medical.editor.sectionTitle")} maxLength={255} {...draft.bind("title")} />}
        <Textarea label={t("medical.templates.text")} aria-label={t("medical.templates.text")} rows={block.kind === "section" ? 6 : 9}
          placeholder={t("medical.editor.placeholder")} className={styleClasses(block.style)}
          maxLength={limits.text} {...draft.bind("text")} />
      </>}
  </div>;
}
