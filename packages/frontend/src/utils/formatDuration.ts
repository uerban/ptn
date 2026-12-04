/** Format a positive duration using the locale's short unit for seconds. */
export function secondsDuration(seconds: number, locale: string) {
  const value = Math.max(1, Math.round(seconds));
  const parts = new Intl.NumberFormat(locale, {
    style: "unit", unit: "second", unitDisplay: "short",
  }).formatToParts(value);
  return { value, unit: parts.find(part => part.type === "unit")?.value ?? "s" };
}
