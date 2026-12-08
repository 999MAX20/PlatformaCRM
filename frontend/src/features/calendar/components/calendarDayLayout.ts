export const calendarQuarter = 15;
const minuteHeight = 1.65;
const shiftRowHeight = 28;

export function createCalendarDayLayout(start: number, end: number, shiftStarts: readonly number[]) {
  const shiftRows = [...new Set(shiftStarts)]
    .filter(minute => start <= minute && minute < end)
    .sort((left, right) => left - right)
    .map((minute, index) => ({ minute, top: (minute - start) * minuteHeight + index * shiftRowHeight, height: shiftRowHeight }));

  function position(minute: number, afterShiftRow: boolean) {
    let top = (minute - start) * minuteHeight;
    for (const row of shiftRows) {
      if (row.minute > minute || (row.minute === minute && !afterShiftRow)) break;
      top += row.height;
    }
    return top;
  }

  function range(from: number, to: number) {
    const top = position(from, true);
    return { top, height: position(to, false) - top };
  }

  function minuteAt(offset: number) {
    let timeOffset = offset;
    for (const row of shiftRows) {
      if (offset < row.top) break;
      if (offset < row.top + row.height) return row.minute;
      timeOffset -= row.height;
    }
    return start + timeOffset / minuteHeight;
  }

  return { start, shiftRows, range, minuteAt, height: position(end, false), timeTop: (minute: number) => position(minute, true) };
}
