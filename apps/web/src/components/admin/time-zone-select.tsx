"use client";

import { TOURNAMENT_TIME_ZONES } from "@tournament/contracts";

import { selectClassName } from "@/components/admin/form-field";

/**
 * Picks the tournament's time zone from the three Indonesian zones. A value saved
 * before this list existed stays selectable, so opening the form changes nothing.
 */
export function TimeZoneSelect({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const known = TOURNAMENT_TIME_ZONES.some((zone) => zone.id === value);
  return (
    <select
      className={selectClassName}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {!known && value ? <option value={value}>{value} (perlu diganti)</option> : null}
      {TOURNAMENT_TIME_ZONES.map((zone) => (
        <option key={zone.id} value={zone.id}>
          {zone.label}
        </option>
      ))}
    </select>
  );
}
