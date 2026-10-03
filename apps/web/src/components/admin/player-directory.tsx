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
import { Search, UserPlus } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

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

const PICKER_PAGE_SIZE = 50;

export function clubText(club: PlayerClubLabel | null): string {
  if (club === null) return 'Independent';
  return club.id === null ? `${club.name} (unverified)` : club.name;
}

/** "Rifqi · C2 · PB Bedahulu · Denpasar" — shared identity only. */
export function playerSummaryText(player: Pick<PlayerDirectorySummary, 'fullName' | 'gradeLabel' | 'club' | 'city'>): string {
  return [player.fullName, player.gradeLabel, player.club?.name ?? 'Independent', player.city].filter(Boolean).join(' · ');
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
    <Field label="Club">
      <select aria-label="Club option" className={selectClassName} value={value.mode} onChange={(event) => onChange({ ...value, mode: event.target.value as ClubChoice['mode'] })}>
        {allowNone && <option value="NONE">Independent / no club</option>}
        <option value="EXISTING">Existing club</option>
        <option value="NEW">New club</option>
      </select>
    </Field>
    {value.mode === 'EXISTING' && <div className="space-y-2">
      {value.existing && <p className="text-sm">Selected: <span className="font-semibold">{value.existing.name}</span>{value.existing.city ? ` · ${value.existing.city}` : ''}</p>}
      <div className="flex gap-2"><Input aria-label="Search clubs" placeholder="Search clubs" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} /><Button type="button" variant="outline" onClick={() => void search()}><Search className="size-4" />Search</Button></div>
      {results && (results.length === 0
        ? <p className="text-sm text-slate-500">No club found. Choose “New club” to add it.</p>
        : <ul className="divide-y divide-slate-100 rounded-md border border-slate-100">{results.map((club) => <li key={club.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm"><span>{club.name}{club.city ? <span className="text-slate-500"> · {club.city}</span> : null}</span><Button type="button" size="sm" variant="ghost" onClick={() => onChange({ ...value, existing: club })}>Use club</Button></li>)}</ul>)}
      {error && <Feedback error={error} />}
    </div>}
    {value.mode === 'NEW' && <div className="grid gap-3 sm:grid-cols-2">
      <Field label="New club name"><Input value={value.newName} onChange={(event) => onChange({ ...value, newName: event.target.value })} /></Field>
      <Field label="Club city"><Input value={value.newCity} onChange={(event) => onChange({ ...value, newCity: event.target.value })} /></Field>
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
    if (selection === null) { setLocalError(club.mode === 'EXISTING' ? 'Select a club or choose another club option.' : 'Enter the new club name.'); return null; }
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
    if (!parsed.success) { setLocalError(parsed.error.issues[0]?.message ?? 'Invalid player'); return null; }
    return parsed.data;
  }

  async function create(input: CreatePlayerInput) {
    const created = await mutation.run(() => adminApi.players.create(api, input, idempotencyKey.current), 'Player created.');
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

  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent><DialogHeader><DialogTitle>Create master player</DialogTitle><DialogDescription>Creates a player every community can find and register. It is not registered into any tournament.</DialogDescription></DialogHeader>
    <form className="max-h-[70vh] space-y-4 overflow-y-auto px-1" onSubmit={submit}>
      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Shared player information</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name"><Input value={shared.fullName} onChange={(event) => setShared({ ...shared, fullName: event.target.value })} /></Field>
        <Field label="Display name"><Input value={shared.displayName} onChange={(event) => setShared({ ...shared, displayName: event.target.value })} /></Field>
        <Field label="Grade"><Input placeholder="e.g. C2" value={shared.gradeLabel} onChange={(event) => setShared({ ...shared, gradeLabel: event.target.value })} /></Field>
        <Field label="Grade scheme"><Input placeholder="e.g. PBSI" value={shared.gradeScheme} onChange={(event) => setShared({ ...shared, gradeScheme: event.target.value })} /></Field>
        <Field label="City"><Input value={shared.city} onChange={(event) => setShared({ ...shared, city: event.target.value })} /></Field>
        <Field label="Country"><Input value={shared.country} onChange={(event) => setShared({ ...shared, country: event.target.value })} /></Field>
      </div>
      <ClubField api={api} communityId={communityId} value={club} onChange={setClub} />
      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Private information for {communityName}</p>
      <p className="text-xs text-slate-500">Visible only to admins of {communityName}. Other communities never see it.</p>
      <PrivateFields value={privateFields} onChange={setPrivateFields} />
      {showDuplicates && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3" role="region" aria-label="Possible existing players">
        <p className="text-sm font-semibold text-amber-900">Possible existing master players</p>
        <ul className="space-y-2">{duplicates.players.map((player) => <li key={player.id} className="flex items-center justify-between gap-2 text-sm"><span>{playerSummaryText(player)}</span><Button type="button" size="sm" variant="outline" onClick={() => { onUseExisting(player); onOpenChange(false); }}>Use existing</Button></li>)}</ul>
      </div>}
      <Feedback error={localError ?? mutation.error} success={mutation.success} />
      <Button className="w-full" disabled={mutation.pending} type="submit">{mutation.pending ? 'Creating…' : showDuplicates ? 'Create new anyway' : 'Create player'}</Button>
    </form>
  </DialogContent></Dialog>;
}

export function PrivateFields({ value, onChange }: { value: typeof emptyPrivate; onChange: (value: typeof emptyPrivate) => void }) {
  return <div className="grid gap-4 sm:grid-cols-2">
    <Field label="Email"><Input type="email" value={value.contactEmail} onChange={(event) => onChange({ ...value, contactEmail: event.target.value })} /></Field>
    <Field label="Phone"><Input value={value.contactPhone} onChange={(event) => onChange({ ...value, contactPhone: event.target.value })} /></Field>
    <Field label="Birth date"><Input type="date" value={value.birthDate} onChange={(event) => onChange({ ...value, birthDate: event.target.value })} /></Field>
    <Field label="Gender"><select className={selectClassName} value={value.gender} onChange={(event) => onChange({ ...value, gender: event.target.value })}><option value="">Not set</option><option value="MALE">Male</option><option value="FEMALE">Female</option><option value="OTHER">Other</option></select></Field>
    <div className="sm:col-span-2"><Field label="Private notes"><Textarea className="min-h-16" value={value.notes} onChange={(event) => onChange({ ...value, notes: event.target.value })} /></Field></div>
  </div>;
}

/**
 * Selects a player for a registration by searching the GLOBAL directory (paginated,
 * server-side) — not a roster preloaded from one community. Any listed player is
 * selectable, whichever community created it. "Create new player" quick-creates a
 * master player and selects it; it does not register it.
 */
export function PlayerPicker({ api, communityId, communityName, label, value, onChange, excludeIds = [] }: {
  api: ApiClient;
  communityId: string;
  communityName: string;
  label: string;
  value: PlayerDirectorySummary | null;
  onChange: (player: PlayerDirectorySummary | null) => void;
  excludeIds?: readonly string[];
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlayerDirectorySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // The list is shown straight away (first page of the directory, A–Z); typing just
  // narrows it. Server-side search keeps this usable as the directory grows.
  useEffect(() => {
    if (value !== null) return;
    let active = true;
    const timer = setTimeout(() => {
      adminApi.players.search(api, { communityId, q: blankToUndefined(query), pageSize: PICKER_PAGE_SIZE })
        .then((page) => { if (active) { setResults(page.data); setError(null); } })
        .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); });
    }, query === '' ? 0 : 250);
    return () => { active = false; clearTimeout(timer); };
  }, [api, communityId, query, value]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter must not submit the surrounding registration form.
    if (event.key === 'Enter') event.preventDefault();
  }

  const visible = results?.filter((player) => !excludeIds.includes(player.id)) ?? null;

  return <div className="space-y-2">
    <p className="text-sm font-medium text-slate-800">{label}</p>
    {value ? <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm" aria-label={`${label} selected`}>
      <span className="font-medium text-emerald-900">{playerSummaryText(value)}</span>
      <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>Change</Button>
    </div> : <>
      <div className="relative"><Search className="absolute left-3 top-3 size-4 text-slate-400" /><Input aria-label={`Search ${label.toLowerCase()}`} className="pl-9" placeholder="Filter master players by name" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} /></div>
      {visible === null
        ? <p className="text-sm text-slate-500">Loading players…</p>
        : visible.length === 0
          ? <p className="text-sm text-slate-500">No master player found.</p>
          : <ul role="listbox" aria-label={`${label} options`} className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200">{visible.map((player) => <li key={player.id} role="option" aria-selected={false}><button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-emerald-50 focus:bg-emerald-50 focus:outline-none" onClick={() => onChange(player)}><span>{playerSummaryText(player)}</span>{player.isManagedByActingCommunity && <Badge variant="outline">Managed</Badge>}</button></li>)}</ul>}
      {results !== null && results.length === PICKER_PAGE_SIZE && <p className="text-xs text-slate-500">Showing the first {PICKER_PAGE_SIZE} players — type a name to narrow the list.</p>}
      {error && <Feedback error={error} />}
      <Button type="button" size="sm" variant="ghost" onClick={() => setCreating(true)}><UserPlus className="size-4" />Create new player</Button>
    </>}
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
