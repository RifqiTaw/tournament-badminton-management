'use client';

import { executeDrawRequestSchema, generateBracketRequestSchema, type AdminCategoryDetail, type AdminStage, type AdminTeam, type BracketPreview, type DrawResult, type Group, type MatchSummary } from '@tournament/contracts';
import { useState } from 'react';

import { ConfirmAction } from '@/components/admin/confirm-action';
import { Feedback, errorMessage } from '@/components/admin/feedback';
import { Field, selectClassName } from '@/components/admin/form-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAdminMutation, useAdminResource } from '@/hooks/use-admin-resource';
import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';
import { adminApi } from '@/lib/api/admin';
import type { ApiClient } from '@/lib/api/client';

interface StageData { stages: AdminStage[]; teams: AdminTeam[] }

export function StagesWorkspace({ api, category }: { api: ApiClient; category: AdminCategoryDetail }) {
  const resource = useAdminResource(async (): Promise<StageData> => { const [stages, teams] = await Promise.all([adminApi.stages.list(api, category.id), adminApi.teams.list(api, category.id)]); return { stages: stages.data, teams: teams.data }; }, [api, category.id]);
  useRealtimeInvalidation({ scope: 'CATEGORY', id: category.id }, () => { void resource.reload(); });
  const mutation = useAdminMutation();
  if (resource.loading || !resource.data) return <LoadingState label="Loading competition stages…" />;
  if (resource.error) return <ErrorState description={errorMessage(resource.error)} />;

  async function createPlan() { const result = await mutation.run(() => adminApi.stages.createPlan(api, category.id), 'Stage plan created.'); if (result) resource.setData({ ...resource.data!, stages: result.data }); }

  return <div className="space-y-5"><Feedback error={mutation.error} success={mutation.success} />{resource.data.stages.length === 0 ? <Card><CardHeader><CardTitle>No stage plan</CardTitle><CardDescription>The server will derive stages from the effective category configuration.</CardDescription></CardHeader><CardContent><Button disabled={mutation.pending} onClick={() => void createPlan()}>{mutation.pending ? 'Creating…' : 'Create stage plan'}</Button></CardContent></Card> : resource.data.stages.map((stage) => <StagePanel key={stage.id} api={api} category={category} stage={stage} teams={resource.data!.teams} onChanged={() => resource.reload()} />)}</div>;
}

function StagePanel({ api, category, stage, teams, onChanged }: { api: ApiClient; category: AdminCategoryDetail; stage: AdminStage; teams: AdminTeam[]; onChanged: () => Promise<unknown> }) {
  return stage.type === 'GROUP' ? <GroupStagePanel api={api} category={category} stage={stage} teams={teams} onChanged={onChanged} /> : <KnockoutStagePanel api={api} category={category} stage={stage} teams={teams} onChanged={onChanged} />;
}

