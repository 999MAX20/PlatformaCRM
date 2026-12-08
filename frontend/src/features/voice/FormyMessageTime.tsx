import { formatFormyDate } from "./formyDates";

export function FormyMessageTime({ date, timeZone }: { date?: string | null; timeZone: string }) {
  if (!date) return null;
  const formatted = formatFormyDate(date, timeZone);
  if (formatted === date) return null;
  return <time className="formy-message-time" dateTime={date} title={formatted}>{formatted.slice(0, 5)}</time>;
}
