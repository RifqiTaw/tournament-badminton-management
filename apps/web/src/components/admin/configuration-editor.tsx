"use client";

import {
  bracketSizePolicySchema,
  byePolicySchema,
  drawMethodSchema,
  fixtureOrderingMethodSchema,
  groupSizePolicySchema,
  retirementPolicySchema,
  seedingStrategySchema,
  tieBreakerIdSchema,
  tournamentConfigurationSchema,
  unresolvedTiePolicySchema,
  walkoverPolicySchema,
  type AdminCategoryDetail,
  type ConfigurationValidationResult,
  type TieBreakerId,
  type TournamentConfiguration,
} from "@tournament/contracts";
import { useEffect, useState } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { Textarea } from "@/components/ui/textarea";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";

type Section = AdminCategoryDetail["configurationLockedSections"][number];

const FORMAT_LABEL: Record<TournamentConfiguration["format"], string> = {
  GROUP_KNOCKOUT:
    "Group + knockout — round-robin groups first, then the top teams play a knockout bracket.",
  SINGLE_ELIMINATION:
    "Single elimination — every team goes straight into a knockout bracket.",
};

export function ConfigurationEditor({
  api,
  category,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
}) {
  const resource = useAdminResource(
    () => adminApi.categories.configuration(api, category.id),
    [api, category.id],
  );
  const mutation = useAdminMutation();
  const validation = useAdminMutation();
  const [configuration, setConfiguration] =
    useState<TournamentConfiguration | null>(null);
  const [validationResult, setValidationResult] =
    useState<ConfigurationValidationResult | null>(null);
  const [overrideMode, setOverrideMode] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [previewTeams, setPreviewTeams] = useState(
    String(
      category.confirmedTeams >= 2
        ? category.confirmedTeams
        : (category.maxTeams ?? category.minTeams),
    ),
  );
  useEffect(() => {
    if (resource.data) setConfiguration(resource.data);
  }, [resource.data]);

  if (configuration === null)
    return resource.error ? (
      <ErrorState description={errorMessage(resource.error)} />
    ) : (
      <LoadingState label="Loading configuration…" />
    );
  const locked = new Set(category.configurationLockedSections);
  const disabled = (section: Section) => locked.has(section) && !overrideMode;
  const groupKnockout = configuration.format === "GROUP_KNOCKOUT";

  /**
   * Which stages run is decided by the format, not by separate switches: the engine
   * requires GROUP_KNOCKOUT ⇒ groups on, SINGLE_ELIMINATION ⇒ groups off, and both
   * end in a knockout. Locked sections are left exactly as frozen.
   */
  function withFormatStages(
    current: TournamentConfiguration,
  ): TournamentConfiguration {
    return {
      ...current,
      groupStage: disabled("groupStage")
        ? current.groupStage
        : { ...current.groupStage, enabled: groupKnockout },
      knockout: disabled("knockout")
        ? current.knockout
        : { ...current.knockout, enabled: true },
    };
  }

  function update<K extends keyof TournamentConfiguration>(
    section: K,
    value: TournamentConfiguration[K],
  ) {
    setConfiguration((current) =>
      current ? { ...current, [section]: value } : current,
    );
    setValidationResult(null);
  }

  async function validate() {
    const parsed = tournamentConfigurationSchema.safeParse(
      withFormatStages(configuration!),
    );
    if (!parsed.success) {
      await validation.run(
        () =>
          Promise.reject(
            new Error(
              parsed.error.issues[0]?.message ?? "Invalid configuration",
            ),
          ),
        "",
      );
      return;
    }
    const result = await validation.run(
      () =>
        adminApi.categories.validate(
          api,
          category.id,
          parsed.data,
          Number(previewTeams) || undefined,
        ),
      "Configuration checked — see the plan below.",
    );
    if (result) setValidationResult(result);
  }

  async function save() {
    const parsed = tournamentConfigurationSchema.safeParse(
      withFormatStages(configuration!),
    );
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              parsed.error.issues[0]?.message ?? "Invalid configuration",
            ),
          ),
        "",
      );
      return;
    }
    const result = await mutation.run(
      () =>
        overrideMode
          ? adminApi.categories.overrideConfiguration(
              api,
              category.id,
              parsed.data,
              overrideReason,
            )
          : adminApi.categories.saveConfiguration(
              api,
              category.id,
              parsed.data,
            ),
      overrideMode
        ? "Configuration override saved and recorded."
        : "Configuration saved.",
    );
    if (result) {
      setConfiguration(result);
      setOverrideMode(false);
      setOverrideReason("");
    }
  }

  const { groupStage, scoring, standings, qualification, knockout, draw } =
    configuration;

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Configuration</CardTitle>
              <CardDescription>
                The rules this category is played under. Sections lock once the
                stage that uses them starts; an audited override is still
                possible.
              </CardDescription>
            </div>
            <Badge variant="outline">Version {configuration.version}</Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {locked.size > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="text-sm font-semibold text-amber-900">
                Locked sections
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[...locked].map((section) => (
                  <Badge key={section} variant="outline">
                    {section}
                  </Badge>
                ))}
              </div>
              <label className="mt-3 flex items-center gap-2 text-sm text-amber-900">
                <input
                  type="checkbox"
                  checked={overrideMode}
                  onChange={(event) => setOverrideMode(event.target.checked)}
                />
                Enable audited override
              </label>
              {overrideMode && (
                <div className="mt-3">
                  <Textarea
                    aria-label="Override reason"
                    placeholder="Reason required for a locked configuration override"
                    value={overrideReason}
                    onChange={(event) => setOverrideReason(event.target.value)}
                  />
                </div>
              )}
            </div>
          )}
          <ConfigSection title="Competition format" locked>
            <p className="text-sm text-slate-700">
              {FORMAT_LABEL[configuration.format]}
            </p>
            <p className="text-xs text-slate-500">
              Chosen when the category was created. It decides which stages
              exist, so there is no separate on/off switch for groups or
              knockout.
            </p>
          </ConfigSection>
          {groupKnockout && (
            <ConfigSection
              title="Group stage"
              description="How teams are split into round-robin groups."
              locked={disabled("groupStage")}
            >
              <Grid>
                <NumberField
                  label="Group count"
                  hint="How many groups (Group A, B, …) the teams are split into."
                  value={groupStage.groupCount}
                  onChange={(groupCount) =>
                    update("groupStage", { ...groupStage, groupCount })
                  }
                />
                <NumberField
                  label="Teams per group"
                  hint="Target size of each group. 8 teams = 2 groups × 4."
                  value={groupStage.teamsPerGroup}
                  onChange={(teamsPerGroup) =>
                    update("groupStage", { ...groupStage, teamsPerGroup })
                  }
                />
                <NumberField
                  label="Matches per opponent"
                  hint="1 = everyone plays everyone once (single round robin), 2 = twice."
                  value={groupStage.matchesPerOpponent}
                  onChange={(matchesPerOpponent) =>
                    update("groupStage", { ...groupStage, matchesPerOpponent })
                  }
                />
                <SelectField
                  label="Group size policy"
                  hint="STRICT: teams must exactly fill groups × size. BALANCED REMAINDER: uneven groups allowed; the first groups take the extra teams."
                  value={groupStage.groupSizePolicy}
                  values={groupSizePolicySchema.options}
                  onChange={(groupSizePolicy) =>
                    update("groupStage", { ...groupStage, groupSizePolicy })
                  }
                />
                <SelectField
                  label="Fixture ordering"
                  hint="CIRCLE: the server builds the round-robin order automatically (standard). MANUAL: fixtures supplied by hand (advanced)."
                  value={groupStage.orderingMethod}
                  values={fixtureOrderingMethodSchema.options}
                  onChange={(orderingMethod) =>
                    update("groupStage", { ...groupStage, orderingMethod })
                  }
                />
              </Grid>
            </ConfigSection>
          )}
          <ConfigSection
            title="Scoring"
            description="How a set and a match are won."
            locked={disabled("scoring")}
          >
            <Grid>
              <NumberField
                label="Best of"
                hint="Sets per match; must be odd. 3 = first to win 2 sets."
                value={scoring.bestOf}
                onChange={(bestOf) => update("scoring", { ...scoring, bestOf })}
              />
              <NumberField
                label="Points to win"
                hint="Points needed to take a set (badminton: 21)."
                value={scoring.pointsToWin}
                onChange={(pointsToWin) =>
                  update("scoring", { ...scoring, pointsToWin })
                }
              />
              <NumberField
                label="Win by"
                hint="Lead needed to close a set (badminton: 2, so 21-20 continues)."
                value={scoring.winBy}
                onChange={(winBy) => update("scoring", { ...scoring, winBy })}
              />
              <NullableNumberField
                label="Maximum points"
                hint="Hard cap: first to this wins without the lead (badminton: 30). Blank = no cap."
                value={scoring.maxPoints}
                onChange={(maxPoints) =>
                  update("scoring", { ...scoring, maxPoints })
                }
              />
              <SelectField
                label="Walkover policy"
                hint="Result credited when a team does not turn up."
                value={scoring.walkoverPolicy}
                values={walkoverPolicySchema.options}
                onChange={(walkoverPolicy) =>
                  update("scoring", { ...scoring, walkoverPolicy })
                }
              />
              <SelectField
                label="Retirement policy"
                hint="What happens to already-played sets when a team retires mid-match."
                value={scoring.retirementPolicy}
                values={retirementPolicySchema.options}
                onChange={(retirementPolicy) =>
                  update("scoring", { ...scoring, retirementPolicy })
                }
              />
            </Grid>
            <BooleanField
              label="Use separate deciding-set rules"
              hint="A different target for the last set, e.g. a rubber game to 15."
              value={scoring.decidingSetRules !== null}
              onChange={(enabled) =>
                update("scoring", {
                  ...scoring,
                  decidingSetRules: enabled
                    ? { pointsToWin: 21, winBy: 2, maxPoints: 30 }
                    : null,
                })
              }
            />
            {scoring.decidingSetRules && (
              <Grid>
                <NumberField
                  label="Deciding points"
                  value={scoring.decidingSetRules.pointsToWin}
                  onChange={(pointsToWin) =>
                    update("scoring", {
                      ...scoring,
                      decidingSetRules: {
                        ...scoring.decidingSetRules!,
                        pointsToWin,
                      },
                    })
                  }
                />
                <NumberField
                  label="Deciding win by"
                  value={scoring.decidingSetRules.winBy}
                  onChange={(winBy) =>
                    update("scoring", {
                      ...scoring,
                      decidingSetRules: { ...scoring.decidingSetRules!, winBy },
                    })
                  }
                />
                <NullableNumberField
                  label="Deciding maximum"
                  hint="Blank = no cap."
                  value={scoring.decidingSetRules.maxPoints}
                  onChange={(maxPoints) =>
                    update("scoring", {
                      ...scoring,
                      decidingSetRules: {
                        ...scoring.decidingSetRules!,
                        maxPoints,
                      },
                    })
                  }
                />
              </Grid>
            )}
          </ConfigSection>
          {groupKnockout && (
            <ConfigSection
              title="Standings and tie breakers"
              description="How the group table is ranked."
              locked={disabled("standings")}
            >
              <Grid>
                <NumberField
                  label="Points per win"
                  hint="Table points for winning a match."
                  value={standings.pointsPerWin}
                  onChange={(pointsPerWin) =>
                    update("standings", { ...standings, pointsPerWin })
                  }
                />
                <NumberField
                  label="Points per loss"
                  hint="Table points for losing (usually 0)."
                  value={standings.pointsPerLoss}
                  onChange={(pointsPerLoss) =>
                    update("standings", { ...standings, pointsPerLoss })
                  }
                />
                <SelectField
                  label="Unresolved tie policy"
                  hint="MANUAL DECISION: if tie-breakers can't separate teams, stop and let an admin decide. DRAW LOT RECORDED: settle it by a recorded random lot."
                  value={standings.unresolvedTiePolicy}
                  values={unresolvedTiePolicySchema.options}
                  onChange={(unresolvedTiePolicy) =>
                    update("standings", { ...standings, unresolvedTiePolicy })
                  }
                />
              </Grid>
              <BooleanField
                label="Count walkover points"
                hint="Include the points credited by a walkover in point totals and difference."
                value={standings.countWalkoverPoints}
                onChange={(countWalkoverPoints) =>
                  update("standings", { ...standings, countWalkoverPoints })
                }
              />
              <BooleanField
                label="Count retirement points"
                hint="Include points from a match ended by retirement in point totals."
                value={standings.countRetirementPoints}
                onChange={(countRetirementPoints) =>
                  update("standings", { ...standings, countRetirementPoints })
                }
              />
              <TieBreakerField
                label="Tie-break order"
                hint="Applied left to right, only among teams still level. Order follows the order you tick them."
                values={standings.tieBreakers}
                onChange={(tieBreakers) =>
                  update("standings", { ...standings, tieBreakers })
                }
              />
            </ConfigSection>
          )}
          {groupKnockout && (
            <ConfigSection
              title="Qualification"
              description="Who goes from the groups into the knockout."
              locked={disabled("qualification")}
            >
              <Grid>
                <NumberField
                  label="Top per group"
                  hint="How many teams from each group qualify (2 = winner and runner-up)."
                  value={qualification.topNPerGroup}
                  onChange={(topNPerGroup) =>
                    update("qualification", { ...qualification, topNPerGroup })
                  }
                />
                <NumberField
                  label="Best-third count"
                  hint="How many extra teams from the next place down to add (only with “Include best thirds”)."
                  value={qualification.bestThirdCount}
                  onChange={(bestThirdCount) =>
                    update("qualification", {
                      ...qualification,
                      bestThirdCount,
                    })
                  }
                />
              </Grid>
              <BooleanField
                label="Include best thirds"
                hint="Fill the bracket with the best teams from the place just below the cut, compared across groups."
                value={qualification.includeBestThirds}
                onChange={(includeBestThirds) =>
                  update("qualification", {
                    ...qualification,
                    includeBestThirds,
                    bestThirdCount: includeBestThirds
                      ? Math.max(1, qualification.bestThirdCount)
                      : 0,
                  })
                }
              />
              <BooleanField
                label="Normalise unequal groups"
                hint="When groups differ in size, compare teams across groups by per-match averages."
                value={qualification.normaliseAcrossUnequalGroups}
                onChange={(normaliseAcrossUnequalGroups) =>
                  update("qualification", {
                    ...qualification,
                    normaliseAcrossUnequalGroups,
                  })
                }
              />
              <TieBreakerField
                label="Best-third comparison"
                hint="Metrics used to rank those extra teams across groups (head-to-head is not possible across groups)."
                values={qualification.bestThirdComparison}
                excludeHeadToHead
                onChange={(bestThirdComparison) =>
                  update("qualification", {
                    ...qualification,
                    bestThirdComparison,
                  })
                }
              />
            </ConfigSection>
          )}
          <ConfigSection
            title="Knockout"
            description="How the elimination bracket is built."
            locked={disabled("knockout")}
          >
            <Grid>
              <SelectField
                label="Bracket sizing"
                hint="NEXT POWER OF TWO: round up to 2/4/8/16 and give byes. EXACT: the number of qualifiers must already be 2/4/8/16."
                value={knockout.bracketSizePolicy}
                values={bracketSizePolicySchema.options}
                onChange={(bracketSizePolicy) =>
                  update("knockout", { ...knockout, bracketSizePolicy })
                }
              />
              <SelectField
                label="Bye policy"
                hint="Who gets a free pass when the bracket isn't full: TOP SEEDS, RANDOM, or MANUAL."
                value={knockout.byePolicy}
                values={byePolicySchema.options}
                onChange={(byePolicy) =>
                  update("knockout", { ...knockout, byePolicy })
                }
              />
              <SelectField
                label="Seeding strategy"
                hint="Default bracket placement. CROSS GROUP: group winners meet runners-up of other groups. STANDARD SEEDED: 1 vs lowest seed. RANDOM. MANUAL. You can always place teams by hand on the Stages tab."
                value={knockout.seedingStrategy}
                values={seedingStrategySchema.options}
                onChange={(seedingStrategy) =>
                  update("knockout", { ...knockout, seedingStrategy })
                }
              />
            </Grid>
            <BooleanField
              label="Third-place match"
              hint="The two semi-final losers play for 3rd place."
              value={knockout.thirdPlaceMatch}
              onChange={(thirdPlaceMatch) =>
                update("knockout", { ...knockout, thirdPlaceMatch })
              }
            />
          </ConfigSection>
          {groupKnockout && (
            <ConfigSection
              title="Group draw"
              description="The default way teams are put into groups. You can always arrange them by hand (drag & drop) on the Stages tab."
              locked={disabled("draw")}
            >
              <Grid>
                <SelectField
                  label="Draw method"
                  hint="RANDOM SEEDED: seeds spread across groups first, the rest random. RANDOM PURE: fully random. MANUAL: you place every team."
                  value={draw.method}
                  values={drawMethodSchema.options}
                  onChange={(method) => update("draw", { ...draw, method })}
                />
                <NumberField
                  label="Seed count"
                  hint="How many top seeds are protected — kept in different groups."
                  value={draw.seedCount}
                  onChange={(seedCount) =>
                    update("draw", { ...draw, seedCount })
                  }
                />
              </Grid>
              <BooleanField
                label="Use seeds"
                hint="Respect the seed numbers set on teams (Registrations tab) when drawing."
                value={draw.useSeeds}
                onChange={(useSeeds) => update("draw", { ...draw, useSeeds })}
              />
              <BooleanField
                label="Separate same club"
                hint="Try to keep teams from the same club in different groups (best effort, never blocks the draw)."
                value={draw.separateSameClub}
                onChange={(separateSameClub) =>
                  update("draw", { ...draw, separateSameClub })
                }
              />
            </ConfigSection>
          )}
          <Feedback
            error={mutation.error ?? validation.error}
            success={mutation.success ?? validation.success}
          />
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div>
              <p className="text-sm font-semibold text-slate-900">
                Validate & preview
              </p>
              <p className="text-xs text-slate-500">
                Checks these rules (unsaved edits included) against a number of
                teams and shows what they would produce — group sizes,
                qualifiers, bracket size, byes and match counts. Nothing is
                saved.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-40">
                <Field
                  label="Teams to preview"
                  hint={`Confirmed now: ${category.confirmedTeams}`}
                >
                  <Input
                    min="2"
                    type="number"
                    value={previewTeams}
                    onChange={(event) => {
                      setPreviewTeams(event.target.value);
                      setValidationResult(null);
                    }}
                  />
                </Field>
              </div>
              <Button
                variant="outline"
                disabled={validation.pending || mutation.pending}
                onClick={() => void validate()}
              >
                {validation.pending ? "Validating…" : "Validate & preview"}
              </Button>
              {overrideMode ? (
                <ConfirmAction
                  label="Save audited override"
                  title="Override locked configuration?"
                  description="The server will revalidate the change, record the reason, and invalidate derived standings where required."
                  pending={mutation.pending}
                  variant="destructive"
                  onConfirm={save}
                />
              ) : (
                <Button disabled={mutation.pending} onClick={() => void save()}>
                  {mutation.pending ? "Saving…" : "Save configuration"}
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
      {validationResult && <ValidationPlan result={validationResult} />}
    </div>
  );
}

