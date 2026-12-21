/** Who may take place `index` of a lineup; a mixed pair is picked man first, then woman. */
export function requiredGender(
  gender: "MALE" | "FEMALE" | "MIXED" | null | undefined,
  index: number,
): "MALE" | "FEMALE" | null {
  if (gender === "MIXED") return index === 0 ? "MALE" : "FEMALE";
  return gender ?? null;
}

export interface LineupMember {
  readonly id: string;
  readonly name: string;
  readonly gender?: "MALE" | "FEMALE" | "OTHER" | null | undefined;
  /** The player's level (B, C, D), so the right mix can be picked. */
  readonly gradeLabel?: string | null | undefined;
}

/**
 * The squad members one lineup select offers. Those of the wrong gender are left out;
 * one whose gender nobody filled in is shown but cannot be picked, so the reader knows
 * why they are missing.
 */
export function LineupOptions({
  members,
  required,
  selected,
  taken,
}: {
  members: readonly LineupMember[];
  required: "MALE" | "FEMALE" | null;
  selected: string;
  /** Ids already picked in this lineup. */
  taken: readonly string[];
}) {
  return members
    .filter(
      (member) =>
        required === null ||
        member.id === selected ||
        !member.gender ||
        member.gender === required,
    )
    .map((member) => {
      const unknown = required !== null && !member.gender;
      return (
        <option
          key={member.id}
          value={member.id}
          disabled={member.id !== selected && (unknown || taken.includes(member.id))}
        >
          {member.name}
          {member.gradeLabel ? ` · ${member.gradeLabel}` : ""}
          {unknown ? " (jenis kelamin belum diisi)" : ""}
        </option>
      );
    });
}
