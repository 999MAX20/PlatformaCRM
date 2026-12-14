import { useLayoutEffect, useRef, useState, type SyntheticEvent } from "react";
import type { TemplateBlock, TemplateLayout } from "../../../api/medicalTemplates";
import { initialPosition, limits, positionName, project, valueAt, withValue, type Position } from "./templateLayout";

type State = { layout: TemplateLayout; active: number };
type Caret = { position: Position; start: number; end: number };
type DraftInput = HTMLTextAreaElement | HTMLInputElement;
const historyDepth = 30;

function atEnd(block: TemplateBlock, position = initialPosition(block)): Caret {
  const end = valueAt(block, position).length;
  return { position, start: end, end };
}

export function useTemplateDraft(layout: TemplateLayout) {
  const [current, setCurrent] = useState<State>({ layout, active: 0 });
  const [past, setPast] = useState<State[]>([]);
  const [future, setFuture] = useState<State[]>([]);
  const [error, setError] = useState("");
  const { blocks } = current.layout;
  const { active } = current;
  const selected = blocks[active];
  const root = useRef<HTMLDivElement>(null);
  const caret = useRef<Caret>(atEnd(selected));
  const pending = useRef<Caret | null>(null);
  const lastInput = useRef<{ field: string; time: number } | null>(null);
  useLayoutEffect(() => {
    const restore = pending.current;
    if (!restore) return;
    pending.current = null;
    const target = root.current?.querySelector<DraftInput>(`[data-position="${positionName(restore.position)}"]`);
    if (target) {
      target.focus({ preventScroll: true });
      target.setSelectionRange(restore.start, restore.end);
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else root.current?.focus();
    caret.current = restore;
  }, [current]);

  function show(next: State, selection?: Caret, focus = true) {
    caret.current = selection ?? atEnd(next.layout.blocks[next.active]);
    pending.current = focus ? caret.current : null;
    lastInput.current = null;
    setCurrent(next);
    setError("");
  }
  function replace(next: TemplateBlock[], index: number, selection?: Caret, focus = true, typing?: string) {
    const then = lastInput.current;
    const now = Date.now();
    if (!typing || !then || then.field !== typing || now - then.time > 900) {
      setPast(list => [...list.slice(1 - historyDepth), current]);
    }
    setFuture([]);
    show({ layout: { schema: 1, blocks: next }, active: index }, selection, focus);
    if (typing) lastInput.current = { field: typing, time: now };
  }
  function load(next: TemplateLayout) {
    setPast([]); setFuture([]);
    show({ layout: next, active: 0 }, undefined, false);
  }
  function update(block: TemplateBlock, focus?: Position) {
    replace(blocks.map((item, i) => i === active ? block : item), active,
      focus ? atEnd(block, focus) : caret.current, !!focus);
  }
  function bind(position: Position) {
    const track = (event: SyntheticEvent<DraftInput>) => {
      const input = event.currentTarget;
      caret.current = { position, start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 };
    };
    return {
      "data-position": positionName(position), value: valueAt(selected, position),
      onSelect: track, onFocus: track,
      onChange: (event: SyntheticEvent<DraftInput>) => {
        track(event);
        const block = withValue(selected, position, event.currentTarget.value);
        replace(blocks.map((item, i) => i === active ? block : item), active, caret.current, false, positionName(position));
      },
    };
  }
  function insert(code: string) {
    if (selected.kind === "plan") return;
    const { position, start, end } = caret.current;
    const token = "{{" + code + "}}";
    const input = valueAt(selected, position);
    const next = input.slice(0, start) + token + input.slice(end);
    const max = position === "title" ? 255 : position === "text" ? limits.text : position.row < 0 ? limits.header : limits.cell;
    if (next.length > max) { setError(max === limits.text ? "medical.fields.tooLong" : "medical.editor.insertLimit"); return; }
    const block = withValue(selected, position, next);
    const changed = blocks.map((item, i) => i === active ? block : item);
    if (project({ schema: 1, blocks: changed }).length > limits.text) { setError("medical.fields.tooLong"); return; }
    const index = start + token.length;
    replace(changed, active, { position, start: index, end: index });
  }
  function append(block: TemplateBlock) {
    if (blocks.length >= limits.blocks) return;
    const empty = blocks.length === 1 && selected.kind === "text" && !selected.text;
    const next = empty ? [block] : [...blocks.slice(0, active + 1), block, ...blocks.slice(active + 1)];
    const position = block.kind === "section" ? "title" : undefined;
    const selection = atEnd(block, position);
    replace(next, empty ? 0 : active + 1, { ...selection, start: 0 });
  }
  function move(to: number) {
    if (to < 0 || to >= blocks.length) return;
    const next = [...blocks];
    next.splice(active, 1);
    next.splice(to, 0, selected);
    replace(next, to, caret.current, false);
  }
  return {
    ...current, selected, root, error, bind, load, update, insert, append, move,
    select: (index: number, position?: Position) => show({ ...current, active: index }, atEnd(blocks[index], position)),
    remove: () => {
      const next = blocks.filter((_, i) => i !== active);
      replace(next.length ? next : [{ kind: "text", text: "" }], Math.max(0, active - 1));
    },
    undo: past.length ? () => {
      setPast(past.slice(0, -1)); setFuture([current, ...future]); show(past[past.length - 1], undefined, false);
    } : undefined,
    redo: future.length ? () => {
      setFuture(future.slice(1)); setPast([...past, current]); show(future[0], undefined, false);
    } : undefined,
  };
}

export type TemplateDraftState = ReturnType<typeof useTemplateDraft>;
