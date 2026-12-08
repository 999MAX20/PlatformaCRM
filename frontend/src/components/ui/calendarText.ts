/** Display formatting only; form values remain local ISO dates without timezone conversion. */
export function localCalendarDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function maskCalendarText(text: string, dateTime = false) {
  const digits = text.replace(/\D/g, "").slice(0, dateTime ? 12 : 8);
  return digits.split("").map((digit, index) =>
    `${index === 2 || index === 4 ? "." : index === 8 ? " " : index === 10 ? ":" : ""}${digit}`,
  ).join("");
}

export function calendarText(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}${match[4] ? ` ${match[4]}:${match[5]}` : ""}` : "";
}

export function parseCalendarText(text: string, dateTime = false): string | null {
  if (!text) return "";
  const match = /^(\d{2})\.(\d{2})\.(\d{4})(?: (\d{2}):(\d{2}))?$/.exec(text);
  if (!match || Boolean(match[4]) !== dateTime) return null;
  const [, day, month, year, hour, minute] = match;
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T12:00:00Z`);
  if (+year < 1 || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return null;
  if (dateTime && (+hour > 23 || +minute > 59)) return null;
  return `${iso}${dateTime ? `T${hour}:${minute}` : ""}`;
}

export function calendarCaret(text: string, digitsBefore: number) {
  let index = 0;
  let digits = 0;
  while (index < text.length && digits < digitsBefore) {
    if (/\d/.test(text[index])) digits++;
    index++;
  }
  return index;
}