function GroupStagePanel({ api, category, stage, teams, onChanged }: { api: ApiClient; category: AdminCategoryDetail; stage: AdminStage; teams: AdminTeam[]; onChanged: () => Promise<unknown> }) {
  const mutation = useAdminMutation();
  const structure = useAdminResource(async (): Promise<{ groups: Group[]; matches: MatchSummary[] }> => { const [groups, matches] = await Promise.all([adminApi.stages.groups(api, stage.id), adminApi.matches.list(api, { stageId: stage.id })]); return { groups: groups.data, matches: matches.data }; }, [api, stage.id, stage.status]);
  useRealtimeInvalidation({ scope: 'CATEGORY', id: category.id }, () => { void structure.reload(); });
  const [drawSeed, setDrawSeed] = useState('');
  const [preview, setPreview] = useState<DrawResult | null>(null);
  const [placements, setPlacements] = useState<Record<string, string>>({});
  const teamNames = new Map(teams.map((team) => [team.id, team.displayName]));
  function requestBody() { return executeDrawRequestSchema.parse({ drawSeed: drawSeed ? Number(drawSeed) : undefined, manualPlacement: category.configuration.draw.method === 'MANUAL' ? Object.fromEntries(Object.entries(placements).map(([teamId, group]) => [teamId, Number(group)])) : undefined }); }
  async function previewDraw() { const result = await mutation.run(() => adminApi.stages.previewDraw(api, stage.id, requestBody()), 'Draw preview generated.'); if (result) setPreview(result); }
  async function activate() { const result = await mutation.run(() => adminApi.stages.activate(api, stage.id, requestBody()), 'Group stage activated and fixtures generated.'); if (result) { setPreview(result.draw); await structure.reload(); await onChanged(); } }
  async function complete() { const result = await mutation.run(() => adminApi.stages.complete(api, stage.id), 'Group stage completed.'); if (result) await onChanged(); }

  return <Card><CardHeader><div className="flex items-start justify-between gap-3"><div><CardTitle>{stage.sequence}. {stage.name}</CardTitle><CardDescription>Group draw, memberships, and server-generated round-robin fixtures.</CardDescription></div><Badge variant="outline">{stage.status}</Badge></div></CardHeader><CardContent className="space-y-5">{stage.status === 'PENDING' && <div className="space-y-4 rounded-xl bg-slate-50 p-4"><Field label="Draw seed" hint="Optional override; the server records the actual seed."><Input type="number" value={drawSeed} onChange={(event) => setDrawSeed(event.target.value)} /></Field>{category.configuration.draw.method === 'MANUAL' && <ManualDraw teams={teams} groupCount={category.configuration.groupStage.groupCount} placements={placements} setPlacements={setPlacements} />}<div className="flex gap-2"><Button variant="outline" disabled={mutation.pending} onClick={() => void previewDraw()}>Preview draw</Button><ConfirmAction label="Activate stage" title="Activate group stage?" description="The server will freeze configuration, persist groups, and generate fixtures." pending={mutation.pending} onConfirm={activate} /></div></div>}<Feedback error={mutation.error} success={mutation.success} />{preview && <DrawPreview preview={preview} teamNames={teamNames} />}{structure.loading ? <LoadingState label="Loading groups and fixtures…" /> : structure.data && structure.data.groups.length > 0 ? <><GroupsView groups={structure.data.groups} teamNames={teamNames} /><FixturesView matches={structure.data.matches} teamNames={teamNames} />{stage.status === 'ACTIVE' && <ConfirmAction label="Complete group stage" title="Complete group stage?" description="All group matches must be terminal; the server remains authoritative." pending={mutation.pending} onConfirm={complete} />}</> : stage.status !== 'PENDING' ? <EmptyState title="No groups generated" /> : null}</CardContent></Card>;
}

function KnockoutStagePanel({ api, category, stage, teams, onChanged }: { api: ApiClient; category: AdminCategoryDetail; stage: AdminStage; teams: AdminTeam[]; onChanged: () => Promise<unknown> }) {
  const mutation = useAdminMutation();
  const [preview, setPreview] = useState<BracketPreview | null>(null);
  const [drawSeed, setDrawSeed] = useState('');
  const [slotByTeam, setSlotByTeam] = useState<Record<string, string>>({});
  const strategy = category.configuration.knockout.seedingStrategy;
  function requestBody() { const manualPlacement = strategy === 'MANUAL' ? Object.fromEntries(Object.entries(slotByTeam).filter(([, slot]) => slot !== '').map(([teamId, slot]) => [slot, teamId])) : undefined; return generateBracketRequestSchema.parse({ drawSeed: drawSeed ? Number(drawSeed) : undefined, manualPlacement }); }
  async function previewBracket() { const result = await mutation.run(() => adminApi.stages.previewBracket(api, stage.id, requestBody()), 'Bracket preview generated.'); if (result) setPreview(result); }
  async function generate() { const result = await mutation.run(() => adminApi.stages.generateBracket(api, stage.id, requestBody()), 'Bracket generated.'); if (result) await onChanged(); }
  async function activate() { const result = await mutation.run(() => adminApi.stages.activate(api, stage.id), 'Knockout stage activated.'); if (result) await onChanged(); }
  async function complete() { const result = await mutation.run(() => adminApi.stages.complete(api, stage.id), 'Knockout stage completed.'); if (result) await onChanged(); }
  return <Card><CardHeader><div className="flex items-start justify-between gap-3"><div><CardTitle>{stage.sequence}. {stage.name}</CardTitle><CardDescription>Qualification-driven bracket structure and progression.</CardDescription></div><Badge variant="outline">{stage.status}</Badge></div></CardHeader><CardContent className="space-y-4">{stage.status === 'PENDING' && <ConfirmAction label="Activate knockout stage" title="Activate knockout stage?" description="Previous-stage completion and qualification readiness are checked by the server." pending={mutation.pending} onConfirm={activate} />}{stage.status === 'ACTIVE' && <><Field label="Bracket draw seed"><Input type="number" value={drawSeed} onChange={(event) => setDrawSeed(event.target.value)} /></Field>{strategy === 'MANUAL' && <div className="grid gap-2 sm:grid-cols-2">{teams.map((team) => <Field key={team.id} label={`${team.displayName} slot`}><Input min="1" type="number" value={slotByTeam[team.id] ?? ''} onChange={(event) => setSlotByTeam({ ...slotByTeam, [team.id]: event.target.value })} /></Field>)}</div>}<div className="flex gap-2"><Button variant="outline" disabled={mutation.pending} onClick={() => void previewBracket()}>Preview bracket</Button><ConfirmAction label="Generate bracket" title="Generate bracket?" description="The server resolves qualifiers, seeds slots, and creates matches." pending={mutation.pending} onConfirm={generate} /></div><ConfirmAction label="Complete knockout" title="Complete knockout stage?" description="All bracket matches must be terminal." pending={mutation.pending} onConfirm={complete} /></>}<Feedback error={mutation.error} success={mutation.success} />{preview && <div className="rounded-xl border border-slate-200 p-4"><p className="font-semibold">Bracket preview: {preview.size} slots, {preview.roundCount} rounds, {preview.byeCount} byes</p><div className="mt-3 grid gap-2 sm:grid-cols-2">{preview.firstRoundPairings.map((pair) => <div key={`${pair.slotIndexA}-${pair.slotIndexB}`} className="rounded-lg bg-slate-50 p-3 text-sm">Slots {pair.slotIndexA}/{pair.slotIndexB}: {pair.teamIdA ?? 'BYE'} vs {pair.teamIdB ?? 'BYE'}</div>)}</div>{preview.warnings.map((warning) => <p key={warning} className="mt-2 text-sm text-amber-700">{warning}</p>)}</div>}</CardContent></Card>;
}

