"use client";

import type {
  ShuttleBilling,
  ShuttleMatchRow,
  ShuttleReport,
  ShuttleRules,
  ShuttleTeamRow,
} from "@tournament/contracts";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useDeferredValue, useMemo, useState, type FormEvent } from "react";

import { ConfirmAction, ReasonAction } from "@/components/admin/confirm-action";
import { errorMessage } from "@/components/admin/feedback";
import { TournamentPicker } from "@/components/admin/tournament-picker";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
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
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { downloadXlsx, safeFileName } from "@/lib/export/xlsx";
import { cn } from "@/lib/utils";

const rupiah = (value: number) =>
  `Rp ${new Intl.NumberFormat("id-ID").format(value)}`;
const shuttleCount = (value: number) =>
  new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 }).format(value);
const BILLING_LABEL: Record<ShuttleBilling, string> = {
  SPLIT: "Dibagi dua",
  LOSER: "Ditanggung yang kalah",
};
const SELECT =
  "h-10 w-full cursor-pointer rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-brand-500";

/** Case and accent blind, so "komang" finds "Kōmang". */
const normalize = (value: string) =>
  value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("id-ID").trim();
/** Every word typed must appear somewhere in the text. */
const matchesSearch = (words: string[], ...texts: (string | null | undefined)[]) => {
  if (words.length === 0) return true;
  const text = normalize(texts.filter(Boolean).join(" "));
  return words.every((word) => text.includes(word));
};

/** Shown while a filtered list catches up with the controls. */
function Filtering() {
  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-800">
      <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
      Memfilter…
    </span>
  );
}

/** A finished match the desk still has to confirm. */
const needsValidation = (match: ShuttleMatchRow) =>
  match.status === "COMPLETED" && !match.walkover && !match.verified;

/** An amount that is only an estimate while the team still has matches to validate. */
const estimated = (value: number, final: boolean) => (final ? rupiah(value) : `±${rupiah(value)}`);

type Step = "validasi" | "tagihan";

/** One step of the recap, drawn as a big numbered card so it reads as the thing to click. */
function StepTab({
  value,
  number,
  done,
  title,
  note,
  warn = false,
}: {
  value: Step;
  number: number;
  done: boolean;
  title: string;
  note: string;
  warn?: boolean;
}) {
  return (
    <TabsTrigger
      value={value}
      className="group h-auto cursor-pointer items-center justify-start gap-3 whitespace-normal rounded-2xl border-2 border-slate-200 bg-white px-4 py-3 text-left text-slate-900 shadow-sm hover:border-slate-300 hover:bg-slate-50 data-[state=active]:border-brand-600 data-[state=active]:bg-brand-50 data-[state=active]:shadow-md"
    >
      <span
        aria-hidden="true"
        className="grid size-9 shrink-0 place-items-center rounded-full bg-slate-200 text-base font-black text-slate-600 group-data-[state=active]:bg-brand-600 group-data-[state=active]:text-white"
      >
        {done ? <CheckCircle2 className="size-5" /> : number}
      </span>
      <span className="min-w-0">
        <span className="block text-base font-bold">{title}</span>
        <span
          className={cn(
            "block text-xs font-medium",
            warn ? "text-amber-700" : "text-slate-500",
          )}
        >
          {note}
        </span>
      </span>
    </TabsTrigger>
  );
}

