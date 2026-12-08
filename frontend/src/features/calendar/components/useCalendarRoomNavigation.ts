import { useLayoutEffect, useMemo, type RefObject, type UIEvent } from "react";

export type CalendarRoomPosition = { ids: string[]; index: number; offset: number };

function closestRoomIndex(previous: CalendarRoomPosition, ids: string[]) {
  for (let distance = 0; distance < previous.ids.length; distance++) {
    const next = ids.indexOf(previous.ids[previous.index + distance]);
    if (next >= 0) return next;
    const earlier = ids.indexOf(previous.ids[previous.index - distance]);
    if (earlier >= 0) return earlier;
  }
  return Math.min(previous.index, ids.length - 1);
}

export function useCalendarRoomNavigation(viewport: RefObject<HTMLDivElement | null>, columnIds: string,
  columnWidth: number, position?: RefObject<CalendarRoomPosition | null>) {
  const ids = useMemo(() => columnIds ? columnIds.split(",") : [], [columnIds]);
  const store = (element: HTMLDivElement) => {
    if (!position || !ids.length) return;
    const left = Math.max(0, element.scrollLeft);
    const index = Math.min(Math.floor(left / columnWidth), ids.length - 1);
    position.current = { ids, index, offset: left - index * columnWidth };
  };

  useLayoutEffect(() => {
    const element = viewport.current;
    const previous = position?.current;
    if (!element || !previous || !ids.length) return;
    const index = closestRoomIndex(previous, ids);
    const offset = previous.ids[previous.index] === ids[index] ? previous.offset : 0;
    element.scrollLeft = index * columnWidth + offset;
  }, [viewport, ids, columnWidth, position]);

  function jumpToRoom(id: string) {
    const element = viewport.current;
    const index = ids.indexOf(id);
    if (!element || index < 0) return;
    element.scrollLeft = index * columnWidth;
    store(element);
  }

  return { jumpToRoom, rememberRoom: (event: UIEvent<HTMLDivElement>) => store(event.currentTarget) };
}
