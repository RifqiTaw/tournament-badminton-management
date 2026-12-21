"use client";

import type { RelaySegmentKind, TieRubberDefinition } from "@tournament/contracts";

import { Field, selectClassName } from "@/components/admin/form-field";
import { rubberKindLabel } from "@/lib/team-tie";

/** A tie needs an outright majority, so only odd counts are offered. */
const RUBBER_COUNTS = [1, 3, 5, 7, 9];

export const DEFAULT_TIE_RUBBERS: readonly TieRubberDefinition[] = [
  { discipline: "SINGLES" },
  { discipline: "DOUBLES" },
  { discipline: "SINGLES" },
];

const MS: TieRubberDefinition = { discipline: "SINGLES", gender: "MALE" };
const WS: TieRubberDefinition = { discipline: "SINGLES", gender: "FEMALE" };
const MD: TieRubberDefinition = { discipline: "DOUBLES", gender: "MALE" };
const WD: TieRubberDefinition = { discipline: "DOUBLES", gender: "FEMALE" };
const XD: TieRubberDefinition = { discipline: "DOUBLES", gender: "MIXED" };

const PRESETS: readonly {
  id: string;
  label: string;
  rubbers: readonly TieRubberDefinition[];
}[] = [
  { id: "thomas", label: "Beregu putra, 5 partai (Thomas Cup)", rubbers: [MS, MD, MS, MD, MS] },
  { id: "uber", label: "Beregu putri, 5 partai (Uber Cup)", rubbers: [WS, WD, WS, WD, WS] },
  { id: "sudirman", label: "Beregu campuran, 5 partai (Sudirman Cup)", rubbers: [MS, WS, MD, WD, XD] },
];

/** Every kind of partai there is; "bebas" ones take any player. */
export const TIE_KINDS: readonly TieRubberDefinition[] = [
  MS,
  WS,
  MD,
  WD,
  XD,
  { discipline: "SINGLES" },
  { discipline: "DOUBLES" },
];

/** What a relay segment can be: every kind of partai, and three a side, which a tie cannot have. */
export const RELAY_KINDS: readonly RelaySegmentKind[] = [...TIE_KINDS, { discipline: "TRIPLES" }];

const kindValue = (rubber: RelaySegmentKind) =>
  `${rubber.discipline}:${rubber.gender ?? ""}`;

const kindName = (rubber: RelaySegmentKind) =>
  `${rubberKindLabel(rubber.discipline, rubber.gender)}${rubber.gender ? "" : " bebas"}`;

/** Picks what one partai, or one relay segment, is played as, from the kinds it may be. */
export function KindSelect<K extends RelaySegmentKind>({
  value,
  onChange,
  kinds,
  disabled = false,
  ...props
}: {
  value: K;
  onChange: (kind: K) => void;
  kinds: readonly K[];
  disabled?: boolean;
}) {
  return (
    <select
      {...props}
      className={selectClassName}
      disabled={disabled}
      value={kindValue(value)}
      onChange={(event) => {
        const kind = kinds.find((entry) => kindValue(entry) === event.target.value);
        if (kind) onChange(kind);
      }}
    >
      {kinds.map((kind) => (
        <option key={kindValue(kind)} value={kindValue(kind)}>
          {kindName(kind)}
        </option>
      ))}
    </select>
  );
}

/** How many rubbers a tie is made of and what each one is, in order of play. */
export function TieRubbersEditor({
  value,
  onChange,
  disabled = false,
}: {
  value: readonly TieRubberDefinition[];
  onChange: (rubbers: TieRubberDefinition[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-3">
      <Field label="Pilihan cepat" hint="Opsional. Mengisi semua partai sekaligus.">
        <select
          className={selectClassName}
          disabled={disabled}
          value=""
          onChange={(event) => {
            const preset = PRESETS.find((entry) => entry.id === event.target.value);
            if (preset) onChange([...preset.rubbers]);
          }}
        >
          <option value="">Atur sendiri…</option>
          {PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Jumlah partai"
        hint={`Tim yang lebih dulu menang ${Math.floor(value.length / 2) + 1} partai memenangkan pertandingan. Partai yang belum dimulai saat itu otomatis dibatalkan.`}
      >
        <select
          className={selectClassName}
          disabled={disabled}
          value={value.length}
          onChange={(event) =>
            onChange(
              Array.from(
                { length: Number(event.target.value) },
                (_, index) => value[index] ?? { discipline: "DOUBLES" },
              ),
            )
          }
        >
          {RUBBER_COUNTS.map((count) => (
            <option key={count} value={count}>
              {count} partai
            </option>
          ))}
        </select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        {value.map((rubber, index) => (
          <Field key={index} label={`Partai ${index + 1}`}>
            <KindSelect
              kinds={TIE_KINDS}
              value={rubber}
              disabled={disabled}
              onChange={(kind) =>
                onChange(
                  value.map((entry, position) =>
                    position === index ? kind : entry,
                  ),
                )
              }
            />
          </Field>
        ))}
      </div>
      {value.some((rubber) => rubber.gender) && (
        <p className="text-xs text-slate-500">
          Susunan pemain diperiksa memakai jenis kelamin di data pemain.
        </p>
      )}
    </div>
  );
}