/** A row of filter buttons, one of them always on, each with how many it would show. */
function FilterChips<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; count?: number }[];
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-8 cursor-pointer rounded-full border px-3 text-sm font-medium",
            value === option.value
              ? "border-brand-600 bg-brand-600 text-white"
              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
          )}
        >
          {option.label}
          {option.count === undefined ? null : (
            <span className="ml-1.5 tabular-nums opacity-80">{option.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}

export function paymentStatus(
  team: Pick<ShuttleTeamRow, "charge" | "paid" | "balance">,
): { label: string; tone: string } {
  if (team.charge === 0 && team.paid === 0)
    return {
      label: "Tidak ada tagihan",
      tone: "border-slate-200 bg-slate-50 text-slate-600",
    };
  if (team.balance > 0)
    return {
      label: team.paid > 0 ? "Kurang bayar" : "Belum lunas",
      tone: "border-amber-200 bg-amber-50 text-amber-800",
    };
  if (team.balance < 0)
    return {
      label: "Lebih bayar",
      tone: "border-sky-200 bg-sky-50 text-sky-800",
    };
  return {
    label: "Lunas",
    tone: "border-brand-200 bg-brand-50 text-brand-800",
  };
}

export function ShuttlesView() {
  const tournamentId = useSearchParams().get("tournamentId");
  return (
    <>
      <PageHeading
        eyebrow="Operasional turnamen"
        title="Rekap kok"
        description="Kok yang dicatat wasit per partai, validasi meja, tagihan kelebihan kok, dan pembayarannya."
      />
      {tournamentId ? (
        <Shuttles tournamentId={tournamentId} />
      ) : (
        <TournamentPicker
          description="Pilih turnamen yang kok-nya ingin direkap."
          linkFor={(id) => `/admin/shuttles?tournamentId=${id}`}
        />
      )}
    </>
  );
}

export function Shuttles({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const tournament = useAdminResource(
    () => adminApi.tournaments.get(api, tournamentId),
    [api, tournamentId],
  );
  const report = useAdminResource(
    () => adminApi.shuttles.report(api, tournamentId),
    [api, tournamentId],
  );
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  // Null follows the work: validation while matches wait for it, billing after.
  const [step, setStep] = useState<Step | null>(null);
  // The controls answer at once; the tables follow in the background, with a notice.
  const shownCategory = useDeferredValue(category);
  const shownSearch = useDeferredValue(search);
  const filtering = shownCategory !== category || shownSearch !== search;
  const words = normalize(shownSearch).split(/\s+/).filter(Boolean);

  if (!report.data)
    return report.error ? (
      <ErrorState description={errorMessage(report.error)} />
    ) : (
      <LoadingState label="Memuat rekap kok…" />
    );
  const data = report.data;
  const names = new Map(data.categories.map((entry) => [entry.id, entry.name]));
  const reload = () => void report.reload();
  const toValidate = data.matches.filter(needsValidation).length;
  const activeStep: Step = step ?? (toValidate > 0 ? "validasi" : "tagihan");
  const readyToBill = data.teams.filter((team) => team.unverified === 0 && team.balance > 0).length;

  return (
    <div className="space-y-5">
      {tournament.data ? (
        <p className="text-sm text-slate-600">{tournament.data.name}</p>
      ) : null}
      <RulesCard tournamentId={tournamentId} report={data} onSaved={reload} />
      {data.rules !== null ? (
        <ResetRecap
          tournamentId={tournamentId}
          tournamentName={tournament.data?.name ?? null}
          report={data}
          onDone={reload}
        />
      ) : null}
      {data.rules === null ? null : (
        <>
          <Summary report={data} />
          <div className="flex flex-wrap items-end justify-between gap-3">
            <label className="grid gap-1 text-sm font-medium text-slate-700 sm:w-72">
              Kategori
              <select
                aria-label="Filter kategori"
                className={SELECT}
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              >
                <option value="">Semua kategori</option>
                {data.categories.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid min-w-0 flex-1 gap-1 text-sm font-medium text-slate-700 sm:max-w-sm">
              Cari nama
              <span className="relative block">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-4 text-slate-400" />
                <Input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Nama pemain, tim, atau nomor partai"
                  className="h-10 pl-9 pr-9"
                />
                {search ? (
                  <button
                    type="button"
                    aria-label="Hapus pencarian"
                    onClick={() => setSearch("")}
                    className="absolute right-2 top-2 grid size-6 cursor-pointer place-items-center rounded-md text-slate-500 hover:bg-slate-100"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                ) : null}
              </span>
            </label>
            {filtering ? <Filtering /> : null}
            <Button
              className="sm:ml-auto"
              variant="outline"
              onClick={() =>
                exportReport(data, tournament.data?.name ?? "Turnamen")
              }
            >
              <Download aria-hidden="true" className="size-4" />
              Unduh Excel
            </Button>
          </div>
          <Tabs value={activeStep} onValueChange={(value) => setStep(value as Step)}>
            <TabsList className="grid h-auto w-full grid-cols-1 gap-3 bg-transparent p-0 sm:grid-cols-2">
              <StepTab
                value="validasi"
                number={1}
                done={toValidate === 0}
                title="Validasi kok"
                note={toValidate > 0 ? `${toValidate} partai belum divalidasi` : "Semua partai sudah divalidasi"}
                warn={toValidate > 0}
              />
              <StepTab
                value="tagihan"
                number={2}
                done={false}
                title="Tagihan & pembayaran"
                note={readyToBill > 0 ? `${readyToBill} tim siap ditagih` : "Tagihan final setelah partai divalidasi"}
              />
            </TabsList>
            <div
              aria-busy={filtering}
              className={cn("motion-safe:transition-opacity", filtering && "opacity-50 motion-safe:delay-100")}
            >
              <TabsContent value="validasi">
                <MatchesTable
                  report={data}
                  category={shownCategory}
                  words={words}
                  categories={names}
                  onChanged={reload}
                />
              </TabsContent>
              <TabsContent value="tagihan">
                <TeamsTable
                  tournamentId={tournamentId}
                  report={data}
                  category={shownCategory}
                  words={words}
                  categories={names}
                  onChanged={reload}
                  onReview={(name) => {
                    setSearch(name);
                    setStep("validasi");
                  }}
                />
              </TabsContent>
            </div>
          </Tabs>
        </>
      )}
    </div>
  );
}

/**
 * Empties the recap after a test run on the real tournament: counts, validations and
 * payments. Scores, results and the rules stay. Asks for a reason and the tournament's name.
 */
function ResetRecap({
  tournamentId,
  tournamentName,
  report,
  onDone,
}: {
  tournamentId: string;
  tournamentName: string | null;
  report: ShuttleReport;
  onDone: () => void;
}) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const counted = report.matches.filter((match) => match.used > 0 || match.verified).length;
  if (tournamentName === null) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50/60 px-4 py-3">
      <p className="text-sm text-red-950">
        <span className="font-semibold">Kosongkan rekap kok</span> · {counted} partai berisi hitungan kok, {report.payments.length} pembayaran.
        <span className="block text-xs text-red-900/80">Untuk membersihkan sisa uji coba. Skor, hasil pertandingan, dan aturan kok tidak berubah.</span>
      </p>
      <ReasonAction
        label="Kosongkan rekap kok"
        title="Kosongkan rekap kok turnamen ini?"
        description={`Semua hitungan dan validasi kok di setiap partai kembali kosong, dan ${report.payments.length} pembayaran dihapus permanen. Skor, hasil, dan aturan kok tidak berubah. Alasannya dicatat di log.`}
        variant="destructive"
        confirmText={tournamentName}
        pending={mutation.pending}
        onConfirm={async (reason) => {
          const result = await mutation.run(
            () => adminApi.shuttles.reset(api, tournamentId, reason),
            "Rekap kok dikosongkan.",
          );
          if (result) onDone();
        }}
      />
    </div>
  );
}

function Summary({ report }: { report: ShuttleReport }) {
  const charge = report.teams.reduce((sum, team) => sum + team.charge, 0);
  const paid = report.payments.reduce(
    (sum, payment) => sum + payment.amount,
    0,
  );
  const outstanding = report.teams.reduce(
    (sum, team) => sum + Math.max(0, team.balance),
    0,
  );
  const unverified = report.matches.filter(needsValidation).length;
  const items = [
    { label: unverified > 0 ? "Total tagihan (perkiraan)" : "Total tagihan", value: estimated(charge, unverified === 0) },
    { label: "Sudah dibayar", value: rupiah(paid) },
    { label: "Belum dibayar", value: estimated(outstanding, unverified === 0) },
    { label: "Partai belum divalidasi", value: String(unverified) },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map((item) => (
        <div
          key={item.label}
          className="rounded-2xl border border-slate-200 bg-white p-4"
        >
          <dt className="text-xs font-medium text-slate-500">{item.label}</dt>
          <dd className="mt-1 text-xl font-bold tabular-nums text-slate-950">
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function RulesCard({
  tournamentId,
  report,
  onSaved,
}: {
  tournamentId: string;
  report: ShuttleReport;
  onSaved: () => void;
}) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const [enabled, setEnabled] = useState(report.rules !== null);
  const [free, setFree] = useState(String(report.rules?.freePerMatch ?? 2));
  const [price, setPrice] = useState(
    String(report.rules?.pricePerShuttle ?? 0),
  );
  const [billing, setBilling] = useState<ShuttleBilling>(
    report.rules?.billing ?? "SPLIT",
  );
  const [showCategories, setShowCategories] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const rules: ShuttleRules | null = enabled
      ? { freePerMatch: Number(free), pricePerShuttle: Number(price), billing }
      : null;
    if (
      rules &&
      (!Number.isInteger(rules.freePerMatch) ||
        rules.freePerMatch < 0 ||
        rules.freePerMatch > 20)
    )
      return void mutation.run(
        () => Promise.reject(new Error("Kok gratis harus 0–20.")),
        "",
      );
    if (
      rules &&
      (!Number.isInteger(rules.pricePerShuttle) || rules.pricePerShuttle < 0)
    )
      return void mutation.run(
        () =>
          Promise.reject(
            new Error("Harga kok harus angka rupiah tanpa titik."),
          ),
        "",
      );
    const result = await mutation.run(
      () => adminApi.shuttles.updateRules(api, tournamentId, rules),
      enabled ? "Aturan kok disimpan." : "Penghitungan kok dimatikan.",
    );
    if (result) onSaved();
  }

  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle>Aturan kok</CardTitle>
        <CardDescription>
          Berlaku per partai (setiap partai beregu dihitung sendiri). Kok
          pertama terhitung saat pertandingan dimulai; walkover tidak dihitung.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={save} className="space-y-4">
          <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
            <input
              type="checkbox"
              className="size-4"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            Hitung pemakaian kok di turnamen ini
          </label>
          {enabled ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="grid gap-1 text-sm font-medium text-slate-700">
                Kok gratis per partai
                <Input
                  type="number"
                  min={0}
                  max={20}
                  inputMode="numeric"
                  value={free}
                  onChange={(event) => setFree(event.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm font-medium text-slate-700">
                Harga per kok (Rp)
                <Input
                  type="number"
                  min={0}
                  step={500}
                  inputMode="numeric"
                  value={price}
                  onChange={(event) => setPrice(event.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm font-medium text-slate-700">
                Kelebihan kok ditanggung
                <select
                  className={SELECT}
                  value={billing}
                  onChange={(event) =>
                    setBilling(event.target.value as ShuttleBilling)
                  }
                >
                  <option value="SPLIT">{BILLING_LABEL.SPLIT}</option>
                  <option value="LOSER">{BILLING_LABEL.LOSER}</option>
                </select>
              </label>
            </div>
          ) : null}
          <Button type="submit" disabled={mutation.pending}>
            Simpan aturan kok
          </Button>
        </form>
        {report.rules !== null && report.categories.length > 0 ? (
          <div className="border-t border-slate-100 pt-3">
            <button
              type="button"
              className="flex cursor-pointer items-center gap-1 text-sm font-semibold text-brand-800"
              aria-expanded={showCategories}
              onClick={() => setShowCategories(!showCategories)}
            >
              {showCategories ? (
                <ChevronUp aria-hidden="true" className="size-4" />
              ) : (
                <ChevronDown aria-hidden="true" className="size-4" />
              )}
              Aturan per kategori (
              {
                report.categories.filter((entry) => entry.override !== null)
                  .length
              }{" "}
              khusus)
            </button>
            {showCategories ? (
              <ul className="mt-3 space-y-2">
                {report.categories.map((entry) => (
                  <CategoryRule
                    key={entry.id}
                    category={entry}
                    rules={report.rules!}
                    onSaved={onSaved}
                  />
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function CategoryRule({
  category,
  rules,
  onSaved,
}: {
  category: ShuttleReport["categories"][number];
  rules: ShuttleRules;
  onSaved: () => void;
}) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const [own, setOwn] = useState(category.override !== null);
  const [free, setFree] = useState(
    String(category.override?.freePerMatch ?? rules.freePerMatch),
  );
  const [price, setPrice] = useState(
    String(category.override?.pricePerShuttle ?? rules.pricePerShuttle),
  );

  async function save() {
    const override = own
      ? { freePerMatch: Number(free), pricePerShuttle: Number(price) }
      : null;
    const result = await mutation.run(
      () => adminApi.shuttles.updateCategory(api, category.id, override),
      `Aturan kok ${category.name} disimpan.`,
    );
    if (result) onSaved();
  }

  return (
    <li className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 p-3">
      <div className="min-w-40 flex-1">
        <p className="font-semibold text-slate-900">{category.name}</p>
        <label className="mt-1 flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            className="size-4"
            checked={own}
            onChange={(event) => setOwn(event.target.checked)}
            aria-label={`Aturan khusus ${category.name}`}
          />
          Aturan khusus (selain itu ikut turnamen: {rules.freePerMatch} gratis,{" "}
          {rupiah(rules.pricePerShuttle)})
        </label>
      </div>
      {own ? (
        <>
          <label className="grid w-28 gap-1 text-xs font-medium text-slate-600">
            Gratis
            <Input
              type="number"
              min={0}
              max={20}
              value={free}
              onChange={(event) => setFree(event.target.value)}
              aria-label={`Kok gratis ${category.name}`}
            />
          </label>
          <label className="grid w-36 gap-1 text-xs font-medium text-slate-600">
            Harga (Rp)
            <Input
              type="number"
              min={0}
              step={500}
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              aria-label={`Harga kok ${category.name}`}
            />
          </label>
        </>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        disabled={mutation.pending}
        onClick={() => void save()}
      >
        Simpan
      </Button>
    </li>
  );
}

type TeamFilter = "semua" | "siap" | "menunggu" | "lunas";
const TEAM_FILTERS: Record<TeamFilter, (team: ShuttleTeamRow) => boolean> = {
  semua: () => true,
  // Every match validated and something still owed.
  siap: (team) => team.unverified === 0 && team.balance > 0,
  menunggu: (team) => team.unverified > 0,
  lunas: (team) => team.unverified === 0 && team.balance <= 0,
};

function TeamsTable({
  tournamentId,
  report,
  category,
  words,
  categories,
  onChanged,
  onReview,
}: {
  tournamentId: string;
  report: ShuttleReport;
  category: string;
  /** What was typed in "Cari nama", split into words. */
  words: string[];
  categories: Map<string, string>;
  onChanged: () => void;
  /** Goes to the validation step for this team's matches. */
  onReview: (teamName: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<TeamFilter>("semua");
  const inScope = report.teams.filter(
    (team) =>
      (category === "" || team.categoryId === category) &&
      matchesSearch(words, team.name),
  );
  const count = (value: TeamFilter) => inScope.filter(TEAM_FILTERS[value]).length;
  const rows = inScope.filter(TEAM_FILTERS[filter]);
  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle>Tagihan per tim / pasangan</CardTitle>
        <CardDescription>
          Dari pertandingan yang sudah selesai. Tagihan tim yang partainya belum
          divalidasi baru perkiraan (tanda ±) dan belum bisa dilunasi. Buka
          baris untuk rincian dan mencatat pembayaran.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <FilterChips
          label="Filter tagihan"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "semua", label: "Semua", count: count("semua") },
            { value: "siap", label: "Siap ditagih", count: count("siap") },
            { value: "menunggu", label: "Menunggu validasi", count: count("menunggu") },
            { value: "lunas", label: "Lunas", count: count("lunas") },
          ]}
        />
        {rows.length === 0 ? (
          <EmptyState
            title={words.length > 0 ? "Tidak ditemukan" : filter !== "semua" ? "Tidak ada tim di filter ini" : "Belum ada tagihan"}
            description={words.length > 0 ? "Tidak ada tim atau pasangan dengan nama itu." : filter !== "semua" ? "Pilih filter lain untuk melihat tim lainnya." : "Tagihan muncul setelah ada pertandingan selesai."}
          />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tim / pasangan</TableHead>
                  <TableHead className="text-right">Main</TableHead>
                  <TableHead className="text-right">Kok terpakai</TableHead>
                  <TableHead className="text-right">Kok berbayar</TableHead>
                  <TableHead className="text-right">Tagihan</TableHead>
                  <TableHead className="text-right">Dibayar</TableHead>
                  <TableHead className="text-right">Sisa</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((team) => {
                  const status = paymentStatus(team);
                  const expanded = open === team.teamId;
                  return [
                    <TableRow key={team.teamId}>
                      <TableCell>
                        <button
                          type="button"
                          className="flex cursor-pointer items-center gap-1 text-left font-semibold text-slate-900 hover:underline"
                          aria-expanded={expanded}
                          onClick={() => setOpen(expanded ? null : team.teamId)}
                        >
                          {expanded ? (
                            <ChevronUp
                              aria-hidden="true"
                              className="size-4 shrink-0"
                            />
                          ) : (
                            <ChevronDown
                              aria-hidden="true"
                              className="size-4 shrink-0"
                            />
                          )}
                          {team.name}
                        </button>
                        <p className="pl-5 text-xs text-slate-500">
                          {categories.get(team.categoryId)}
                        </p>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {team.matches}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {team.shuttles}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {shuttleCount(team.excessShare)}
                      </TableCell>
                      <TableCell
                        className={cn("whitespace-nowrap text-right tabular-nums", team.unverified > 0 && "text-slate-500")}
                        title={team.unverified > 0 ? "Perkiraan: masih ada partai yang belum divalidasi" : undefined}
                      >
                        {estimated(team.charge, team.unverified === 0)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {rupiah(team.paid)}
                      </TableCell>
                      <TableCell
                        className={cn("whitespace-nowrap text-right font-semibold tabular-nums", team.unverified > 0 && "font-normal text-slate-500")}
                        title={team.unverified > 0 ? "Perkiraan: masih ada partai yang belum divalidasi" : undefined}
                      >
                        {estimated(team.balance, team.unverified === 0)}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline" className={status.tone}>
                            {status.label}
                          </Badge>
                          {team.unverified > 0 ? (
                            <Badge variant="outline" className="border-amber-300 bg-amber-100 text-amber-900">
                              Sementara
                            </Badge>
                          ) : team.matches > 0 ? (
                            <Badge variant="outline" className="border-brand-200 bg-brand-50 text-brand-800">
                              Final
                            </Badge>
                          ) : null}
                          {team.balance > 0 ? (
                            <SettleButton
                              tournamentId={tournamentId}
                              team={team}
                              onChanged={onChanged}
                            />
                          ) : null}
                        </div>
                        {team.unverified > 0 ? (
                          <p className="mt-1 text-xs text-amber-700">
                            <span>{team.unverified} partai belum divalidasi</span>
                            {" · "}
                            <button
                              type="button"
                              className="cursor-pointer font-semibold underline"
                              onClick={() => onReview(team.name)}
                            >
                              Validasi dulu
                            </button>
                          </p>
                        ) : null}
                      </TableCell>
                    </TableRow>,
                    expanded ? (
                      <TableRow
                        key={`${team.teamId}-detail`}
                        className="bg-slate-50/70 hover:bg-slate-50/70"
                      >
                        <TableCell colSpan={8}>
                          <TeamDetail
                            tournamentId={tournamentId}
                            team={team}
                            report={report}
                            onChanged={onChanged}
                          />
                        </TableCell>
                      </TableRow>
                    ) : null,
                  ];
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** "Lunas" on the row itself: records the whole balance as paid, after one confirmation. */
function SettleButton({
  tournamentId,
  team,
  onChanged,
}: {
  tournamentId: string;
  team: ShuttleTeamRow;
  onChanged: () => void;
}) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  if (team.unverified > 0)
    return (
      <Button
        size="sm"
        variant="outline"
        disabled
        title={`Validasi ${team.unverified} partai dulu, supaya tagihannya final.`}
      >
        Lunas
      </Button>
    );
  return (
    <ConfirmAction
      label="Lunas"
      title={`Tandai ${team.name} lunas?`}
      description={`Dicatat pembayaran ${rupiah(team.balance)} (sisa tagihan) dengan catatan "Lunas". Pembayaran yang salah bisa dihapus dari rincian tim.`}
      pending={mutation.pending}
      variant="outline"
      onConfirm={async () => {
        const result = await mutation.run(
          () =>
            adminApi.shuttles.pay(api, tournamentId, {
              teamId: team.teamId,
              amount: team.balance,
              note: "Lunas",
            }),
          `${team.name} lunas.`,
        );
        if (result) onChanged();
      }}
    />
  );
}

function TeamDetail({
  tournamentId,
  team,
  report,
  onChanged,
}: {
  tournamentId: string;
  team: ShuttleTeamRow;
  report: ShuttleReport;
  onChanged: () => void;
}) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const [amount, setAmount] = useState(String(Math.max(team.balance, 0)));
  const [note, setNote] = useState("");
  const played = report.matches.filter(
    (match) =>
      match.status === "COMPLETED" &&
      !match.walkover &&
      (match.home?.teamId === team.teamId ||
        match.away?.teamId === team.teamId),
  );
  const payments = report.payments.filter(
    (payment) => payment.teamId === team.teamId,
  );

  async function pay(value: number) {
    if (!Number.isInteger(value) || value < 1)
      return void mutation.run(
        () => Promise.reject(new Error("Isi jumlah pembayaran dalam rupiah.")),
        "",
      );
    const result = await mutation.run(
      () =>
        adminApi.shuttles.pay(api, tournamentId, {
          teamId: team.teamId,
          amount: value,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      `Pembayaran ${team.name} dicatat.`,
    );
    if (result) {
      setNote("");
      onChanged();
    }
  }

  async function remove(paymentId: string) {
    const result = await mutation.run(
      () => adminApi.shuttles.deletePayment(api, tournamentId, paymentId),
      "Pembayaran dihapus.",
    );
    if (result) onChanged();
  }

  return (
    <div className="grid gap-4 py-2 lg:grid-cols-2">
      <div>
        <p className="mb-2 text-sm font-semibold text-slate-800">
          Rincian partai
        </p>
        <ul className="space-y-1 text-sm">
          {played.map((match) => {
            const home = match.home?.teamId === team.teamId;
            const opponent = home ? match.away?.name : match.home?.name;
            const charge = home ? match.homeCharge : match.awayCharge;
            return (
              <li
                key={match.matchId}
                className="flex flex-wrap justify-between gap-2 rounded-lg bg-white px-3 py-2"
              >
                <span>
                  #{match.matchNumber}
                  {match.rubberNumber ? `·${match.rubberNumber}` : ""} vs{" "}
                  {opponent ?? "-"} · {match.used} kok
                  {match.verified ? "" : " (belum divalidasi)"}
                </span>
                <span className="font-semibold tabular-nums">
                  {rupiah(charge)}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="space-y-3">
        <p className="text-sm font-semibold text-slate-800">Pembayaran</p>
        {payments.length === 0 ? (
          <p className="text-sm text-slate-500">Belum ada pembayaran.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {payments.map((payment) => (
              <li
                key={payment.id}
                className="flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2"
              >
                <span>
                  {new Date(payment.createdAt).toLocaleString("id-ID", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                  {payment.note ? ` · ${payment.note}` : ""}
                </span>
                <span className="flex items-center gap-2">
                  <span className="font-semibold tabular-nums">
                    {rupiah(payment.amount)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Hapus pembayaran ${rupiah(payment.amount)}`}
                    disabled={mutation.pending}
                    onClick={() => void remove(payment.id)}
                    className="cursor-pointer rounded p-1 text-slate-500 hover:text-red-700"
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {team.balance > 0 && team.unverified === 0 ? (
          <Button
            size="sm"
            disabled={mutation.pending}
            onClick={() => void pay(team.balance)}
          >
            <CheckCircle2 aria-hidden="true" className="size-4" />
            Tandai lunas ({rupiah(team.balance)})
          </Button>
        ) : team.balance > 0 ? (
          <p className="text-xs text-amber-700">
            Tagihan masih perkiraan: validasi {team.unverified} partai dulu sebelum menandai lunas. Pembayaran
            sebagian tetap bisa dicatat di bawah.
          </p>
        ) : null}
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid w-36 gap-1 text-xs font-medium text-slate-600">
            Jumlah (Rp)
            <Input
              type="number"
              min={1}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              aria-label={`Jumlah pembayaran ${team.name}`}
            />
          </label>
          <label className="grid min-w-32 flex-1 gap-1 text-xs font-medium text-slate-600">
            Catatan
            <Input
              value={note}
              maxLength={200}
              placeholder="mis. tunai, transfer"
              onChange={(event) => setNote(event.target.value)}
              aria-label={`Catatan pembayaran ${team.name}`}
            />
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={mutation.pending}
            onClick={() => void pay(Number(amount))}
          >
            Catat pembayaran
          </Button>
        </div>
      </div>
    </div>
  );
}

type MatchFilter = "belum" | "sudah" | "semua";
const MATCH_FILTERS: Record<MatchFilter, (match: ShuttleMatchRow) => boolean> = {
  belum: needsValidation,
  sudah: (match) => match.verified,
  semua: () => true,
};

function MatchesTable({
  report,
  category,
  words,
  categories,
  onChanged,
}: {
  report: ShuttleReport;
  category: string;
  /** What was typed in "Cari nama", split into words. */
  words: string[];
  categories: Map<string, string>;
  onChanged: () => void;
}) {
  const [filter, setFilter] = useState<MatchFilter>("belum");
  const shownFilter = useDeferredValue(filter);
  const inScope = useMemo(
    () =>
      report.matches.filter(
        (match) =>
          (category === "" || match.categoryId === category) &&
          matchesSearch(words, match.home?.name, match.away?.name, `#${match.matchNumber}`),
      ),
    [report.matches, category, words],
  );
  const rows = useMemo(() => inScope.filter(MATCH_FILTERS[shownFilter]), [inScope, shownFilter]);
  const count = (value: MatchFilter) => inScope.filter(MATCH_FILTERS[value]).length;
  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle>Kok per partai</CardTitle>
        <CardDescription>
          Langkah pertama: angka dari HP wasit diperiksa meja lalu divalidasi.
          Setelah divalidasi, wasit tidak bisa mengubahnya lagi dan tagihan
          timnya jadi final.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <FilterChips
            label="Filter validasi"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "belum", label: "Belum divalidasi", count: count("belum") },
              { value: "sudah", label: "Sudah divalidasi", count: count("sudah") },
              { value: "semua", label: "Semua", count: count("semua") },
            ]}
          />
          {shownFilter !== filter ? <Filtering /> : null}
        </div>
        {rows.length === 0 ? (
          <EmptyState
            title="Tidak ada partai"
            description={
              words.length > 0
                ? "Tidak ada partai dengan nama atau nomor itu."
                : shownFilter === "belum"
                  ? "Semua partai yang selesai sudah divalidasi."
                  : shownFilter === "sudah"
                    ? "Belum ada partai yang divalidasi."
                    : "Belum ada partai yang dimainkan."
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Partai</TableHead>
                  <TableHead>Peserta</TableHead>
                  <TableHead className="text-right">Kok</TableHead>
                  <TableHead className="text-right">Berbayar</TableHead>
                  <TableHead className="text-right">Tagihan</TableHead>
                  <TableHead>Validasi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((match) => (
                  <MatchRow
                    key={match.matchId}
                    match={match}
                    categoryName={categories.get(match.categoryId) ?? ""}
                    onChanged={onChanged}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function MatchRow({
  match,
  categoryName,
  onChanged,
}: {
  match: ShuttleMatchRow;
  categoryName: string;
  onChanged: () => void;
}) {
  const { api } = useAuth();
  const mutation = useAdminMutation();
  const [count, setCount] = useState(String(match.used));
  const label = `#${match.matchNumber}${match.rubberNumber ? `·${match.rubberNumber}` : ""}`;
  const changed = Number(count) !== match.used;

  async function verify() {
    const value = Number(count);
    if (!Number.isInteger(value) || value < 0 || value > 99)
      return void mutation.run(
        () => Promise.reject(new Error("Jumlah kok harus 0–99.")),
        "",
      );
    const result = await mutation.run(
      () => adminApi.shuttles.verify(api, match.matchId, value),
      `Kok partai ${label} divalidasi.`,
    );
    if (result) onChanged();
  }

  return (
    <TableRow>
      <TableCell>
        <p className="font-semibold text-slate-900">{label}</p>
        <p className="text-xs text-slate-500">
          {categoryName} · {match.roundLabel}
          {match.courtName ? ` · ${match.courtName}` : ""}
        </p>
      </TableCell>
      <TableCell className="min-w-48">
        {match.home?.name ?? "-"} <span className="text-slate-400">vs</span>{" "}
        {match.away?.name ?? "-"}
        {match.status === "IN_PROGRESS" ? (
          <Badge
            variant="outline"
            className="ml-2 border-red-200 bg-red-50 text-red-700"
          >
            Berlangsung
          </Badge>
        ) : null}
        {match.walkover ? (
          <Badge variant="outline" className="ml-2">
            Walkover
          </Badge>
        ) : null}
      </TableCell>
      <TableCell className="text-right">
        {match.status === "COMPLETED" && !match.walkover ? (
          <Input
            type="number"
            min={0}
            max={99}
            value={count}
            onChange={(event) => setCount(event.target.value)}
            aria-label={`Jumlah kok partai ${label}`}
            className={cn(
              "ml-auto h-9 w-20 text-right tabular-nums",
              changed && "border-amber-400",
            )}
          />
        ) : (
          <span className="tabular-nums">{match.used}</span>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">{match.excess}</TableCell>
      <TableCell className="text-right text-xs tabular-nums">
        {match.homeCharge + match.awayCharge === 0 ? (
          "-"
        ) : (
          <>
            <p>{rupiah(match.homeCharge)}</p>
            <p>{rupiah(match.awayCharge)}</p>
          </>
        )}
      </TableCell>
      <TableCell>
        {match.status !== "COMPLETED" || match.walkover ? (
          <span className="text-xs text-slate-500">
            {match.walkover ? "Tidak dihitung" : "Menunggu selesai"}
          </span>
        ) : match.verified && !changed ? (
          <span className="flex items-center gap-2">
            <Badge
              variant="outline"
              className="border-brand-200 bg-brand-50 text-brand-800"
            >
              Tervalidasi
            </Badge>
          </span>
        ) : (
          <Button
            size="sm"
            variant={changed ? "default" : "outline"}
            disabled={mutation.pending}
            onClick={() => void verify()}
          >
            {changed ? "Simpan & validasi" : "Validasi"}
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

function exportReport(report: ShuttleReport, tournamentName: string) {
  const category = new Map(
    report.categories.map((entry) => [entry.id, entry.name]),
  );
  downloadXlsx(safeFileName(`Rekap kok - ${tournamentName}`), [
    {
      name: "Per tim",
      widths: [32, 22, 8, 12, 14, 16, 16, 16, 18],
      rows: [
        [
          "Tim / pasangan",
          "Kategori",
          "Main",
          "Kok terpakai",
          "Kok berbayar",
          "Tagihan (Rp)",
          "Dibayar (Rp)",
          "Sisa (Rp)",
          "Status",
        ],
        ...report.teams.map((team) => [
          team.name,
          category.get(team.categoryId) ?? "",
          team.matches,
          team.shuttles,
          team.excessShare,
          team.charge,
          team.paid,
          team.balance,
          paymentStatus(team).label,
        ]),
      ],
    },
    {
      name: "Per partai",
      widths: [10, 22, 18, 28, 28, 8, 8, 10, 16, 16, 14],
      rows: [
        [
          "Partai",
          "Kategori",
          "Babak",
          "Kandang",
          "Tamu",
          "Kok",
          "Gratis",
          "Berbayar",
          "Tagihan kandang",
          "Tagihan tamu",
          "Validasi",
        ],
        ...report.matches.map((match) => [
          `${match.matchNumber}${match.rubberNumber ? `.${match.rubberNumber}` : ""}`,
          category.get(match.categoryId) ?? "",
          match.roundLabel,
          match.home?.name ?? "",
          match.away?.name ?? "",
          match.used,
          match.freePerMatch,
          match.excess,
          match.homeCharge,
          match.awayCharge,
          match.walkover
            ? "Walkover"
            : match.status !== "COMPLETED"
              ? "Berlangsung"
              : match.verified
                ? "Tervalidasi"
                : "Belum",
        ]),
      ],
    },
    {
      name: "Pembayaran",
      widths: [32, 20, 16, 30],
      rows: [
        ["Tim / pasangan", "Waktu", "Jumlah (Rp)", "Catatan"],
        ...report.payments.map((payment) => [
          report.teams.find((team) => team.teamId === payment.teamId)?.name ??
            "",
          new Date(payment.createdAt).toLocaleString("id-ID"),
          payment.amount,
          payment.note ?? "",
        ]),
      ],
    },
  ]);
}
