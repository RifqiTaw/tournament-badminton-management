import { SeededRandom } from '../src/random.js';
import type { SchedulingDependency, SolverInput, SolverItem, TimeInterval } from '../src/index.js';

/**
 * Representative, generic tournament-shaped workloads for tests and benchmarks. Each
 * category is a set of four-team round-robin groups followed by an eight-team knockout
 * (quarter-finals known, semi-finals and final waiting on winners). Players are pairs,
 * and about a third of them also play in another category, so participant conflicts
 * cross categories. Sessions run 08:00–12:00 and 13:00–18:00 at +07:00 on each day.
 */

export interface WorkloadShape {
  readonly matches: number;
  readonly resources: number;
  readonly days: number;
  readonly categories?: number;
  readonly seed?: number;
  readonly durationMinutes?: number;
  readonly restMinutes?: number;
  readonly changeoverMinutes?: number;
}

const pad = (value: number) => String(value).padStart(2, '0');

export function sessions(days: number, firstDay = 4): TimeInterval[] {
  const windows: TimeInterval[] = [];
  for (let day = 0; day < days; day += 1) {
    const date = `2026-11-${pad(firstDay + day)}`;
    windows.push({ start: `${date}T08:00:00+07:00`, end: `${date}T12:00:00+07:00` });
    windows.push({ start: `${date}T13:00:00+07:00`, end: `${date}T18:00:00+07:00` });
  }
  return windows;
}

export function tournamentWorkload(shape: WorkloadShape): SolverInput {
  const random = new SeededRandom(shape.seed ?? 2026);
  const categories = shape.categories ?? Math.max(2, Math.min(8, Math.round(shape.matches / 32)));
  const items: SolverItem[] = [];
  const dependencies: SchedulingDependency[] = [];
  const allPlayers: string[] = [];
  let playerCount = 0;
  const newPlayer = () => {
    const id = `player-${String(playerCount).padStart(4, '0')}`;
    playerCount += 1;
    allPlayers.push(id);
    return id;
  };
  const newTeam = (): string[] => [0, 1].map(() => (allPlayers.length > 8 && random.next() < 0.33 ? random.pick(allPlayers) : newPlayer()));

  const perCategory = Math.floor(shape.matches / categories);
  for (let category = 0; category < categories; category += 1) {
    const prefix = `cat${category}`;
    const budget = category === categories - 1 ? shape.matches - perCategory * (categories - 1) : perCategory;
    const knockout = budget >= 13 ? 7 : 0;
    let groupMatches = budget - knockout;
    let group = 0;
    let number = 0;
    while (groupMatches > 0) {
      const teams = [newTeam(), newTeam(), newTeam(), newTeam()];
      const pairs = [[0, 1], [2, 3], [0, 2], [1, 3], [0, 3], [1, 2]] as const;
      for (const [index, [home, away]] of pairs.entries()) {
        if (groupMatches === 0) break;
        groupMatches -= 1;
        number += 1;
        items.push({
          id: `${prefix}-g${group}-m${index}`,
          durationMinutes: shape.durationMinutes ?? 30,
          participantIds: [...new Set([...teams[home]!, ...teams[away]!])],
          sequence: (Math.floor(index / 2) + 1) * 1_000_000 + number,
        });
      }
      group += 1;
    }
    if (knockout > 0) {
      const quarter = [0, 1, 2, 3].map((index) => `${prefix}-qf${index}`);
      for (const [index, id] of quarter.entries()) {
        items.push({ id, durationMinutes: shape.durationMinutes ?? 30, participantIds: [...new Set([...newTeam(), ...newTeam()])], sequence: 10_000_000 + index });
      }
      const semis = [`${prefix}-sf0`, `${prefix}-sf1`];
      for (const [index, id] of semis.entries()) {
        items.push({ id, durationMinutes: shape.durationMinutes ?? 30, hasUnresolvedParticipants: true, sequence: 11_000_000 + index });
        dependencies.push({ predecessorId: quarter[index * 2]!, successorId: id, carriesParticipants: true });
        dependencies.push({ predecessorId: quarter[index * 2 + 1]!, successorId: id, carriesParticipants: true });
      }
      items.push({ id: `${prefix}-final`, durationMinutes: shape.durationMinutes ?? 30, hasUnresolvedParticipants: true, sequence: 12_000_000 });
      for (const semi of semis) dependencies.push({ predecessorId: semi, successorId: `${prefix}-final`, carriesParticipants: true });
    }
  }

  return {
    items,
    resources: Array.from({ length: shape.resources }, (_, index) => ({ id: `court-${index + 1}` })),
    dependencies,
    constraints: {
      minimumRestMinutes: shape.restMinutes ?? 20,
      resourceChangeoverMinutes: shape.changeoverMinutes ?? 5,
      planningWindows: sessions(shape.days),
    },
  };
}

/** The benchmark matrix from the Phase S3 brief. */
export const BENCHMARK_WORKLOADS: readonly (WorkloadShape & { readonly label: string })[] = [
  { label: '16 matches / 2 courts', matches: 16, resources: 2, days: 1 },
  { label: '64 matches / 4 courts', matches: 64, resources: 4, days: 2 },
  { label: '64 matches / 4 courts, 1 day (over capacity)', matches: 64, resources: 4, days: 1 },
  { label: '128 matches / 6 courts', matches: 128, resources: 6, days: 2 },
  { label: '256 matches / 8 courts', matches: 256, resources: 8, days: 3 },
];
