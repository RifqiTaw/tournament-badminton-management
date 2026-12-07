"use client";

import {
  bracketSizePolicySchema,
  byePolicySchema,
  drawMethodSchema,
  fixtureOrderingMethodSchema,
  groupSizePolicySchema,
  IMPORTED_KNOCKOUT_ROUNDS,
  retirementPolicySchema,
  seedingStrategySchema,
  tieBreakerIdSchema,
  tournamentConfigurationSchema,
  unresolvedTiePolicySchema,
  walkoverPolicySchema,
  type AdminCategoryDetail,
  type ConfigurationValidationResult,
  type RoundScoringOverride,
  type TieBreakerId,
  type TournamentConfiguration,
} from "@tournament/contracts";
import {
  AlertTriangle,
  Check,
  ClipboardCheck,
  LockKeyhole,
  Save,
  Settings2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ApplyScoringToAll } from "@/components/admin/apply-scoring-to-all";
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
import { importedRoundsPlan, legacyRoundOverrides, toImportedRounds } from "@/lib/imported-rounds";
import {
  competitionFormatLabel,
  competitionFormatOf,
  type CompetitionFormat,
} from "@/lib/labels";
import { cn } from "@/lib/utils";

type Section = AdminCategoryDetail["configurationLockedSections"][number];

const SECTION_LABEL: Record<Section, string> = {
  groupStage: "Fase grup",
  qualification: "Kualifikasi",
  knockout: "Sistem gugur",
  scoring: "Penilaian",
  standings: "Klasemen",
  draw: "Undian grup",
};

export interface KnockoutRoundOption {
  roundNumber: number;
  label: string;
}

/**
 * The knockout rounds this configuration will produce, named the way organisers say
 * them ("16 besar", "Semifinal"). Overrides are keyed by round number from the start of
 * the bracket, which nobody can map in their head; this does it for them. The third
 * place match shares the final's round number, so the final's rules cover it too.
 */
export function knockoutRoundOptions(
  configuration: TournamentConfiguration,
  teamCount: number,
): KnockoutRoundOption[] {
  const { groupStage, qualification, knockout } = configuration;
  const qualifiers = groupStage.enabled
    ? groupStage.groupCount * qualification.topNPerGroup +
      (qualification.includeBestThirds ? qualification.bestThirdCount : 0)
    : teamCount;
  if (!Number.isFinite(qualifiers) || qualifiers < 2) return [];
  let size = 1;
  while (size < qualifiers) size *= 2;
  const roundCount = Math.log2(size);
  return Array.from({ length: roundCount }, (_unused, index) => {
    const roundNumber = index + 1;
    const teams = size / 2 ** index;
    const name =
      teams === 2
        ? knockout.thirdPlaceMatch
          ? "Final & perebutan juara 3"
          : "Final"
        : teams === 4
          ? "Semifinal"
          : teams === 8
            ? "Perempat final"
            : `${teams} besar`;
    return { roundNumber, label: `${name} (babak ${roundNumber})` };
  });
}

interface ConfigurationDraft {
  configuration: TournamentConfiguration;
  format: CompetitionFormat | null;
  savedAt: number;
}

/** Drafts are a convenience: storage may be blocked, so every access is best-effort. */
function readDraft(key: string): ConfigurationDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ConfigurationDraft>;
    return parsed.configuration && typeof parsed.savedAt === "number"
      ? {
          configuration: parsed.configuration,
          format: parsed.format ?? null,
          savedAt: parsed.savedAt,
        }
      : null;
  } catch {
    return null;
  }
}

