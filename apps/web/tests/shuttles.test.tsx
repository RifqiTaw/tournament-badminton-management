import type { ShuttleMatchRow, ShuttleReport } from '@tournament/contracts';
import { shuttleCharges, shuttlesCounted } from '@tournament/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Shuttles, paymentStatus } from '@/components/admin/shuttles-view';
import { adminApi } from '@/lib/api/admin';

import { renderAsAdmin, tournament } from './admin-support';

const row = (overrides: Partial<ShuttleMatchRow> = {}): ShuttleMatchRow => ({
  matchId: 'match-1', matchNumber: 7, categoryId: 'category-1', roundLabel: 'Grup A', rubberNumber: null, courtName: 'Lapangan 1',
  home: { teamId: 'team-a', name: 'Andi / Budi' }, away: { teamId: 'team-b', name: 'Cahya / Dodi' },
  status: 'COMPLETED', walkover: false, winner: 'HOME', used: 3, freePerMatch: 2, pricePerShuttle: 15_000, excess: 1,
  homeCharge: 7500, awayCharge: 7500, verified: false, completedAt: '2026-11-20T03:00:00.000Z', ...overrides,
});

const report = (overrides: Partial<ShuttleReport> = {}): ShuttleReport => ({
  rules: { freePerMatch: 2, pricePerShuttle: 15_000, billing: 'SPLIT' },
  categories: [{ id: 'category-1', name: 'Ganda Putra C', code: 'GP-C', override: null }],
  matches: [row()],
  teams: [
    { teamId: 'team-a', name: 'Andi / Budi', categoryId: 'category-1', matches: 1, shuttles: 3, excessShare: 0.5, charge: 7500, paid: 0, balance: 7500, unverified: 1 },
    { teamId: 'team-b', name: 'Cahya / Dodi', categoryId: 'category-1', matches: 1, shuttles: 3, excessShare: 0.5, charge: 7500, paid: 7500, balance: 0, unverified: 1 },
  ],
  payments: [{ id: 'payment-1', teamId: 'team-b', amount: 7500, note: 'Tunai', createdAt: '2026-11-20T04:00:00.000Z' }],
  ...overrides,
});

/** The same recap once the desk has validated every match. */
const validated = (): ShuttleReport => ({
  ...report(),
  matches: [row({ verified: true })],
  teams: report().teams.map((team) => ({ ...team, unverified: 0 })),
});
/** Radix tabs open on mouse down. */
const openStep = async (name: RegExp) => fireEvent.mouseDown(await screen.findByRole('tab', { name }));

describe('shuttle billing', () => {
  it('splits the paid shuttles in half by default, or bills the loser', () => {
    const rules = { freePerMatch: 2, pricePerShuttle: 15_000, billing: 'SPLIT' as const };
    expect(shuttleCharges(2, rules, 'HOME')).toEqual({ excess: 0, home: 0, away: 0 });
    expect(shuttleCharges(3, rules, 'HOME')).toEqual({ excess: 1, home: 7500, away: 7500 });
    // An odd rupiah goes to the home side.
    expect(shuttleCharges(3, { ...rules, pricePerShuttle: 15_001 }, null)).toEqual({ excess: 1, home: 7501, away: 7500 });
    expect(shuttleCharges(4, { ...rules, billing: 'LOSER' }, 'HOME')).toEqual({ excess: 2, home: 0, away: 30_000 });
    // No winner yet: split.
    expect(shuttleCharges(4, { ...rules, billing: 'LOSER' }, null)).toEqual({ excess: 2, home: 15_000, away: 15_000 });
  });

  it('counts the first shuttle of a played match, and none for a walkover', () => {
    expect(shuttlesCounted(0, true)).toBe(1);
    expect(shuttlesCounted(4, true)).toBe(4);
    expect(shuttlesCounted(3, false)).toBe(0);
  });

  it('names the payment state', () => {
    expect(paymentStatus({ charge: 0, paid: 0, balance: 0 }).label).toBe('Tidak ada tagihan');
    expect(paymentStatus({ charge: 7500, paid: 0, balance: 7500 }).label).toBe('Belum lunas');
    expect(paymentStatus({ charge: 15_000, paid: 7500, balance: 7500 }).label).toBe('Kurang bayar');
    expect(paymentStatus({ charge: 7500, paid: 7500, balance: 0 }).label).toBe('Lunas');
    expect(paymentStatus({ charge: 0, paid: 7500, balance: -7500 }).label).toBe('Lebih bayar');
  });
});