function ConfigSection({
  title,
  description,
  locked,
  children,
}: {
  title: string;
  description?: string;
  locked: boolean;
  children: React.ReactNode;
}) {
  return (
    <fieldset
      disabled={locked}
      className="space-y-3 rounded-xl border border-slate-200 p-4 disabled:opacity-55"
    >
      <legend className="px-2 text-sm font-bold text-slate-900">
        {title}
        {locked ? " · locked" : ""}
      </legend>
      {description && <p className="text-xs text-slate-500">{description}</p>}
      {children}
    </fieldset>
  );
}
function Grid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
  );
}
function NumberField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </Field>
  );
}
function NullableNumberField({
  label,
  hint = "Leave blank for no cap",
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        value={value ?? ""}
        onChange={(event) =>
          onChange(
            event.target.value === "" ? null : Number(event.target.value),
          )
        }
      />
    </Field>
  );
}
function BooleanField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={value}
          onChange={(event) => onChange(event.target.checked)}
        />
        {label}
      </label>
      {hint && <p className="ml-6 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
function SelectField<T extends string>({
  label,
  hint,
  value,
  values,
  onChange,
}: {
  label: string;
  hint?: string;
  value: T;
  values: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <select
        className={selectClassName}
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {values.map((item) => (
          <option key={item} value={item}>
            {item.replaceAll("_", " ")}
          </option>
        ))}
      </select>
    </Field>
  );
}
function TieBreakerField({
  label,
  hint,
  values,
  onChange,
  excludeHeadToHead = false,
}: {
  label: string;
  hint: string;
  values: TieBreakerId[];
  onChange: (value: TieBreakerId[]) => void;
  excludeHeadToHead?: boolean;
}) {
  const options = tieBreakerIdSchema.options.filter(
    (item) => !excludeHeadToHead || item !== "HEAD_TO_HEAD",
  );
  return (
    <Field label={label} hint={hint}>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((item) => {
          const position = values.indexOf(item);
          return (
            <label
              key={item}
              className="flex items-center gap-2 rounded-md border border-slate-200 p-2 text-xs"
            >
              <input
                type="checkbox"
                checked={position !== -1}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...values, item]
                      : values.filter((value) => value !== item),
                  )
                }
              />
              {position !== -1 && (
                <span className="rounded bg-slate-900 px-1.5 text-[10px] font-bold text-white">
                  {position + 1}
                </span>
              )}
              {item.replaceAll("_", " ")}
            </label>
          );
        })}
      </div>
    </Field>
  );
}
function ValidationPlan({ result }: { result: ConfigurationValidationResult }) {
  return (
    <Card className={result.valid ? "border-emerald-200" : "border-red-200"}>
      <CardHeader>
        <CardTitle>
          {result.valid
            ? "Configuration is valid"
            : "Configuration needs attention"}
        </CardTitle>
        <CardDescription>
          What these rules produce for this number of teams, computed by the
          server&apos;s tournament engine.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {result.plan && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Plan
              label="Group sizes"
              value={result.plan.groupSizes.join(", ") || "None"}
            />
            <Plan label="Qualifiers" value={result.plan.totalQualifiers} />
            <Plan label="Bracket" value={result.plan.bracketSize} />
            <Plan label="Byes" value={result.plan.byeCount} />
            <Plan label="Group matches" value={result.plan.totalGroupMatches} />
            <Plan
              label="Knockout matches"
              value={result.plan.totalKnockoutMatches}
            />
          </div>
        )}
        {[...result.errors, ...result.warnings].map((issue) => (
          <p
            key={`${issue.field}-${issue.message}`}
            className="mt-2 text-sm text-red-700"
          >
            {issue.field}: {issue.message}
          </p>
        ))}
      </CardContent>
    </Card>
  );
}
function Plan({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="font-semibold">{value}</p>
    </div>
  );
}
