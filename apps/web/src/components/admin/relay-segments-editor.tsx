"use client";

import type { RelaySegmentKind } from "@tournament/contracts";

import { Field } from "@/components/admin/form-field";
import { KindSelect, RELAY_KINDS } from "@/components/admin/tie-rubbers-editor";

const OPEN_DOUBLES: RelaySegmentKind = { discipline: "DOUBLES" };

/** The typed checkpoints ("20,40,60"), or none while they are not a rising list yet. */
export function parseCheckpoints(text: string): number[] {
  const points = text.split(",").map(Number);
  return points.every(
    (point, index) => Number.isInteger(point) && point > (points[index - 1] ?? 0),
  )
    ? points
    : [];
}

/** One kind per checkpoint, filling the unpicked ones with open doubles. */
export function segmentsFor(
  checkpoints: readonly number[],
  picked: readonly RelaySegmentKind[],
): RelaySegmentKind[] {
  return checkpoints.map((_, index) => picked[index] ?? OPEN_DOUBLES);
}

/** Every segment open doubles is what a relay plays when none are set at all. */
export function allOpenDoubles(segments: readonly RelaySegmentKind[]): boolean {
  return segments.every(
    (segment) => segment.discipline === "DOUBLES" && !segment.gender,
  );
}

/** Who plays each segment of a relay. */
export function RelaySegmentsEditor({
  checkpoints,
  value,
  onChange,
  disabled = false,
}: {
  checkpoints: readonly number[];
  value: readonly RelaySegmentKind[];
  onChange: (segments: RelaySegmentKind[]) => void;
  disabled?: boolean;
}) {
  const segments = segmentsFor(checkpoints, value);
  return (
    <div className="space-y-3">
    <div className="grid gap-3 sm:grid-cols-2">
      {segments.map((segment, index) => (
        <Field
          key={index}
          label={`Segmen ${index + 1} · sampai ${checkpoints[index]}`}
        >
          <KindSelect
            kinds={RELAY_KINDS}
            value={segment}
            disabled={disabled}
            onChange={(kind) =>
              onChange(
                segments.map((entry, position) =>
                  position === index ? kind : entry,
                ),
              )
            }
          />
        </Field>
      ))}
    </div>
    {segments.some((segment) => segment.discipline === "TRIPLES") ? (
      <p className="text-sm text-slate-600">
        Segmen tiga lawan tiga menurunkan tiga pemain tiap tim, jadi ukuran skuad minimal 3 pemain.
      </p>
    ) : null}
    </div>
  );
}