function writeDraft(key: string, draft: ConfigurationDraft | null): void {
  try {
    if (draft === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // Without storage the draft is simply not kept.
  }
}

const FORMAT_OPTIONS: { value: CompetitionFormat; description: string }[] = [
  {
    value: "GROUP_KNOCKOUT",
    description:
      "Tim dibagi ke beberapa grup (setengah kompetisi), lalu tim teratas tiap grup lanjut ke bagan gugur.",
  },
  {
    value: "GROUP_ONLY",
    description:
      "Hanya setengah kompetisi di grup. Juara ditentukan dari klasemen grup, tanpa babak gugur.",
  },
  {
    value: "KNOCKOUT_ONLY",
    description:
      "Semua tim langsung masuk bagan gugur. Kalah sekali langsung tersingkir.",
  },
];

const OPTION_LABEL: Record<string, string> = {
  // Group size policy
  STRICT: "Ketat — jumlah tim harus pas",
  BALANCED_REMAINDER: "Seimbang — sisa tim masuk grup awal",
  // Fixture ordering
  CIRCLE: "Otomatis (standar)",
  // Draw method / bye policy / seeding (shared values)
  RANDOM_SEEDED: "Acak dengan unggulan",
  RANDOM_PURE: "Acak penuh",
  MANUAL: "Manual",
  RANDOM: "Acak",
  TOP_SEEDS: "Unggulan teratas",
  CROSS_GROUP: "Silang antar grup",
  STANDARD_SEEDED: "Unggulan standar",
  // Bracket sizing
  NEXT_POWER_OF_TWO: "Bulatkan ke 2/4/8/16 (pakai bye)",
  EXACT: "Harus pas 2/4/8/16",
  PRELIMINARY_ROUND: "Babak penyisihan (belum tersedia)",
  // Unresolved ties
  MANUAL_DECISION: "Diputuskan admin",
  DRAW_LOT_RECORDED: "Undian (tercatat)",
  // Walkover
  CREDIT_MINIMUM_WIN: "Menang skor minimum",
  CREDIT_FULL_SCORE: "Menang skor penuh",
  NO_CREDIT: "Tanpa poin",
  // Retirement
  KEEP_PLAYED_SETS: "Gim yang sudah dimainkan tetap dihitung",
  AWARD_REMAINING_SETS: "Sisa gim diberikan ke lawan",
  TREAT_AS_WALKOVER: "Dianggap walkover",
};

const TIE_BREAKER_LABEL: Record<TieBreakerId, string> = {
  HEAD_TO_HEAD: "Pertemuan langsung",
  WINS: "Jumlah menang",
  MATCH_POINTS: "Poin klasemen",
  SET_DIFFERENCE: "Selisih gim",
  SETS_WON: "Gim menang",
  SET_RATIO: "Rasio gim",
  POINT_DIFFERENCE: "Selisih poin",
  POINTS_FOR: "Poin didapat",
  POINT_RATIO: "Rasio poin",
  HEAD_TO_HEAD_SET_DIFF: "Selisih gim pertemuan langsung",
  HEAD_TO_HEAD_POINT_DIFF: "Selisih poin pertemuan langsung",
  FEWEST_WALKOVERS_AGAINST: "Paling sedikit kalah WO",
  SEED: "Nomor unggulan",
  RANDOM_SEEDED: "Undian acak",
};

/** Sets the stage switches (and a sensible seeding) that a competition format implies. */
function applyFormat(
  configuration: TournamentConfiguration,
  format: CompetitionFormat,
): TournamentConfiguration {
  if (format === "KNOCKOUT_ONLY")
    return {
      ...configuration,
      format: "SINGLE_ELIMINATION",
      groupStage: { ...configuration.groupStage, enabled: false },
      knockout: {
        ...configuration.knockout,
        enabled: true,
        // Without groups there is nothing to cross; seed order is what remains.
        seedingStrategy:
          configuration.knockout.seedingStrategy === "CROSS_GROUP"
            ? "STANDARD_SEEDED"
            : configuration.knockout.seedingStrategy,
      },
    };
  return {
    ...configuration,
    format: "GROUP_KNOCKOUT",
    groupStage: { ...configuration.groupStage, enabled: true },
    knockout: {
      ...configuration.knockout,
      enabled: format === "GROUP_KNOCKOUT",
    },
  };
}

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
  // Null until the organiser picks one: a category imported from TMS has no format yet.
  const [format, setFormat] = useState<CompetitionFormat | null>(null);
  const [formatSaved, setFormatSaved] = useState(category.formatChosen);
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
  // Unsaved edits are kept in this browser, so a reload or an expired session never
  // costs the organiser what they typed; they are offered back on the next visit.
  const draftKey = `config-draft.${category.id}`;
  const [draft, setDraft] = useState<ConfigurationDraft | null>(null);
  const edited = useRef(false);
  // Shown rules that differ from the saved ones.
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!resource.data) return;
    setConfiguration(resource.data);
    setDirty(false);
    setFormat(
      category.formatChosen || category.scheduleSource === "IMPORT" ? competitionFormatOf(resource.data) : null,
    );
    const stored = readDraft(draftKey);
    const differs =
      stored !== null &&
      JSON.stringify(stored.configuration) !== JSON.stringify(resource.data);
    setDraft(differs ? stored : null);
    // A draft identical to what is saved has nothing left to offer.
    if (stored !== null && !differs) writeDraft(draftKey, null);
    // Only a fresh load resets the picker; later category reloads must not undo a pick.
  }, [resource.data]);
  useEffect(() => {
    if (!edited.current || configuration === null) return;
    writeDraft(draftKey, { configuration, format, savedAt: Date.now() });
  }, [configuration, draftKey, format]);
  useEffect(() => {
    if (category.formatChosen) setFormatSaved(true);
  }, [category.formatChosen]);

  if (configuration === null)
    return resource.error ? (
      <ErrorState description={errorMessage(resource.error)} />
    ) : (
      <LoadingState label="Memuat pengaturan…" />
    );
  const locked = new Set(category.configurationLockedSections);
  const disabled = (section: Section) => locked.has(section) && !overrideMode;
  // The format decides which stages exist, so it is fixed once any stage has started.
  const formatLocked = locked.size > 0;
  // An imported (PBSI) schedule brings its own groups and bracket: only scoring applies.
  const imported = category.scheduleSource === "IMPORT";
  const hasGroups = !imported && (format === "GROUP_KNOCKOUT" || format === "GROUP_ONLY");
  const hasKnockout = !imported && (format === "GROUP_KNOCKOUT" || format === "KNOCKOUT_ONLY");

  function update<K extends keyof TournamentConfiguration>(
    section: K,
    value: TournamentConfiguration[K],
  ) {
    edited.current = true;
    setDirty(true);
    setConfiguration((current) =>
      current ? { ...current, [section]: value } : current,
    );
    setValidationResult(null);
  }

  function chooseFormat(next: CompetitionFormat) {
    edited.current = true;
    setDirty(true);
    setFormat(next);
    setConfiguration((current) =>
      current ? applyFormat(current, next) : current,
    );
    setValidationResult(null);
  }

  function parsedConfiguration() {
    return tournamentConfigurationSchema.safeParse(configuration);
  }

  async function validate() {
    const parsed = parsedConfiguration();
    if (!parsed.success) {
      await validation.run(
        () =>
          Promise.reject(
            new Error(
              parsed.error.issues[0]?.message ?? "Pengaturan tidak valid",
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
      "Pengaturan sudah dicek — lihat hasilnya di bawah.",
    );
    if (result) setValidationResult(result);
  }

  async function save() {
    if (format === null) return;
    const parsed = parsedConfiguration();
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(
              parsed.error.issues[0]?.message ?? "Pengaturan tidak valid",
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
        ? "Perubahan paksa disimpan dan dicatat."
        : "Pengaturan disimpan.",
    );
    if (result) {
      edited.current = false;
      setDirty(false);
      writeDraft(draftKey, null);
      setDraft(null);
      setConfiguration(result);
      setFormatSaved(true);
      setOverrideMode(false);
      setOverrideReason("");
    }
  }

  const { groupStage, scoring, standings, qualification, knockout, draw } =
    configuration;
  const orderingField = (
    <SelectField
      label="Urutan jadwal grup"
      hint="Menentukan urutan main pertandingan grup (lawan tetap sama). Otomatis: per putaran lintas grup — putaran 1 semua grup dulu, lalu putaran 2, agar tim tidak main dua kali berturut-turut. Manual: setelah fase grup aktif, Anda menyusun urutannya sendiri di tab Babak & undian. Jadwal otomatis mengikuti urutan ini."
      value={groupStage.orderingMethod}
      values={fixtureOrderingMethodSchema.options}
      onChange={(orderingMethod) =>
        update("groupStage", { ...groupStage, orderingMethod })
      }
    />
  );

  return (
    <div className="space-y-5">
      {draft ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <p className="min-w-0">
            <strong>Ada isian yang belum disimpan</strong> dari{" "}
            {new Date(draft.savedAt).toLocaleString("id-ID", {
              dateStyle: "medium",
              timeStyle: "short",
            })}
            . Pulihkan untuk melanjutkan, lalu simpan.
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                edited.current = true;
                setDirty(true);
                setConfiguration(draft.configuration);
                setFormat(draft.format);
                setValidationResult(null);
                setDraft(null);
              }}
            >
              Pulihkan isian
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="bg-white"
              onClick={() => {
                writeDraft(draftKey, null);
                setDraft(null);
              }}
            >
              Buang
            </Button>
          </div>
        </div>
      ) : null}
      <Card className="overflow-hidden rounded-3xl border-slate-200 shadow-sm">
        <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Settings2
                  aria-hidden="true"
                  className="size-5 text-brand-700"
                />
                Format & aturan
              </CardTitle>
              <CardDescription className="mt-2 max-w-2xl leading-relaxed">
                Tentukan alur pertandingan dan aturan kategori. Cek pratinjau
                untuk melihat dampaknya sebelum menyimpan.
              </CardDescription>
            </div>
            <Badge variant="outline">Versi {configuration.version}</Badge>
          </div>
          <ol
            aria-label="Langkah pengaturan"
            className="mt-5 grid gap-2 sm:grid-cols-3"
          >
            {["Pilih format", "Sesuaikan aturan", "Cek & simpan"].map(
              (step, index) => (
                <li
                  key={step}
                  className="flex items-center gap-3 rounded-xl border border-white bg-white/80 p-3 text-sm font-medium text-slate-700 shadow-sm"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-bold text-brand-800">
                    {index + 1}
                  </span>
                  {step}
                </li>
              ),
            )}
          </ol>
        </CardHeader>
        <CardContent className="space-y-6 p-4 sm:p-6">
          {!formatSaved && !imported && (
            <div
              role="alert"
              className="flex gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
            >
              <AlertTriangle className="mt-0.5 size-5 shrink-0" />
              <div>
                <p className="font-semibold">Format belum dipilih</p>
                <p className="mt-1">
                  Pilih format pertandingan di bawah, lalu klik{" "}
                  <strong>Simpan pengaturan</strong>. Undian dan babak baru bisa
                  dibuat setelah format disimpan.
                </p>
              </div>
            </div>
          )}
          {imported ? (
            <div role="note" className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm leading-relaxed text-sky-950">
              <p className="font-semibold">Kategori ini memakai jadwal impor PBSI</p>
              <p className="mt-1">
                Grup, undian, klasemen, dan bagan mengikuti Tournament Planner. Di sini hanya penilaian dan aturan skor per
                babak yang dipakai. Perubahan langsung berlaku untuk pertandingan yang belum dimulai; yang sedang atau
                sudah dimainkan tetap memakai aturannya.
              </p>
            </div>
          ) : null}
          {locked.size > 0 && !imported && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="text-sm font-semibold text-amber-900">
                Bagian yang terkunci
              </p>
              <p className="mt-1 text-xs leading-relaxed text-amber-800">
                Aturan ini sudah digunakan oleh babak yang berjalan. Perubahan
                paksa membutuhkan alasan dan akan dicatat.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[...locked].map((section) => (
                  <Badge key={section} variant="outline">
                    {SECTION_LABEL[section]}
                  </Badge>
                ))}
              </div>
              <label className="mt-3 flex items-center gap-2 text-sm text-amber-900">
                <input
                  type="checkbox"
                  checked={overrideMode}
                  onChange={(event) => setOverrideMode(event.target.checked)}
                />
                Ubah paksa (dicatat di log)
              </label>
              {overrideMode && (
                <div className="mt-3">
                  <Textarea
                    aria-label="Alasan perubahan paksa"
                    placeholder="Wajib diisi: alasan mengubah pengaturan yang terkunci"
                    value={overrideReason}
                    onChange={(event) => setOverrideReason(event.target.value)}
                  />
                </div>
              )}
            </div>
          )}
          {imported ? null : (
          <fieldset
            disabled={formatLocked}
            className="min-w-0 space-y-4 rounded-2xl border border-slate-200 bg-slate-50/50 p-4 sm:p-5"
          >
            <legend className="px-2 text-sm font-bold text-slate-900">
              Format pertandingan{formatLocked ? " · terkunci" : ""}
            </legend>
            <div
              role="radiogroup"
              aria-label="Format pertandingan"
              className="grid gap-3 md:grid-cols-3"
            >
              {FORMAT_OPTIONS.map((option) => {
                const selected = format === option.value;
                return (
                  <label
                    key={option.value}
                    className={cn(
                      "relative flex min-w-0 cursor-pointer gap-3 rounded-2xl border bg-white p-4 text-sm shadow-sm motion-safe:transition-all focus-within:ring-2 focus-within:ring-brand-500 focus-within:ring-offset-2",
                      selected
                        ? "border-brand-500 bg-brand-50 shadow-brand-900/5 ring-1 ring-brand-500"
                        : "border-slate-200 hover:border-brand-300 hover:shadow-md",
                      formatLocked && "cursor-default",
                    )}
                  >
                    <input
                      type="radio"
                      name="competition-format"
                      className="mt-1 size-4 shrink-0 accent-brand-600"
                      checked={selected}
                      onChange={() => chooseFormat(option.value)}
                    />
                    <span>
                      <span className="block font-semibold text-slate-900">
                        {competitionFormatLabel[option.value]}
                      </span>
                      <span className="mt-2 block text-xs leading-relaxed text-slate-600">
                        {option.description}
                      </span>
                      {selected && (
                        <span
                          aria-hidden="true"
                          className="mt-3 inline-flex items-center gap-1 rounded-full bg-brand-100 px-2 py-1 text-xs font-semibold text-brand-800"
                        >
                          <Check className="size-3" />
                          Dipilih
                        </span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="text-xs text-slate-500">
              {formatLocked
                ? "Format tidak bisa diubah karena babak sudah dimulai."
                : "Format bisa diganti selama undian belum dimulai."}
            </p>
          </fieldset>
          )}
          {format !== null && hasGroups && (
            <ConfigSection
              title="Fase grup"
              description="Cara tim dibagi ke grup setengah kompetisi."
              locked={disabled("groupStage")}
            >
              <Grid>
                <NumberField
                  label="Jumlah grup"
                  hint="Berapa grup (Grup A, B, …) untuk membagi tim."
                  value={groupStage.groupCount}
                  onChange={(groupCount) =>
                    update("groupStage", { ...groupStage, groupCount })
                  }
                />
                <NumberField
                  label="Tim per grup"
                  hint="Target jumlah tim tiap grup. 8 tim = 2 grup × 4."
                  value={groupStage.teamsPerGroup}
                  onChange={(teamsPerGroup) =>
                    update("groupStage", { ...groupStage, teamsPerGroup })
                  }
                />
                <NumberField
                  label="Bertemu tiap lawan"
                  hint="1 = setiap tim bertemu sekali (setengah kompetisi), 2 = dua kali."
                  value={groupStage.matchesPerOpponent}
                  onChange={(matchesPerOpponent) =>
                    update("groupStage", { ...groupStage, matchesPerOpponent })
                  }
                />
                <SelectField
                  label="Aturan ukuran grup"
                  hint="Ketat: jumlah tim harus pas grup × ukuran. Seimbang: ukuran grup boleh beda; grup awal menampung sisa tim."
                  value={groupStage.groupSizePolicy}
                  values={groupSizePolicySchema.options}
                  onChange={(groupSizePolicy) =>
                    update("groupStage", { ...groupStage, groupSizePolicy })
                  }
                />
                {disabled("groupStage") ? null : orderingField}
              </Grid>
            </ConfigSection>
          )}
          {/* Play order is a scheduling choice, so it stays open while the group stage runs. */}
          {format !== null && hasGroups && disabled("groupStage") ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
              <div className="max-w-md">{orderingField}</div>
              <p className="mt-2 text-xs leading-relaxed text-slate-500">
                Bisa diubah kapan saja, juga setelah undian. Kembali ke Otomatis langsung menyusun ulang nomor partai per
                putaran; jalankan lagi Jadwalkan otomatis di halaman Pertandingan agar jam ikut berubah.
              </p>
            </div>
          ) : null}
          {format !== null && category.teamMatchFormat !== "RELAY" && (
            <ConfigSection
              title="Penilaian"
              description="Cara memenangkan satu gim dan satu pertandingan."
              locked={disabled("scoring")}
            >
              <Grid>
                <NumberField
                  label="Jumlah gim (best of)"
                  hint="Harus ganjil. 3 = yang pertama menang 2 gim."
                  value={scoring.bestOf}
                  onChange={(bestOf) =>
                    update("scoring", { ...scoring, bestOf })
                  }
                />
                <NumberField
                  label="Poin untuk menang"
                  hint="Poin untuk memenangkan satu gim (bulu tangkis: 21)."
                  value={scoring.pointsToWin}
                  onChange={(pointsToWin) =>
                    update("scoring", { ...scoring, pointsToWin })
                  }
                />
                <NumberField
                  label="Selisih menang"
                  hint="Selisih poin untuk menutup gim (bulu tangkis: 2, jadi 21-20 lanjut)."
                  value={scoring.winBy}
                  onChange={(winBy) => update("scoring", { ...scoring, winBy })}
                />
                <NullableNumberField
                  label="Poin maksimal"
                  hint="Batas mutlak: yang pertama mencapai angka ini menang tanpa selisih (bulu tangkis: 30). Kosong = tanpa batas."
                  value={scoring.maxPoints}
                  onChange={(maxPoints) =>
                    update("scoring", { ...scoring, maxPoints })
                  }
                />
                <SelectField
                  label="Aturan walkover"
                  hint="Hasil yang dicatat jika satu tim tidak datang."
                  value={scoring.walkoverPolicy}
                  values={walkoverPolicySchema.options}
                  onChange={(walkoverPolicy) =>
                    update("scoring", { ...scoring, walkoverPolicy })
                  }
                />
                <SelectField
                  label="Aturan mundur (retired)"
                  hint="Nasib gim yang sudah dimainkan jika satu tim mundur di tengah pertandingan."
                  value={scoring.retirementPolicy}
                  values={retirementPolicySchema.options}
                  onChange={(retirementPolicy) =>
                    update("scoring", { ...scoring, retirementPolicy })
                  }
                />
              </Grid>
              <BooleanField
                label="Aturan khusus gim penentuan"
                hint="Target berbeda untuk gim terakhir, misalnya rubber game sampai 15."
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
                    label="Poin gim penentuan"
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
                    label="Selisih menang gim penentuan"
                    value={scoring.decidingSetRules.winBy}
                    onChange={(winBy) =>
                      update("scoring", {
                        ...scoring,
                        decidingSetRules: {
                          ...scoring.decidingSetRules!,
                          winBy,
                        },
                      })
                    }
                  />
                  <NullableNumberField
                    label="Poin maksimal gim penentuan"
                    hint="Kosong = tanpa batas."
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
          )}
          {imported && category.teamMatchFormat !== "RELAY" ? (
            <ConfigSection
              title="Aturan skor per babak"
              description="Babak gugur di file PBSI yang aturannya berbeda dari penilaian di atas, misalnya Semifinal dan Final best of 3. Putaran grup selalu memakai penilaian di atas."
              locked={false}
            >
              {legacyRoundOverrides(knockout.roundOverrides).length > 0 ? (
                // Rules saved under the app's bracket numbers (set before the import) never
                // reach an imported round: say so, and move them in one click.
                <div role="alert" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                  <p className="font-semibold">
                    {legacyRoundOverrides(knockout.roundOverrides).length} aturan belum berlaku untuk jadwal impor
                  </p>
                  <p>
                    Aturan ini tersimpan dengan nomor babak bagan aplikasi (babak 1, 2, …), mungkin diisi sebelum jadwal
                    diimpor. Babak di file PBSI tidak memakai nomor itu, jadi babak gugur masih memakai penilaian di atas.
                    Sesuaikan dihitung dari final: {importedRoundsPlan(knockout.roundOverrides)}.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => update("knockout", { ...knockout, roundOverrides: toImportedRounds(knockout.roundOverrides) })}
                  >
                    Sesuaikan ke babak impor
                  </Button>
                  <p className="text-xs text-amber-900">Setelah disesuaikan, simpan pengaturan agar berlaku.</p>
                </div>
              ) : null}
              <RoundOverridesEditor
                overrides={knockout.roundOverrides}
                defaults={scoring}
                // First round to final, as the editor expects; a new rule starts at the final.
                rounds={[...IMPORTED_KNOCKOUT_ROUNDS].reverse().map((round) => ({ roundNumber: round.roundNumber, label: round.label }))}
                description="Pilih babak yang aturannya berbeda. Babak yang tidak ditambahkan, dan kolom yang tidak dicentang, memakai penilaian di atas. Babak dikenali dari kolom Round di file (R32, QF, SF, F, …)."
                onChange={(roundOverrides) => update("knockout", { ...knockout, roundOverrides })}
              />
            </ConfigSection>
          ) : null}
          {format !== null && hasGroups && (
            <ConfigSection
              title="Klasemen dan penentu peringkat"
              description="Cara mengurutkan tabel klasemen grup."
              locked={disabled("standings")}
            >
              <Grid>
                <NumberField
                  label="Poin per menang"
                  hint="Poin klasemen untuk memenangkan pertandingan."
                  value={standings.pointsPerWin}
                  onChange={(pointsPerWin) =>
                    update("standings", { ...standings, pointsPerWin })
                  }
                />
                <NumberField
                  label="Poin per kalah"
                  hint="Poin klasemen untuk kalah (biasanya 0)."
                  value={standings.pointsPerLoss}
                  onChange={(pointsPerLoss) =>
                    update("standings", { ...standings, pointsPerLoss })
                  }
                />
                <SelectField
                  label="Jika tetap seri"
                  hint="Diputuskan admin: jika penentu peringkat tidak bisa memisahkan tim, proses berhenti sampai admin memutuskan. Undian: diputuskan dengan undian acak yang tercatat."
                  value={standings.unresolvedTiePolicy}
                  values={unresolvedTiePolicySchema.options}
                  onChange={(unresolvedTiePolicy) =>
                    update("standings", { ...standings, unresolvedTiePolicy })
                  }
                />
              </Grid>
              <BooleanField
                label="Hitung poin walkover"
                hint="Poin dari kemenangan walkover ikut dihitung di total dan selisih poin."
                value={standings.countWalkoverPoints}
                onChange={(countWalkoverPoints) =>
                  update("standings", { ...standings, countWalkoverPoints })
                }
              />
              <BooleanField
                label="Hitung poin pertandingan mundur"
                hint="Poin dari pertandingan yang berakhir karena mundur ikut dihitung."
                value={standings.countRetirementPoints}
                onChange={(countRetirementPoints) =>
                  update("standings", { ...standings, countRetirementPoints })
                }
              />
              <TieBreakerField
                label="Urutan penentu peringkat"
                hint="Nomor 1 diperiksa lebih dulu, lalu nomor berikutnya jika masih seri. Nomor mengikuti urutan Anda mencentang; hapus centang lalu pilih kembali untuk memindahkannya ke urutan terakhir."
                values={standings.tieBreakers}
                onChange={(tieBreakers) =>
                  update("standings", { ...standings, tieBreakers })
                }
              />
            </ConfigSection>
          )}
          {format === "GROUP_KNOCKOUT" && !imported && (
            <ConfigSection
              title="Kualifikasi"
              description="Siapa yang lolos dari grup ke babak gugur."
              locked={disabled("qualification")}
            >
              <Grid>
                <NumberField
                  label="Lolos per grup"
                  hint="Berapa tim teratas tiap grup yang lolos (2 = juara dan runner-up grup)."
                  value={qualification.topNPerGroup}
                  onChange={(topNPerGroup) =>
                    update("qualification", { ...qualification, topNPerGroup })
                  }
                />
                <NumberField
                  label="Jumlah peringkat ketiga terbaik"
                  hint="Berapa tim tambahan dari peringkat di bawah batas lolos (hanya jika “Ikutkan peringkat ketiga terbaik” aktif)."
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
                label="Ikutkan peringkat ketiga terbaik"
                hint="Isi bagan dengan tim terbaik dari peringkat tepat di bawah batas lolos, dibandingkan antar grup."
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
                label="Samakan grup yang ukurannya beda"
                hint="Jika ukuran grup berbeda, tim antar grup dibandingkan dengan rata-rata per pertandingan."
                value={qualification.normaliseAcrossUnequalGroups}
                onChange={(normaliseAcrossUnequalGroups) =>
                  update("qualification", {
                    ...qualification,
                    normaliseAcrossUnequalGroups,
                  })
                }
              />
              <TieBreakerField
                label="Pembanding peringkat ketiga terbaik"
                hint="Ukuran untuk mengurutkan tim tambahan antar grup (pertemuan langsung tidak bisa antar grup)."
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
          {format !== null && hasKnockout && (
            <ConfigSection
              title="Sistem gugur"
              description="Cara bagan gugur disusun."
              locked={disabled("knockout")}
            >
              <Grid>
                <SelectField
                  label="Ukuran bagan"
                  hint="Bulatkan: dibulatkan ke 2/4/8/16 dan sisanya bye. Harus pas: jumlah tim yang lolos harus sudah 2/4/8/16."
                  value={knockout.bracketSizePolicy}
                  values={bracketSizePolicySchema.options}
                  onChange={(bracketSizePolicy) =>
                    update("knockout", { ...knockout, bracketSizePolicy })
                  }
                />
                <SelectField
                  label="Penerima bye"
                  hint="Siapa yang lolos otomatis ke babak berikutnya jika bagan tidak penuh. Unggulan teratas: peringkat terbaik. Acak: diundi. Manual: Anda pilih timnya di tab Babak & undian sebelum menyusun bagan. Hanya berlaku jika ada bye (ukuran bagan dibulatkan)."
                  value={knockout.byePolicy}
                  values={byePolicySchema.options}
                  onChange={(byePolicy) =>
                    update("knockout", { ...knockout, byePolicy })
                  }
                />
                <SelectField
                  label="Penempatan di bagan"
                  hint="Silang antar grup: juara grup bertemu runner-up grup lain. Unggulan standar: unggulan 1 lawan unggulan terendah. Acak. Manual. Tim tetap bisa diatur manual di tab Babak & undian."
                  value={knockout.seedingStrategy}
                  values={seedingStrategySchema.options.filter(
                    (option) => hasGroups || option !== "CROSS_GROUP",
                  )}
                  onChange={(seedingStrategy) =>
                    update("knockout", { ...knockout, seedingStrategy })
                  }
                />
              </Grid>
              <BooleanField
                label="Perebutan juara 3"
                hint="Dua tim yang kalah di semifinal bertanding memperebutkan juara 3."
                value={knockout.thirdPlaceMatch}
                onChange={(thirdPlaceMatch) =>
                  update("knockout", { ...knockout, thirdPlaceMatch })
                }
              />
              <RoundOverridesEditor
                overrides={knockout.roundOverrides}
                defaults={scoring}
                rounds={knockoutRoundOptions(
                  configuration,
                  Number(previewTeams) || category.confirmedTeams,
                )}
                onChange={(roundOverrides) =>
                  update("knockout", { ...knockout, roundOverrides })
                }
              />
            </ConfigSection>
          )}
          {format !== null && hasGroups && (
            <ConfigSection
              title="Undian grup"
              description="Cara bawaan memasukkan tim ke grup. Tim tetap bisa diatur manual (seret & lepas) di tab Babak & undian."
              locked={disabled("draw")}
            >
              <Grid>
                <SelectField
                  label="Metode undian"
                  hint="Acak dengan unggulan: unggulan disebar ke grup berbeda dulu, sisanya acak. Acak penuh: semua acak. Manual: Anda menempatkan setiap tim."
                  value={draw.method}
                  values={drawMethodSchema.options}
                  onChange={(method) => update("draw", { ...draw, method })}
                />
                {/* Seeds only steer a seeded draw; the other methods ignore them. */}
                {draw.method === "RANDOM_SEEDED" && draw.useSeeds ? (
                  <NumberField
                    label="Jumlah unggulan"
                    hint={`Unggulan nomor 1 sampai ${draw.seedCount || "N"} disebar ke grup berbeda (urutan ular). Isi nomor unggulan per tim di tab Pendaftaran & tim. Paling banyak sama dengan jumlah grup agar tiap grup dapat satu.`}
                    value={draw.seedCount}
                    onChange={(seedCount) =>
                      update("draw", { ...draw, seedCount })
                    }
                  />
                ) : null}
              </Grid>
              {draw.method === "RANDOM_SEEDED" ? (
                <BooleanField
                  label="Pakai unggulan"
                  hint="Ikuti nomor unggulan yang diisi di tim (tab Pendaftaran & tim) saat undian. Tanpa ini, undian sama dengan acak penuh."
                  value={draw.useSeeds}
                  onChange={(useSeeds) => update("draw", { ...draw, useSeeds })}
                />
              ) : null}
              {draw.method === "MANUAL" ? (
                <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
                  Undian manual: Anda menempatkan setiap tim ke grup di tab
                  Babak &amp; undian. Unggulan dan pemisahan klub tidak dipakai.
                </p>
              ) : (
                <BooleanField
                  label="Pisahkan tim satu klub"
                  hint="Usahakan tim dari klub yang sama masuk grup berbeda (sebisanya, tidak pernah menggagalkan undian)."
                  value={draw.separateSameClub}
                  onChange={(separateSameClub) =>
                    update("draw", { ...draw, separateSameClub })
                  }
                />
              )}
            </ConfigSection>
          )}
          <Feedback
            error={mutation.error ?? validation.error}
            success={mutation.success ?? validation.success}
          />
          <div className="space-y-5 rounded-2xl border border-brand-200 bg-brand-50/50 p-4 sm:p-5">
            {imported ? null : (<>
            <div>
              <p className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <ClipboardCheck
                  aria-hidden="true"
                  className="size-5 text-brand-700"
                />
                Cek & pratinjau
              </p>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
                Masukkan jumlah tim untuk melihat pembagian grup, tim lolos,
                bye, dan jumlah pertandingan. Pratinjau memakai aturan yang
                sedang Anda edit dan belum menyimpan perubahan.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-full sm:w-52">
                <Field
                  label="Jumlah tim"
                  hint={`Terkonfirmasi sekarang: ${category.confirmedTeams}`}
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
                className="w-full bg-white sm:w-auto"
                disabled={
                  format === null || validation.pending || mutation.pending
                }
                onClick={() => void validate()}
              >
                {validation.pending ? "Mengecek…" : "Cek & pratinjau"}
              </Button>
            </div>
            {validationResult && <ValidationPlan result={validationResult} />}
            </>)}
            <div className="flex flex-col gap-4 border-t border-brand-200 pt-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  Simpan aturan kategori
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Pastikan format dan aturan sudah sesuai sebelum melanjutkan ke
                  babak & undian.
                </p>
              </div>
              {overrideMode ? (
                <ConfirmAction
                  label="Simpan perubahan paksa"
                  title="Ubah pengaturan yang terkunci?"
                  description="Server akan mengecek ulang perubahan, mencatat alasannya, dan menghitung ulang klasemen bila perlu."
                  pending={mutation.pending}
                  variant="destructive"
                  onConfirm={save}
                />
              ) : (
                <Button
                  className="w-full shrink-0 gap-2 shadow-sm sm:w-auto"
                  disabled={format === null || mutation.pending}
                  onClick={() => void save()}
                >
                  <Save aria-hidden="true" className="size-4" />
                  {mutation.pending ? "Menyimpan…" : "Simpan pengaturan"}
                </Button>
              )}
            </div>
            {format === null && (
              <p className="text-xs text-amber-800">
                Pilih format pertandingan dulu sebelum menyimpan.
              </p>
            )}
            {category.teamMatchFormat !== "RELAY" && (
              <ApplyScoringToAll
                api={api}
                categoryId={category.id}
                configuration={configuration}
                ready={!dirty && (formatSaved || imported)}
              />
            )}
          </div>
        </CardContent>
      </Card>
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
      className={cn(
        "min-w-0 space-y-5 rounded-2xl border p-4 shadow-sm sm:p-5",
        locked ? "border-slate-200 bg-slate-50" : "border-slate-200 bg-white",
      )}
    >
      <legend className="px-2 text-base font-bold text-slate-900">
        {title}
        {locked && (
          <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-1 align-middle text-xs font-medium text-slate-600">
            <LockKeyhole aria-hidden="true" className="size-3" />
            Terkunci
          </span>
        )}
      </legend>
      {description && (
        <p className="border-b border-slate-100 pb-4 text-sm leading-relaxed text-slate-500">
          {description}
        </p>
      )}
      {children}
    </fieldset>
  );
}
function Grid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid gap-x-5 gap-y-5 md:grid-cols-2 xl:grid-cols-3">
      {children}
    </div>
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
  hint = "Kosongkan jika tanpa batas",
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
    <div
      className={cn(
        "rounded-xl border p-3 motion-safe:transition-colors",
        value
          ? "border-brand-200 bg-brand-50/60"
          : "border-slate-200 bg-slate-50/60",
      )}
    >
      <label className="flex min-h-7 cursor-pointer items-center gap-3 text-sm font-medium text-slate-800">
        <input
          type="checkbox"
          className="size-4 shrink-0 accent-brand-600 disabled:cursor-not-allowed"
          checked={value}
          onChange={(event) => onChange(event.target.checked)}
        />
        {label}
      </label>
      {hint && (
        <p className="ml-7 mt-1 text-xs leading-relaxed text-slate-600">
          {hint}
        </p>
      )}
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
            {OPTION_LABEL[item] ?? item.replaceAll("_", " ")}
          </option>
        ))}
      </select>
    </Field>
  );
}
/** A checkbox-gated number input: unchecked means "not overridden" (`undefined`), not zero. */
function OptionalNumberField({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: number | undefined;
  /** What a freshly ticked override starts from — the category's own value, never 0. */
  fallback: number;
  onChange: (value: number | undefined) => void;
}) {
  const active = value !== undefined;
  return (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={active}
          onChange={(event) =>
            onChange(event.target.checked ? fallback : undefined)
          }
          aria-label={`Timpa ${label.toLowerCase()}`}
        />
        <Input
          type="number"
          disabled={!active}
          value={active ? value : ""}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      </div>
    </Field>
  );
}
/**
 * Like `OptionalNumberField`, but the overridden value itself may also be `null`
 * ("no cap") — distinct from the checkbox being off ("not overridden, use the
 * category default"). Checked + empty = `null`; checked + a number = that number.
 */
