const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const isoTime = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/i;

function displayDay(value: string) {
  const [year, month, day] = value.split("-");
  return `${day}.${month}.${year}`;
}

export function formatFormyDate(value: string, timeZone: string): string {
  if (isoDay.test(value)) return displayDay(value);
  if (!isoTime.test(value)) return value;
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return `${value.slice(11, 16)} ${displayDay(value.slice(0, 10))}`;

  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value;
  return `${part("hour")}:${part("minute")} ${part("day")}.${part("month")}.${part("year")}`;
}

export function formatFormyDatesInText(text: string, timeZone: string): string {
  return text.replace(
    /(?<![\d.:])(?<!\d{2}:\d{2} )(\d{2}\.\d{2}\.\d{4})(?: *, *|[ \u00a0]+)(\d{2}:\d{2})(?![\d:])/g,
    (_value, day: string, time: string) => `${time} ${day}`,
  ).replace(
    /(?<![\w/=?-])\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?(?![\w/-])/gi,
    value => formatFormyDate(value, timeZone),
  );
}
