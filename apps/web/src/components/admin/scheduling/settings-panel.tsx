"use client";

import {
  createCourtUnavailabilityRequestSchema,
  createTournamentSessionRequestSchema,
  updateSchedulingSettingsRequestSchema,
  type ScheduleBoard,
  type SchedulingSettings,
} from "@tournament/contracts";
import { AlertTriangle, Plus, Save } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { ConfirmAction } from "@/components/admin/confirm-action";
import { Feedback } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { adminApi } from "@/lib/api/admin";
import { formatDateTime, isoToZonedLocal, zonedLocalToIso } from "@/lib/schedule-time";

import { usePlannerMutation } from "./planner-support";

interface SettingsProps {
  tournamentId: string;
  settings: SchedulingSettings;
  board: ScheduleBoard;
  refresh: () => Promise<void>;
}

/**
 * The S2 scheduling inputs. Every write sends the revision the admin is looking at, so a
 * concurrent change is refused (and reloaded) instead of silently overwritten.
 */
export function SettingsPanel(props: SettingsProps) {
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <RestBufferCard {...props} />
      <DurationsCard {...props} />
      <SessionsCard {...props} />
      <ClosuresCard {...props} />
    </div>
  );
}

function RestBufferCard({ tournamentId, settings, refresh }: SettingsProps) {
  const { api } = useAuth();
  const mutation = usePlannerMutation(refresh);
  const [rest, setRest] = useState(String(settings.minRestMinutes));
  const [buffer, setBuffer] = useState(String(settings.bufferMinutes));
  const [base, setBase] = useState({ rest: settings.minRestMinutes, buffer: settings.bufferMinutes });
  const dirty = rest !== String(base.rest) || buffer !== String(base.buffer);
  const changedElsewhere = settings.minRestMinutes !== base.rest || settings.bufferMinutes !== base.buffer;

  // Follow the server while the admin is not editing; never overwrite a draft edit.
  useEffect(() => {
    if (dirty) return;
    setRest(String(settings.minRestMinutes));
    setBuffer(String(settings.bufferMinutes));
    setBase({ rest: settings.minRestMinutes, buffer: settings.bufferMinutes });
  }, [settings.minRestMinutes, settings.bufferMinutes]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const parsed = updateSchedulingSettingsRequestSchema.safeParse({ minRestMinutes: Number(rest), bufferMinutes: Number(buffer), expectedScheduleRevision: settings.scheduleRevision });
    if (!parsed.success) {
      await mutation.run(() => Promise.reject(new Error("Istirahat dan jeda harus bilangan bulat 0–600 menit.")), "");
      return;
    }
    const saved = await mutation.run(() => adminApi.scheduling.updateSettings(api, tournamentId, parsed.data), "Pengaturan jadwal disimpan.");
    if (saved) {
      setBase({ rest: saved.minRestMinutes, buffer: saved.bufferMinutes });
      await refresh();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Istirahat dan jeda lapangan</CardTitle>
        <CardDescription>Berlaku untuk setiap penjadwalan: manual, otomatis, dan rencana.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-3" onSubmit={save}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Istirahat minimal pemain (menit)" hint="Jeda antara dua pertandingan seorang pemain, di kategori mana pun.">
              <Input type="number" min="0" max="600" step="1" value={rest} onChange={(event) => setRest(event.target.value)} />
            </Field>
            <Field label="Jeda pergantian lapangan (menit)" hint="Waktu kosong di lapangan antara dua pertandingan.">
              <Input type="number" min="0" max="600" step="1" value={buffer} onChange={(event) => setBuffer(event.target.value)} />
            </Field>
          </div>
          {dirty && changedElsewhere && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <AlertTriangle aria-hidden="true" className="size-4" />
              Admin lain mengubah nilai ini menjadi istirahat {settings.minRestMinutes} menit dan jeda {settings.bufferMinutes} menit.
              <Button type="button" size="sm" variant="outline" onClick={() => { setRest(String(settings.minRestMinutes)); setBuffer(String(settings.bufferMinutes)); setBase({ rest: settings.minRestMinutes, buffer: settings.bufferMinutes }); }}>
                Pakai nilai terbaru
              </Button>
            </div>
          )}
          <Feedback error={mutation.error} success={mutation.success} />
          <Button disabled={mutation.pending || !dirty}>
            <Save aria-hidden="true" className="size-4" /> {mutation.pending ? "Menyimpan…" : "Simpan istirahat dan jeda"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function DurationsCard({ settings, refresh }: SettingsProps) {
  const { api } = useAuth();
  const mutation = usePlannerMutation(refresh);
  const [values, setValues] = useState<Record<string, string>>({});
  const valueOf = (categoryId: string, current: number | null) => values[categoryId] ?? (current === null ? "" : String(current));

  async function save(categoryId: string, current: number | null) {
    const text = valueOf(categoryId, current).trim();
    const minutes = text === "" ? null : Number(text);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 600)) {
      await mutation.run(() => Promise.reject(new Error("Durasi harus bilangan bulat 1–600 menit, atau kosong untuk mengikuti turnamen.")), "");
      return;
    }
    const saved = await mutation.run(() => adminApi.categories.update(api, categoryId, { matchDurationMinutes: minutes }), "Durasi kategori disimpan.");
    if (saved) {
      setValues((previous) => {
        const next = { ...previous };
        delete next[categoryId];
        return next;
      });
      await refresh();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Durasi pertandingan</CardTitle>
        <CardDescription>
          Perkiraan per pertandingan: {settings.matchDurationMinutes} menit untuk turnamen ini (ubah di{" "}
          <Link className="font-semibold text-brand-800 underline" href={`/admin/tournaments/${settings.tournamentId}`}>detail turnamen</Link>). Pertandingan beregu memakai durasi ini untuk setiap partai. Jadwal yang sudah dibuat tetap memakai durasi saat dijadwalkan.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {settings.categories.length === 0 ? (
          <p className="text-sm text-slate-600">Belum ada kategori.</p>
        ) : (
          settings.categories.map((category) => (
            <div key={category.categoryId} className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1">
                <Field label={`Durasi ${category.code} (menit)`} hint={`Saat ini ${category.effectiveMatchDurationMinutes} menit${category.matchDurationMinutes === null ? " (mengikuti turnamen)" : ""}.`}>
                  <Input type="number" min="1" max="600" placeholder={String(settings.matchDurationMinutes)} value={valueOf(category.categoryId, category.matchDurationMinutes)} onChange={(event) => setValues({ ...values, [category.categoryId]: event.target.value })} />
                </Field>
              </div>
              <Button size="sm" variant="outline" disabled={mutation.pending} onClick={() => void save(category.categoryId, category.matchDurationMinutes)}>Simpan {category.code}</Button>
            </div>
          ))
        )}
        <Feedback error={mutation.error} success={mutation.success} />
      </CardContent>
    </Card>
  );
}

function SessionsCard({ tournamentId, settings, board, refresh }: SettingsProps) {
  const { api } = useAuth();
  const mutation = usePlannerMutation(refresh);
  const zone = board.timezone;
  const [label, setLabel] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");

  async function add(event: React.FormEvent) {
    event.preventDefault();
    const parsed = createTournamentSessionRequestSchema.safeParse({ label: label.trim(), startsAt: zonedLocalToIso(startsAt, zone), endsAt: zonedLocalToIso(endsAt, zone), expectedScheduleRevision: settings.scheduleRevision });
    if (!parsed.success) {
      await mutation.run(() => Promise.reject(new Error("Isi nama sesi, waktu mulai, dan waktu selesai (selesai harus setelah mulai).")), "");
      return;
    }
    const saved = await mutation.run(() => adminApi.scheduling.createSession(api, tournamentId, parsed.data), "Sesi ditambahkan.");
    if (saved) {
      setLabel("");
      setStartsAt("");
      setEndsAt("");
      await refresh();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sesi pertandingan</CardTitle>
        <CardDescription>
          Tanpa sesi, jadwal boleh di jam berapa pun. Dengan sesi, setiap pertandingan harus selesai di dalam satu sesi; jeda antar-sesi menjadi waktu istirahat. Waktu dalam zona {zone}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {settings.sessions.length === 0 ? (
          <p className="text-sm text-slate-600">Belum ada sesi.</p>
        ) : (
          <ul className="space-y-2">
            {settings.sessions.map((session) => (
              <SessionRow key={session.id} session={session} zone={zone} revision={settings.scheduleRevision} refresh={refresh} />
            ))}
          </ul>
        )}
        {settings.bookingsOutsideSessions.length > 0 && (
          <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {settings.bookingsOutsideSessions.length} jadwal yang ada berada di luar semua sesi: {settings.bookingsOutsideSessions.slice(0, 5).map((booking) => `#${booking.matchNumber} (${booking.categoryCode})`).join(", ")}. Jadwal itu tidak dipindah otomatis.
          </p>
        )}
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={add} aria-label="Tambah sesi">
          <div className="sm:col-span-2"><Field label="Nama sesi"><Input value={label} maxLength={100} placeholder="Hari 1 pagi" onChange={(event) => setLabel(event.target.value)} /></Field></div>
          <Field label="Mulai"><Input className="min-w-0" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></Field>
          <Field label="Selesai"><Input className="min-w-0" type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} /></Field>
          <div className="sm:col-span-2"><Button disabled={mutation.pending}><Plus aria-hidden="true" className="size-4" /> Tambah sesi</Button></div>
        </form>
        <Feedback error={mutation.error} success={mutation.success} />
      </CardContent>
    </Card>
  );
}

function SessionRow({ session, zone, revision, refresh }: { session: SchedulingSettings["sessions"][number]; zone: string; revision: number; refresh: () => Promise<void> }) {
  const { api } = useAuth();
  const mutation = usePlannerMutation(refresh);
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(session.label);
  const [startsAt, setStartsAt] = useState(isoToZonedLocal(session.startsAt, zone));
  const [endsAt, setEndsAt] = useState(isoToZonedLocal(session.endsAt, zone));

  async function save() {
    const start = zonedLocalToIso(startsAt, zone);
    const end = zonedLocalToIso(endsAt, zone);
    if (label.trim() === "" || start === null || end === null || Date.parse(end) <= Date.parse(start)) {
      await mutation.run(() => Promise.reject(new Error("Nama, mulai, dan selesai sesi wajib diisi; selesai harus setelah mulai.")), "");
      return;
    }
    const saved = await mutation.run(() => adminApi.scheduling.updateSession(api, session.id, { label: label.trim(), startsAt: start, endsAt: end, expectedScheduleRevision: revision }), "Sesi diperbarui.");
    if (saved) {
      setEditing(false);
      await refresh();
    }
  }

  return (
    <li className="rounded-lg border border-slate-200 p-3">
      {editing ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Nama sesi"><Input value={label} onChange={(event) => setLabel(event.target.value)} /></Field></div>
          <Field label="Mulai"><Input className="min-w-0" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></Field>
          <Field label="Selesai"><Input className="min-w-0" type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} /></Field>
          <div className="flex gap-2 sm:col-span-2">
            <Button size="sm" disabled={mutation.pending} onClick={() => void save()}>Simpan sesi</Button>
            <Button size="sm" variant="outline" onClick={() => setEditing(false)}>Batal</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{session.label}</p>
            <p className="text-sm text-slate-600">{formatDateTime(session.startsAt, zone)} – {formatDateTime(session.endsAt, zone)}</p>
          </div>
          <Button size="sm" variant="outline" aria-label={`Ubah sesi ${session.label}`} onClick={() => setEditing(true)}>Ubah</Button>
          <ConfirmAction label="Hapus" title={`Hapus sesi ${session.label}?`} description="Jadwal yang sudah ada tidak dipindah, tetapi bisa berada di luar sesi dan akan dilaporkan." variant="destructive" pending={mutation.pending} onConfirm={async () => { const saved = await mutation.run(() => adminApi.scheduling.deleteSession(api, session.id, revision), "Sesi dihapus."); if (saved) await refresh(); }} />
        </div>
      )}
      <Feedback error={mutation.error} />
    </li>
  );
}