function OptionalNullableNumberField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | null | undefined;
  onChange: (value: number | null | undefined) => void;
}) {
  const active = value !== undefined;
  return (
    <Field label={label} hint="Dicentang lalu dikosongkan artinya tanpa batas.">
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={active}
          onChange={(event) =>
            onChange(event.target.checked ? null : undefined)
          }
          aria-label={`Timpa ${label.toLowerCase()}`}
        />
        <Input
          type="number"
          disabled={!active}
          value={active && value !== null ? value : ""}
          onChange={(event) =>
            onChange(
              event.target.value === "" ? null : Number(event.target.value),
            )
          }
        />
      </div>
    </Field>
  );
}
/**
 * Per-round scoring overrides (Phase 12.1). Rounds are counted from the start of the
 * bracket (1 = first knockout round); a round with no entry here uses the category's
 * default `scoring` unchanged. Each field here is independently optional — a row may
 * override only `pointsToWin` and leave `winBy`/`maxPoints`/`bestOf` at the default.
 */
function RoundOverridesEditor({
  overrides,
  defaults,
  rounds,
  description,
  onChange,
}: {
  overrides: readonly RoundScoringOverride[];
  /** The category's own scoring: what a newly ticked override starts from. */
  defaults: { bestOf: number; pointsToWin: number; winBy: number };
  /** The bracket's rounds by name, from the current settings and team count. */
  rounds: readonly KnockoutRoundOption[];
  /** Replaces the default explanation, which describes this app's own bracket. */
  description?: string;
  onChange: (overrides: RoundScoringOverride[]) => void;
}) {
  function updateRow(index: number, patch: Partial<RoundScoringOverride>) {
    onChange(
      overrides.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row,
      ),
    );
  }
  const used = new Set(overrides.map((row) => row.roundNumber));
  // Finals are what organisers usually lengthen, so a new row starts from the last
  // round without its own rules.
  const nextFree =
    [...rounds].reverse().find((round) => !used.has(round.roundNumber))
      ?.roundNumber ??
    overrides.reduce((max, row) => Math.max(max, row.roundNumber), 0) + 1;
  function addRow() {
    onChange([...overrides, { roundNumber: nextFree }]);
  }
  function removeRow(index: number) {
    onChange(overrides.filter((_row, rowIndex) => rowIndex !== index));
  }

  return (
    <div className="space-y-3 border-t border-slate-100 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold text-slate-800">
          Aturan skor per babak
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={addRow}
          disabled={
            rounds.length > 0 &&
            rounds.every((round) => used.has(round.roundNumber))
          }
        >
          Tambah babak
        </Button>
      </div>
      <p className="text-xs text-slate-500">
        {description ?? (<>
        Pilih babak yang aturannya berbeda, misalnya Semifinal dan Final
        dimainkan best of 3 sementara babak awal 1 gim. Babak yang tidak
        ditambahkan di sini memakai aturan penilaian di atas, begitu juga kolom
        yang tidak dicentang.
        {rounds.length > 0
          ? ` Dengan pengaturan sekarang, bagan gugur punya ${rounds.length} babak: ${rounds.map((round) => round.label.replace(/ \(babak \d+\)$/, "")).join(" → ")}.`
          : " Daftar babak muncul setelah jumlah grup dan tim lolos (atau jumlah tim pada pratinjau) terisi."}
        </>)}
      </p>
      {overrides.length === 0 && (
        <p className="text-xs text-slate-400">
          Belum ada aturan skor khusus untuk babak tertentu.
        </p>
      )}
      {overrides.map((row, index) => (
        <div
          key={index}
          className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2 xl:grid-cols-3"
        >
          <Field label="Babak">
            <select
              className={selectClassName}
              value={row.roundNumber}
              onChange={(event) =>
                updateRow(index, { roundNumber: Number(event.target.value) })
              }
            >
              {rounds.map((round) => (
                <option
                  key={round.roundNumber}
                  value={round.roundNumber}
                  disabled={
                    round.roundNumber !== row.roundNumber &&
                    used.has(round.roundNumber)
                  }
                >
                  {round.label}
                </option>
              ))}
              {rounds.some(
                (round) => round.roundNumber === row.roundNumber,
              ) ? null : (
                <option value={row.roundNumber}>
                  Babak {row.roundNumber} (tidak ada di bagan sekarang)
                </option>
              )}
            </select>
          </Field>
          <OptionalNumberField
            label="Best of"
            fallback={defaults.bestOf}
            value={row.bestOf}
            onChange={(bestOf) => updateRow(index, { bestOf })}
          />
          <OptionalNumberField
            label="Poin menang"
            fallback={defaults.pointsToWin}
            value={row.pointsToWin}
            onChange={(pointsToWin) => updateRow(index, { pointsToWin })}
          />
          <OptionalNumberField
            label="Selisih menang"
            fallback={defaults.winBy}
            value={row.winBy}
            onChange={(winBy) => updateRow(index, { winBy })}
          />
          <OptionalNullableNumberField
            label="Poin maksimal"
            value={row.maxPoints}
            onChange={(maxPoints) => updateRow(index, { maxPoints })}
          />
          <div className="flex items-end sm:col-span-2 xl:col-span-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => removeRow(index)}
            >
              Hapus babak ini
            </Button>
          </div>
        </div>
      ))}
    </div>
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
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border p-3 text-xs motion-safe:transition-colors",
                position !== -1
                  ? "border-brand-200 bg-brand-50 text-brand-950"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
              )}
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-brand-600"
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
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-brand-700 text-[10px] font-bold text-white">
                  {position + 1}
                </span>
              )}
              {TIE_BREAKER_LABEL[item]}
            </label>
          );
        })}
      </div>
    </Field>
  );
}
function ValidationPlan({ result }: { result: ConfigurationValidationResult }) {
  return (
    <Card
      role="status"
      className={cn(
        "rounded-2xl shadow-sm",
        result.valid ? "border-brand-200" : "border-red-200",
      )}
    >
      <CardHeader>
        <CardTitle>
          {result.valid ? "Pengaturan valid" : "Pengaturan perlu diperbaiki"}
        </CardTitle>
        <CardDescription>
          Hasil simulasi untuk jumlah tim yang Anda masukkan. Klik Simpan
          pengaturan untuk menyimpan aturan ini.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {result.plan && (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Plan
              label="Ukuran grup"
              value={result.plan.groupSizes.join(", ") || "Tidak ada"}
            />
            <Plan label="Tim lolos" value={result.plan.totalQualifiers} />
            <Plan label="Ukuran bagan" value={result.plan.bracketSize} />
            <Plan label="Bye" value={result.plan.byeCount} />
            <Plan
              label="Pertandingan grup"
              value={result.plan.totalGroupMatches}
            />
            <Plan
              label="Pertandingan gugur"
              value={result.plan.totalKnockoutMatches}
            />
          </div>
        )}
        {result.errors.map((issue) => (
          <p
            key={`${issue.field}-${issue.message}`}
            className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"
          >
            <span className="font-semibold">Perlu diperbaiki: </span>
            {issue.message}
          </p>
        ))}
        {result.warnings.map((issue) => (
          <p
            key={`${issue.field}-${issue.message}`}
            className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
          >
            <span className="font-semibold">Perhatian: </span>
            {issue.message}
          </p>
        ))}
      </CardContent>
    </Card>
  );
}
function Plan({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50 p-3 sm:p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 break-words text-xl font-bold tabular-nums text-slate-900">
        {value}
      </p>
    </div>
  );
}
