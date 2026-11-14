/**
 * Phase S3 solver benchmark. Run from packages/scheduler:
 *   npx tsx bench/run.ts            (default budget)
 *   npx tsx bench/run.ts --json     (machine-readable)
 * Timings are wall-clock on the machine it runs on; the other figures are deterministic.
 */
import { performance } from 'node:perf_hooks';

import { generateSchedule, validateSchedule, type SolverResult } from '../src/index.js';
import { BENCHMARK_WORKLOADS, tournamentWorkload } from '../tests/workloads.js';

const json = process.argv.includes('--json');
const repeats = 3;
const rows = [];

for (const shape of BENCHMARK_WORKLOADS) {
  const input = tournamentWorkload(shape);
  const time = (run: () => SolverResult) => {
    let best = Number.POSITIVE_INFINITY;
    let result: SolverResult | undefined;
    for (let attempt = 0; attempt < repeats; attempt += 1) {
      const started = performance.now();
      result = run();
      best = Math.min(best, performance.now() - started);
    }
    return { ms: best, result: result! };
  };
  const greedy = time(() => generateSchedule(input, { budget: { maxIterations: 0 } }));
  const full = time(() => generateSchedule(input));
  const r = full.result;
  const proposal = input.items.map((item) => {
    const assignment = r.assignments.find((entry) => entry.itemId === item.id);
    return { id: item.id, participantIds: item.participantIds ?? [], hasUnresolvedParticipants: item.hasUnresolvedParticipants ?? false, resourceId: assignment?.resourceId ?? null, interval: assignment === undefined ? null : { start: assignment.start, end: assignment.end } };
  });
  const validationStarted = performance.now();
  const check = validateSchedule({ items: proposal, resources: input.resources, dependencies: input.dependencies ?? [], constraints: input.constraints ?? {} });
  const validationMs = performance.now() - validationStarted;
  const greedyCost = r.quality.greedy.softCost;
  rows.push({
    workload: shape.label,
    items: input.items.length,
    greedyMs: Math.round(greedy.ms),
    totalMs: Math.round(full.ms),
    validationMs: Number(validationMs.toFixed(1)),
    evaluations: r.statistics.candidateEvaluations,
    objectiveEvaluations: r.statistics.objectiveEvaluations,
    iterations: r.statistics.iterations,
    stop: r.statistics.stopReason,
    placed: `${r.quality.greedy.placedItems}→${r.quality.final.placedItems}/${r.quality.final.placeableItems}`,
    feasibleRate: `${((100 * r.quality.final.placedItems) / Math.max(1, r.quality.final.placeableItems)).toFixed(1)}%`,
    valid: r.valid && check.valid,
    greedySoftCost: Math.round(greedyCost),
    finalSoftCost: Math.round(r.quality.final.softCost),
    improvement: r.quality.placedImprovement > 0 ? 'n/a (more placed)' : `${greedyCost === 0 ? '0.0' : ((100 * r.quality.softCostImprovement) / greedyCost).toFixed(1)}%`,
    makespan: `${r.quality.greedy.makespanMinutes}→${r.quality.final.makespanMinutes}`,
    wait: `${r.quality.greedy.participantWaitMinutes}→${r.quality.final.participantWaitMinutes}`,
    idle: `${r.quality.greedy.resourceIdleMinutes}→${r.quality.final.resourceIdleMinutes}`,
  });
}

if (json) process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
else console.table(rows);
