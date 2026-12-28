const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * A date formatter, made once per locale and options. Building one is slow (`toLocale…String`
 * builds one on every call): a schedule of some hundred matches formats thousands of times,
 * which kept a phone busy for seconds.
 */
export function dateFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}