describe('shuttle recap', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opens on validation while matches wait for it, and shows the bill as an estimate that cannot be settled yet', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.shuttles, 'report').mockResolvedValue(report());
    renderAsAdmin(<Shuttles tournamentId={tournament.id} />);

    expect(await screen.findByRole('tab', { name: /Validasi kok/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('spinbutton', { name: 'Jumlah kok partai #7' })).toBeInTheDocument();
    expect(screen.getByText('Total tagihan (perkiraan)')).toBeInTheDocument();

    await openStep(/Tagihan/);
    const team = (await screen.findByRole('button', { name: 'Andi / Budi' })).closest('tr')!;
    expect(within(team).getByText('Belum lunas')).toBeInTheDocument();
    expect(within(team).getByText('Sementara')).toBeInTheDocument();
    expect(within(team).getAllByText(/^±Rp/)).toHaveLength(2);
    expect(within(team).getByText('1 partai belum divalidasi')).toBeInTheDocument();
    expect(within(team).getByRole('button', { name: 'Lunas' })).toBeDisabled();
    // The team that was paid in full, with its match still unvalidated, is just as provisional.
    expect(within(screen.getByRole('button', { name: 'Cahya / Dodi' }).closest('tr')!).getByText('Sementara')).toBeInTheDocument();

    // Filters by what is ready to collect.
    fireEvent.click(screen.getByRole('button', { name: /^Siap ditagih/ }));
    expect(await screen.findByText('Tidak ada tim di filter ini')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Menunggu validasi/ }));
    expect(screen.getByRole('button', { name: 'Andi / Budi' })).toBeInTheDocument();

    // "Validasi dulu" goes to the matches of that team.
    fireEvent.click(within(screen.getByRole('button', { name: 'Andi / Budi' }).closest('tr')!).getByRole('button', { name: 'Validasi dulu' }));
    expect(await screen.findByRole('spinbutton', { name: 'Jumlah kok partai #7' })).toBeInTheDocument();
    expect(screen.getByLabelText('Cari nama')).toHaveValue('Andi / Budi');
  });

  it('filters the matches by validated or not', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.shuttles, 'report').mockResolvedValue({
      ...report(),
      matches: [row(), row({ matchId: 'match-2', matchNumber: 8, verified: true })],
    });
    renderAsAdmin(<Shuttles tournamentId={tournament.id} />);

    expect(await screen.findByRole('spinbutton', { name: 'Jumlah kok partai #7' })).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: 'Jumlah kok partai #8' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Sudah divalidasi/ }));
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Jumlah kok partai #8' })).toBeInTheDocument());
    expect(screen.queryByRole('spinbutton', { name: 'Jumlah kok partai #7' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Semua/ }));
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Jumlah kok partai #7' })).toBeInTheDocument());
  });

  it('opens on billing once everything is validated, and settles a team in one click', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    const load = vi.spyOn(adminApi.shuttles, 'report').mockResolvedValue(validated());
    const pay = vi.spyOn(adminApi.shuttles, 'pay').mockResolvedValue({ id: 'payment-2', teamId: 'team-a', amount: 7500, note: null, createdAt: '2026-11-20T05:00:00.000Z' });
    renderAsAdmin(<Shuttles tournamentId={tournament.id} />);

    expect(await screen.findByRole('tab', { name: /Tagihan & pembayaran/ })).toHaveAttribute('aria-selected', 'true');
    const team = (await screen.findByRole('button', { name: 'Andi / Budi' })).closest('tr')!;
    expect(within(team).getByText('Belum lunas')).toBeInTheDocument();
    expect(within(team).getByText('Final')).toBeInTheDocument();
    expect(within(team).queryByText(/±/)).not.toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: 'Cahya / Dodi' }).closest('tr')!).getByText('Lunas')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Andi / Budi' }));
    fireEvent.click(await screen.findByRole('button', { name: /Tandai lunas/ }));
    await waitFor(() => expect(pay).toHaveBeenCalledWith(expect.anything(), tournament.id, { teamId: 'team-a', amount: 7500 }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it('settles a team right from its row, after one confirmation, and offers it only while something is owed', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    const load = vi.spyOn(adminApi.shuttles, 'report').mockResolvedValue(validated());
    const pay = vi.spyOn(adminApi.shuttles, 'pay').mockResolvedValue({ id: 'payment-3', teamId: 'team-a', amount: 7500, note: 'Lunas', createdAt: '2026-11-20T05:00:00.000Z' });
    renderAsAdmin(<Shuttles tournamentId={tournament.id} />);

    const owing = (await screen.findByRole('button', { name: 'Andi / Budi' })).closest('tr')!;
    // A team that is already settled has no button.
    expect(within(screen.getByRole('button', { name: 'Cahya / Dodi' }).closest('tr')!).queryByRole('button', { name: 'Lunas' })).not.toBeInTheDocument();

    fireEvent.click(within(owing).getByRole('button', { name: 'Lunas' }));
    expect(pay).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Tandai Andi / Budi lunas?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(pay).toHaveBeenCalledWith(expect.anything(), tournament.id, { teamId: 'team-a', amount: 7500, note: 'Lunas' }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it('finds a team by name (any case, any accent) in both steps, and says when nothing matches', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.shuttles, 'report').mockResolvedValue(report());
    renderAsAdmin(<Shuttles tournamentId={tournament.id} />);
    await openStep(/Tagihan/);
    await screen.findByRole('button', { name: 'Andi / Budi' });
    const teamRows = () => screen.queryAllByRole('button', { name: /^(Andi \/ Budi|Cahya \/ Dodi)$/ }).map((button) => button.textContent);

    fireEvent.change(screen.getByLabelText('Cari nama'), { target: { value: 'cahyá' } });
    await waitFor(() => expect(teamRows()).toEqual(['Cahya / Dodi']));

    fireEvent.change(screen.getByLabelText('Cari nama'), { target: { value: 'tidak ada' } });
    expect(await screen.findByText('Tidak ada tim atau pasangan dengan nama itu.')).toBeInTheDocument();
    await openStep(/Validasi kok/);
    expect(await screen.findByText('Tidak ada partai dengan nama atau nomor itu.')).toBeInTheDocument();
    await openStep(/Tagihan/);

    fireEvent.click(screen.getByRole('button', { name: 'Hapus pencarian' }));
    await waitFor(() => expect(teamRows()).toHaveLength(2));
  });

  it('empties the recap only after a reason and the tournament name are given', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    const load = vi.spyOn(adminApi.shuttles, 'report').mockResolvedValue(report());
    const reset = vi.spyOn(adminApi.shuttles, 'reset').mockResolvedValue({ matches: 2, paymentsDeleted: 1 });
    renderAsAdmin(<Shuttles tournamentId={tournament.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Kosongkan rekap kok' }));
    const dialog = await screen.findByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Ya, lanjutkan' });
    fireEvent.change(within(dialog).getByLabelText('Alasan'), { target: { value: 'Selesai uji coba' } });
    expect(go).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Ketik untuk memastikan'), { target: { value: tournament.name } });
    expect(go).toBeEnabled();
    fireEvent.click(go);
    await waitFor(() => expect(reset).toHaveBeenCalledWith(expect.anything(), tournament.id, 'Selesai uji coba'));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it('lets the desk validate a match as the referee counted it, or correct it first', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.shuttles, 'report').mockResolvedValue(report());
    const verify = vi.spyOn(adminApi.shuttles, 'verify').mockResolvedValue({});
    renderAsAdmin(<Shuttles tournamentId={tournament.id} />);

    const count = await screen.findByRole('spinbutton', { name: 'Jumlah kok partai #7' });
    expect(count).toHaveValue(3);
    fireEvent.click(screen.getByRole('button', { name: 'Validasi' }));
    await waitFor(() => expect(verify).toHaveBeenCalledWith(expect.anything(), 'match-1', 3));

    fireEvent.change(count, { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan & validasi' }));
    await waitFor(() => expect(verify).toHaveBeenLastCalledWith(expect.anything(), 'match-1', 4));
  });

  it('saves the rules, and asks for them first when the tournament does not count shuttles', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.shuttles, 'report').mockResolvedValue(report({ rules: null, matches: [], teams: [], payments: [] }));
    const save = vi.spyOn(adminApi.shuttles, 'updateRules').mockResolvedValue({});
    renderAsAdmin(<Shuttles tournamentId={tournament.id} />);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Hitung pemakaian kok di turnamen ini' }));
    expect(screen.queryByText('Tagihan per tim / pasangan')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Harga per kok (Rp)' }), { target: { value: '12000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan aturan kok' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), tournament.id, { freePerMatch: 2, pricePerShuttle: 12_000, billing: 'SPLIT' }));
  });
});
