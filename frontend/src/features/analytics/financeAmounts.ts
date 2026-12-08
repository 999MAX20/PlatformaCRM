export function exactFinanceAmounts(locale: string) {
  const number = new Intl.NumberFormat(locale);
  const separator = number.formatToParts(0.1).find(part => part.type === "decimal")?.value || ".";
  const decimal = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    const digits = fraction.replace(/0+$/, "");
    return number.format(whole === "-0" && digits ? -0 : BigInt(whole)) + (digits ? separator + digits : "");
  };
  const money = (value: string | null) => value === null ? "—" : `${decimal(value)} ₸`;
  return { number, decimal, money };
}
