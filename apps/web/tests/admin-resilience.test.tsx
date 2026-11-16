import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { knockoutRoundOptions } from '@/components/admin/configuration-editor';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { ApiClientError, ApiNetworkError } from '@/lib/api/client';

const busy = () => new ApiClientError(503, { code: 'INTERNAL_ERROR', message: 'Server sibuk' } as never, 'request-1');

describe('admin resource loading', () => {
  it('retries a passing failure quietly instead of showing an error', async () => {
    const loader = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'Koneksi terputus.'))
      .mockRejectedValueOnce(busy())
      .mockResolvedValue('data');
    const { result } = renderHook(() => useAdminResource(loader, []));
    await waitFor(() => expect(result.current.data).toBe('data'), { timeout: 5000 });
    expect(result.current.error).toBeNull();
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it('does not retry a request the server refused on its merits', async () => {
    const refused = new ApiClientError(404, { code: 'NOT_FOUND', message: 'Tidak ditemukan' } as never, 'request-1');
    const loader = vi.fn<() => Promise<string>>().mockRejectedValue(refused);
    const { result } = renderHook(() => useAdminResource(loader, []));
    await waitFor(() => expect(result.current.error).toBe(refused));
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('keeps data on screen when a background reload fails', async () => {
    const refused = new ApiClientError(400, { code: 'VALIDATION_FAILED', message: 'x' } as never, 'request-1');
    const loader = vi.fn<() => Promise<string>>().mockResolvedValueOnce('first').mockRejectedValue(refused);
    const { result } = renderHook(() => useAdminResource(loader, []));
    await waitFor(() => expect(result.current.data).toBe('first'));
    await result.current.reload();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toBe('first');
    expect(result.current.error).toBeNull();
  });

  it('lets only the latest of overlapping loads write', async () => {
    let resolveSlow!: (value: string) => void;
    const loader = vi.fn<() => Promise<string>>()
      .mockReturnValueOnce(new Promise((resolve) => { resolveSlow = resolve; }))
      .mockResolvedValue('newer');
    const { result } = renderHook(() => useAdminResource(loader, []));
    await result.current.reload();
    resolveSlow('older');
    await waitFor(() => expect(result.current.data).toBe('newer'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.data).toBe('newer');
  });
});

describe('knockout round names for scoring overrides', () => {
  it('names the rounds of 16 groups with two through to a 32 bracket', () => {
    // Only the fields the round names depend on.
    const configuration = {
      groupStage: { enabled: true, groupCount: 16 },
      qualification: { topNPerGroup: 2, includeBestThirds: false, bestThirdCount: 0 },
      knockout: { thirdPlaceMatch: true },
    };
    expect(knockoutRoundOptions(configuration as never, 56).map((round) => round.label)).toEqual([
      '32 besar (babak 1)',
      '16 besar (babak 2)',
      'Perempat final (babak 3)',
      'Semifinal (babak 4)',
      'Final & perebutan juara 3 (babak 5)',
    ]);
  });
});