function ManualDraw({ teams, groupCount, placements, setPlacements }: { teams: AdminTeam[]; groupCount: number; placements: Record<string, string>; setPlacements: (value: Record<string, string>) => void }) { return <div><p className="mb-2 text-sm font-semibold">Manual group placement</p><div className="grid gap-2 sm:grid-cols-2">{teams.map((team) => <Field key={team.id} label={team.displayName}><select className={selectClassName} value={placements[team.id] ?? ''} onChange={(event) => setPlacements({ ...placements, [team.id]: event.target.value })}><option value="">Choose group</option>{Array.from({ length: groupCount }, (_, index) => <option key={index} value={index}>Group {index + 1}</option>)}</select></Field>)}</div></div>; }
function DrawPreview({ preview, teamNames }: { preview: DrawResult; teamNames: Map<string, string> }) { return <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4"><p className="font-semibold">Preview seed: {preview.seed}</p><div className="mt-3 grid gap-3 md:grid-cols-2">{preview.groups.map((group) => <div key={group.name} className="rounded-lg bg-white p-3"><p className="font-semibold">{group.name}</p>{group.members.map((member) => <p key={member.teamId} className="text-sm text-slate-600">{member.position}. {teamNames.get(member.teamId) ?? member.teamId}</p>)}</div>)}</div>{preview.warnings.map((warning) => <p key={warning.code} className="mt-2 text-sm text-amber-700">{warning.message}</p>)}</div>; }
function GroupsView({ groups, teamNames }: { groups: Group[]; teamNames: Map<string, string> }) { return <div><h3 className="mb-3 font-semibold">Groups</h3><div className="grid gap-3 md:grid-cols-2">{groups.map((group) => <div key={group.id} className="rounded-xl border border-slate-200 p-4"><div className="mb-2 flex justify-between"><p className="font-semibold">{group.name}</p><Badge variant="outline">{group.status}</Badge></div>{group.memberships.map((member) => <p key={member.teamId} className="text-sm text-slate-600">{member.position}. {teamNames.get(member.teamId) ?? member.teamId} · {member.assignmentMethod}</p>)}</div>)}</div></div>; }
function FixturesView({ matches, teamNames }: { matches: MatchSummary[]; teamNames: Map<string, string> }) { return <div><h3 className="mb-3 font-semibold">Generated fixtures</h3>{matches.length === 0 ? <EmptyState title="No fixtures" /> : <Table><TableHeader><TableRow><TableHead>Round</TableHead><TableHead>Match</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{matches.map((match) => <TableRow key={match.id}><TableCell>{match.roundLabel}</TableCell><TableCell>{teamNames.get(match.homeTeamId ?? '') ?? 'TBD'} vs {teamNames.get(match.awayTeamId ?? '') ?? 'TBD'}</TableCell><TableCell><Badge variant="outline">{match.status}</Badge></TableCell></TableRow>)}</TableBody></Table>}</div>; }
