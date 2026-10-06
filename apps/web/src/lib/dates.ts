/** Reads an ISO calendar date (`YYYY-MM-DD`) as midnight UTC so the day never shifts with the runtime's zone. */
export function parseDate(value: string | null) {
  if (value === null) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value: string) {
  return (
    parseDate(value)?.toLocaleDateString("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }) ?? value
  );
}

export function dateRange(start: string | null, end: string | null) {
  if (start === null) return "Tanggal akan diumumkan";
  if (end === null || start === end) return formatDate(start);
  return `${formatDate(start)} – ${formatDate(end)}`;
}
