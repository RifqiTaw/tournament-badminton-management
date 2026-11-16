'use client';

import {
  createPlayerRequestSchema,
  type ClubSummary,
  type CreatePlayerInput,
  type PlayerClubLabel,
  type PlayerClubSelection,
  type PlayerDirectoryDetail,
  type PlayerDirectorySummary,
} from '@tournament/contracts';
import { ChevronDown, Search, UserPlus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

import { Feedback, errorMessage } from '@/components/admin/feedback';
import { Field, selectClassName } from '@/components/admin/form-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAdminMutation } from '@/hooks/use-admin-resource';
import { adminApi } from '@/lib/api/admin';
import type { ApiClient } from '@/lib/api/client';
import { cn } from '@/lib/utils';

const PICKER_PAGE_SIZE = 50;

export function clubText(club: PlayerClubLabel | null): string {
  if (club === null) return 'Tanpa klub';
  return club.id === null ? `${club.name} (belum terverifikasi)` : club.name;
}

/** "Rifqi · C2 · PB Bedahulu · Denpasar" — shared identity only. */
export function playerSummaryText(player: Pick<PlayerDirectorySummary, 'fullName' | 'gradeLabel' | 'club' | 'city'>): string {
  return [player.fullName, player.gradeLabel, player.club?.name ?? 'Tanpa klub', player.city].filter(Boolean).join(' · ');
}

export function newIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

function blankToUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export interface ClubChoice {
  mode: 'NONE' | 'EXISTING' | 'NEW';
  existing: ClubSummary | null;
  newName: string;
  newCity: string;
}

export const noClub: ClubChoice = { mode: 'NONE', existing: null, newName: '', newCity: '' };

export function clubSelection(choice: ClubChoice): PlayerClubSelection | null {
  if (choice.mode === 'NONE') return { kind: 'NONE' };
  if (choice.mode === 'EXISTING') return choice.existing === null ? null : { kind: 'EXISTING', clubId: choice.existing.id };
  const name = choice.newName.trim();
  if (name === '') return null;
  return { kind: 'NEW', name, ...(blankToUndefined(choice.newCity) === undefined ? {} : { city: choice.newCity.trim() }) };
}

/**
 * Picks the player's club: independent, an existing global Club, or a new one. There is
 * no default taken from the acting community — a community is an organiser, not a club.
 */
export function ClubField({ api, communityId, value, onChange, allowNone = true }: { api: ApiClient; communityId: string; value: ClubChoice; onChange: (value: ClubChoice) => void; allowNone?: boolean }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ClubSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function search() {
    setError(null);
    try {
      setResults((await adminApi.clubs.search(api, { communityId, q: blankToUndefined(query), pageSize: 8 })).data);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void search();
  }

  return <div className="space-y-3 rounded-lg border border-slate-200 p-3">
    <Field label="Klub">
      <select aria-label="Pilihan klub" className={selectClassName} value={value.mode} onChange={(event) => onChange({ ...value, mode: event.target.value as ClubChoice['mode'] })}>
        {allowNone && <option value="NONE">Tanpa klub / perorangan</option>}
        <option value="EXISTING">Klub yang sudah ada</option>
        <option value="NEW">Klub baru</option>
      </select>
    </Field>
    {value.mode === 'EXISTING' && <div className="space-y-2">
      {value.existing && <p className="text-sm">Dipilih: <span className="font-semibold">{value.existing.name}</span>{value.existing.city ? ` · ${value.existing.city}` : ''}</p>}
      <div className="flex gap-2"><Input aria-label="Cari klub" placeholder="Cari klub" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} /><Button type="button" variant="outline" onClick={() => void search()}><Search className="size-4" />Cari</Button></div>
      {results && (results.length === 0
        ? <p className="text-sm text-slate-500">Klub tidak ditemukan. Pilih “Klub baru” untuk menambahkannya.</p>
        : <ul className="divide-y divide-slate-100 rounded-md border border-slate-100">{results.map((club) => <li key={club.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm"><span>{club.name}{club.city ? <span className="text-slate-500"> · {club.city}</span> : null}</span><Button type="button" size="sm" variant="ghost" onClick={() => onChange({ ...value, existing: club })}>Pilih klub</Button></li>)}</ul>)}
      {error && <Feedback error={error} />}
    </div>}
    {value.mode === 'NEW' && <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Nama klub baru"><Input value={value.newName} onChange={(event) => onChange({ ...value, newName: event.target.value })} /></Field>
      <Field label="Kota klub"><Input value={value.newCity} onChange={(event) => onChange({ ...value, newCity: event.target.value })} /></Field>
    </div>}
  </div>;
}

const emptyShared = { fullName: '', displayName: '', gradeLabel: '', gradeScheme: '', city: '', country: '' };
const emptyPrivate = { contactEmail: '', contactPhone: '', birthDate: '', gender: '', notes: '' };

/**
 * Creates a GLOBAL master player from inside the acting community. Before creating, it
 * searches the directory for the same name and offers "Use existing" so the same person
 * is not entered twice; creation proceeds only on an explicit "Create new anyway". One
 * idempotency key is kept per dialog session, so retrying a failed/lost request can
 * never create a second identity. Creating a player never registers it anywhere.
 */
export function CreatePlayerDialog({ api, communityId, communityName, open, onOpenChange, initialName = '', onCreated, onUseExisting }: {
  api: ApiClient;
  communityId: string;
  communityName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName?: string;
  onCreated: (player: PlayerDirectoryDetail) => void;
  onUseExisting: (player: PlayerDirectorySummary) => void;
}) {
  const mutation = useAdminMutation();
  const [shared, setShared] = useState({ ...emptyShared, fullName: initialName });
  const [club, setClub] = useState<ClubChoice>(noClub);
  const [privateFields, setPrivateFields] = useState(emptyPrivate);
  const [duplicates, setDuplicates] = useState<{ name: string; players: PlayerDirectorySummary[] } | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const idempotencyKey = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!open) return;
    setShared({ ...emptyShared, fullName: initialName });
    setClub(noClub);
    setPrivateFields(emptyPrivate);
    setDuplicates(null);
    setLocalError(null);
    mutation.clear();
    idempotencyKey.current = newIdempotencyKey();
  }, [open, initialName]);

  function body(): CreatePlayerInput | null {
    const selection = clubSelection(club);
    if (selection === null) { setLocalError(club.mode === 'EXISTING' ? 'Pilih klub, atau ganti pilihan klub.' : 'Isi nama klub baru.'); return null; }
    const privateProfile = Object.fromEntries(Object.entries(privateFields).flatMap(([key, value]) => value.trim() === '' ? [] : [[key, value.trim()]]));
    const candidate = {
      communityId,
      fullName: shared.fullName,
      displayName: blankToUndefined(shared.displayName),
      gradeLabel: blankToUndefined(shared.gradeLabel),
      gradeScheme: blankToUndefined(shared.gradeScheme),
      city: blankToUndefined(shared.city),
      country: blankToUndefined(shared.country),
      club: selection,
      ...(Object.keys(privateProfile).length === 0 ? {} : { privateProfile }),
    };
    const parsed = createPlayerRequestSchema.safeParse(candidate);
    if (!parsed.success) { setLocalError(parsed.error.issues[0]?.message ?? 'Data pemain tidak valid'); return null; }
    return parsed.data;
  }

  async function create(input: CreatePlayerInput) {
    const created = await mutation.run(() => adminApi.players.create(api, input, idempotencyKey.current), 'Pemain dibuat.');
    if (created) {
      idempotencyKey.current = newIdempotencyKey();
      onCreated(created);
      onOpenChange(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    // The dialog is portalled, but React still bubbles submit to an enclosing form.
    event.stopPropagation();
    setLocalError(null);
    const input = body();
    if (input === null) return;
    const name = input.fullName.trim();
    if (duplicates?.name === name) { await create(input); return; }
    try {
      const matches = (await adminApi.players.search(api, { communityId, q: name, pageSize: 5 })).data;
      if (matches.length > 0) { setDuplicates({ name, players: matches }); return; }
    } catch (cause) {
      setLocalError(errorMessage(cause));
      return;
    }
    await create(input);
  }

  const showDuplicates = duplicates !== null && duplicates.name === shared.fullName.trim();

  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent><DialogHeader><DialogTitle>Buat pemain baru</DialogTitle><DialogDescription>Pemain ini bisa dicari dan didaftarkan oleh semua komunitas. Membuat pemain tidak otomatis mendaftarkannya ke turnamen.</DialogDescription></DialogHeader>
    <form className="max-h-[70vh] space-y-4 overflow-y-auto px-1" onSubmit={submit}>
      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Data pemain (terlihat semua komunitas)</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama lengkap"><Input value={shared.fullName} onChange={(event) => setShared({ ...shared, fullName: event.target.value })} /></Field>
        <Field label="Nama tampilan"><Input value={shared.displayName} onChange={(event) => setShared({ ...shared, displayName: event.target.value })} /></Field>
        <Field label="Grade"><Input placeholder="mis. C2" value={shared.gradeLabel} onChange={(event) => setShared({ ...shared, gradeLabel: event.target.value })} /></Field>
        <Field label="Sistem grade"><Input placeholder="mis. PBSI" value={shared.gradeScheme} onChange={(event) => setShared({ ...shared, gradeScheme: event.target.value })} /></Field>
        <Field label="Kota"><Input value={shared.city} onChange={(event) => setShared({ ...shared, city: event.target.value })} /></Field>
        <Field label="Negara"><Input value={shared.country} onChange={(event) => setShared({ ...shared, country: event.target.value })} /></Field>
      </div>
      <ClubField api={api} communityId={communityId} value={club} onChange={setClub} />
      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Data pribadi untuk {communityName}</p>
      <p className="text-xs text-slate-500">Hanya terlihat oleh admin {communityName}. Komunitas lain tidak pernah melihatnya.</p>
      <PrivateFields value={privateFields} onChange={setPrivateFields} />
      {showDuplicates && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3" role="region" aria-label="Kemungkinan pemain yang sudah ada">
        <p className="text-sm font-semibold text-amber-900">Mungkin pemain ini sudah ada</p>
        <ul className="space-y-2">{duplicates.players.map((player) => <li key={player.id} className="flex items-center justify-between gap-2 text-sm"><span>{playerSummaryText(player)}</span><Button type="button" size="sm" variant="outline" onClick={() => { onUseExisting(player); onOpenChange(false); }}>Pakai yang ada</Button></li>)}</ul>
      </div>}
      <Feedback error={localError ?? mutation.error} success={mutation.success} />
      <Button className="w-full" disabled={mutation.pending} type="submit">{mutation.pending ? 'Membuat…' : showDuplicates ? 'Tetap buat baru' : 'Buat pemain'}</Button>
    </form>
  </DialogContent></Dialog>;
}

export function PrivateFields({ value, onChange }: { value: typeof emptyPrivate; onChange: (value: typeof emptyPrivate) => void }) {
  return <div className="grid gap-4 sm:grid-cols-2">
    <Field label="Email"><Input type="email" value={value.contactEmail} onChange={(event) => onChange({ ...value, contactEmail: event.target.value })} /></Field>
    <Field label="No. HP"><Input value={value.contactPhone} onChange={(event) => onChange({ ...value, contactPhone: event.target.value })} /></Field>
    <Field label="Tanggal lahir"><Input type="date" value={value.birthDate} onChange={(event) => onChange({ ...value, birthDate: event.target.value })} /></Field>
    <Field label="Jenis kelamin"><select className={selectClassName} value={value.gender} onChange={(event) => onChange({ ...value, gender: event.target.value })}><option value="">Belum diisi</option><option value="MALE">Laki-laki</option><option value="FEMALE">Perempuan</option><option value="OTHER">Lainnya</option></select></Field>
    <div className="sm:col-span-2"><Field label="Catatan pribadi"><Textarea className="min-h-16" value={value.notes} onChange={(event) => onChange({ ...value, notes: event.target.value })} /></Field></div>
  </div>;
}

/**
 * Selects a player for a registration from the GLOBAL directory (paginated, searched
 * server-side). It behaves like an ordinary select: closed until clicked, then a
 * searchable list opens below it. Nothing is fetched until it opens. "Create new
 * player" quick-creates a master player and selects it; it does not register it.
 */
export function PlayerPicker({ api, communityId, communityName, label, value, onChange, excludeIds = [], registeredIds = [] }: {
  api: ApiClient;
  communityId: string;
  communityName: string;
  label: string;
  value: PlayerDirectorySummary | null;
  onChange: (player: PlayerDirectorySummary | null) => void;
  excludeIds?: readonly string[];
  /** Players already registered in this category: hidden, and said so, so they cannot be picked twice. */
  registeredIds?: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlayerDirectorySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState(0);
  const [creating, setCreating] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  // Loads only while the list is open; typing narrows it server-side.
  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = setTimeout(() => {
      adminApi.players.search(api, { communityId, q: blankToUndefined(query), pageSize: PICKER_PAGE_SIZE })
        .then((page) => { if (active) { setResults(page.data); setError(null); setHighlighted(0); } })
        .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); });
    }, query === '' ? 0 : 250);
    return () => { active = false; clearTimeout(timer); };
  }, [api, communityId, query, open]);

  // A click anywhere outside closes the list, like a native select.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useEffect(() => { if (open) searchRef.current?.focus(); }, [open]);

  const visible = results?.filter((player) => !excludeIds.includes(player.id) && !registeredIds.includes(player.id)) ?? null;
  const hiddenRegistered = results?.filter((player) => registeredIds.includes(player.id)).length ?? 0;

  function choose(player: PlayerDirectorySummary) {
    onChange(player);
    setOpen(false);
    setQuery('');
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter must never submit the surrounding registration form.
    if (event.key === 'Enter') {
      event.preventDefault();
      const player = visible?.[highlighted];
      if (player) choose(player);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlighted((index) => Math.min(index + 1, Math.max((visible?.length ?? 1) - 1, 0)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlighted((index) => Math.max(index - 1, 0));
    }
  }

  return <div className="space-y-2" ref={rootRef}>
    <p className="text-sm font-medium text-slate-800">{label}</p>
    {value ? <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-sm" aria-label={`${label} dipilih`}>
      <span className="font-medium text-brand-900">{playerSummaryText(value)}</span>
      <Button type="button" size="sm" variant="ghost" onClick={() => { onChange(null); setOpen(true); }}>Ganti</Button>
    </div> : <div className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        className={cn(selectClassName, 'flex items-center justify-between text-left text-slate-500')}
        onClick={() => setOpen(!open)}
      >
        <span>Pilih {label.toLowerCase()}…</span>
        <ChevronDown className={cn('size-4 shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className="absolute inset-x-0 top-full z-20 mt-1 space-y-2 rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
        <div className="relative"><Search className="absolute left-3 top-3 size-4 text-slate-400" /><Input ref={searchRef} role="combobox" aria-expanded aria-controls={listId} aria-label={`Cari ${label.toLowerCase()}`} className="pl-9" placeholder="Ketik nama pemain" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} /></div>
        {visible === null
          ? <p className="px-1 text-sm text-slate-500">Memuat pemain…</p>
          : visible.length === 0
            ? <p className="px-1 text-sm text-slate-500">{hiddenRegistered > 0 ? 'Pemain yang dicari sudah terdaftar di kategori ini.' : 'Pemain tidak ditemukan.'}</p>
            : <ul id={listId} role="listbox" aria-label={`Pilihan ${label.toLowerCase()}`} className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-100">{visible.map((player, index) => <li key={player.id} role="option" aria-selected={index === highlighted}><button type="button" className={cn('flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-brand-50 focus:outline-none', index === highlighted && 'bg-brand-50')} onMouseEnter={() => setHighlighted(index)} onClick={() => choose(player)}><span>{playerSummaryText(player)}</span>{player.isManagedByActingCommunity && <Badge variant="outline">Dikelola</Badge>}</button></li>)}</ul>}
        {hiddenRegistered > 0 && visible !== null && visible.length > 0 && <p className="px-1 text-xs text-slate-500">{hiddenRegistered} pemain disembunyikan karena sudah terdaftar di kategori ini.</p>}
        {results !== null && results.length === PICKER_PAGE_SIZE && <p className="px-1 text-xs text-slate-500">Menampilkan {PICKER_PAGE_SIZE} pemain pertama — ketik nama untuk mempersempit.</p>}
        {error && <Feedback error={error} />}
        <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); setCreating(true); }}><UserPlus className="size-4" />Buat pemain baru</Button>
      </div>}
    </div>}
    <CreatePlayerDialog
      api={api}
      communityId={communityId}
      communityName={communityName}
      open={creating}
      onOpenChange={setCreating}
      initialName={query}
      onCreated={(player) => onChange(player)}
      onUseExisting={(player) => onChange(player)}
    />
  </div>;
}
