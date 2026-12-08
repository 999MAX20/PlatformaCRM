import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { calendarQuarter, type createCalendarDayLayout } from "./calendarDayLayout";

const mouseDragThreshold = 5;

export type SlotLimits = { first: number; last: number };
export type CalendarSelection = { start: number; end: number; lastEnd: number };
type Selection = SlotLimits & {
  room: number;
  anchor: number;
  minute: number;
  pointer?: { id: number; startY: number; dragging: boolean };
};

export function useCalendarSlotSelection(layout: ReturnType<typeof createCalendarDayLayout>) {
  const active = useRef<Selection | null>(null);
  const skipClick = useRef(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  function update(value: Selection | null) {
    active.current = value;
    setSelection(value);
  }
  function open(current: Selection, onOpen: (range: CalendarSelection) => void) {
    update(null);
    onOpen({
      start: Math.min(current.anchor, current.minute),
      end: Math.max(current.anchor, current.minute) + calendarQuarter,
      lastEnd: current.last + calendarQuarter,
    });
  }
  function props(room: number, minute: number, limits: SlotLimits, onOpen: (range: CalendarSelection) => void) {
    const seed = { room, anchor: minute, minute, ...limits };
    function move(event: PointerEvent<HTMLButtonElement>) {
      const current = active.current;
      const column = event.currentTarget.parentElement;
      if (!current || current.pointer?.id !== event.pointerId || !column) return;
      // Scroll and layout changes can move the grid under a stationary pointer.
      if (!current.pointer.dragging && Math.abs(event.clientY - current.pointer.startY) < mouseDragThreshold) return;
      const offset = event.clientY - column.getBoundingClientRect().top;
      if (layout.shiftRows.some(row => row.top <= offset && offset < row.top + row.height)) return;
      const picked = layout.start + calendarQuarter * Math.floor((layout.minuteAt(offset) - layout.start) / calendarQuarter);
      const next = Math.min(current.last, Math.max(current.first, picked));
      if (next !== current.minute || !current.pointer.dragging) {
        update({ ...current, minute: next, pointer: { ...current.pointer, dragging: true } });
      }
    }
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        skipClick.current = false;
        update(null);
        if (event.pointerType !== "mouse" || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        update({ ...seed, pointer: { id: event.pointerId, startY: event.clientY, dragging: false } });
      },
      onPointerMove: move,
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        move(event);
        const current = active.current;
        if (!current || current.pointer?.id !== event.pointerId) return;
        if (current.minute === current.anchor) { update(null); return; }
        skipClick.current = true;
        open(current, onOpen);
      },
      onPointerCancel() { update(null); },
      onBlur() { if (active.current?.pointer === undefined && active.current) update(null); },
      onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        const existing = active.current;
        if (event.key === "Escape" && existing) { event.preventDefault(); update(null); return; }
        if (!event.shiftKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
        event.preventDefault();
        const current = existing?.room === room && existing.anchor === minute ? existing : seed;
        const next = current.minute + (event.key === "ArrowDown" ? calendarQuarter : -calendarQuarter);
        update({ ...current, minute: Math.min(current.last, Math.max(current.first, next)) });
      },
      onClick(event: { detail: number }) {
        if (skipClick.current && event.detail > 0) { skipClick.current = false; return; }
        const current = active.current;
        open(current?.room === room && current.anchor === minute ? current : seed, onOpen);
      },
    };
  }
  return { selection, props };
}