function ClosuresCard({ settings, board, refresh }: SettingsProps) {
  const { api } = useAuth();
  const mutation = usePlannerMutation(refresh);
  const zone = board.timezone;
  const [courtId, setCourtId] = useState(board.courts[0]?.id ?? "");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [reason, setReason] = useState("");
  const courtName = new Map(board.courts.map((court) => [court.id, court.name]));

  async function add(event: React.FormEvent) {
    event.preventDefault();
    const parsed = createCourtUnavailabilityRequestSchema.safeParse({ startsAt: zonedLocalToIso(startsAt, zone), endsAt: zonedLocalToIso(endsAt, zone), reason: reason.trim(), expectedScheduleRevision: settings.scheduleRevision });
    if (courtId === "" || !parsed.success) {
      await mutation.run(() => Promise.reject(new Error("Pilih lapangan, isi waktu mulai dan selesai, serta alasan penutupan.")), "");
      return;
    }
    const saved = await mutation.run(() => adminApi.scheduling.createClosure(api, courtId, parsed.data), "Penutupan lapangan dicatat.");
    if (saved) {
      setStartsAt("");
      setEndsAt("");
      setReason("");
      await refresh();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Penutupan lapangan</CardTitle>
        <CardDescription>Waktu sebuah lapangan tidak bisa dipakai (perbaikan, acara lain). Jadwal yang sudah ada tidak dipindah; yang bentrok dilaporkan di sini.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {settings.courtUnavailability.length === 0 ? (
          <p className="text-sm text-slate-600">Belum ada penutupan.</p>
        ) : (
          <ul className="space-y-2">
            {settings.courtUnavailability.map((closure) => (
              <li key={closure.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 p-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{courtName.get(closure.courtId) ?? "Lapangan"} · {closure.reason}</p>
                  <p className="text-sm text-slate-600">{formatDateTime(closure.startsAt, zone)} – {formatDateTime(closure.endsAt, zone)}</p>
                  {closure.conflicts.length > 0 && (
                    <p className="text-sm text-amber-800">Bentrok dengan {closure.conflicts.map((booking) => `#${booking.matchNumber} (${booking.categoryCode})`).join(", ")}.</p>
                  )}
                </div>
                <ConfirmAction label="Hapus" title="Hapus penutupan lapangan?" description="Lapangan kembali bisa dijadwalkan pada waktu ini." variant="destructive" pending={mutation.pending} onConfirm={async () => { const saved = await mutation.run(() => adminApi.scheduling.deleteClosure(api, closure.id, settings.scheduleRevision), "Penutupan dihapus."); if (saved) await refresh(); }} />
              </li>
            ))}
          </ul>
        )}
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={add} aria-label="Tambah penutupan lapangan">
          <Field label="Lapangan">
            <select className={selectClassName} value={courtId} onChange={(event) => setCourtId(event.target.value)}>
              {board.courts.map((court) => (<option key={court.id} value={court.id}>{court.name}</option>))}
            </select>
          </Field>
          <Field label="Alasan"><Input value={reason} maxLength={200} placeholder="Lantai diperbaiki" onChange={(event) => setReason(event.target.value)} /></Field>
          <Field label="Tutup mulai"><Input type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></Field>
          <Field label="Tutup sampai"><Input type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} /></Field>
          <div className="sm:col-span-2"><Button disabled={mutation.pending || board.courts.length === 0}><Plus aria-hidden="true" className="size-4" /> Tambah penutupan</Button></div>
        </form>
        <Feedback error={mutation.error} success={mutation.success} />
      </CardContent>
    </Card>
  );
}
