import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FullScreenButton } from '@/components/scorer/full-screen-button';
import { startRefereeAlarm } from '@/lib/referee-alert';

const context = {
  state: 'suspended' as AudioContextState,
  currentTime: 0,
  destination: {},
  tones: 0,
  resume: vi.fn(async () => undefined),
  createGain: () => ({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (to: unknown) => to, disconnect: vi.fn() }),
  createOscillator: () => {
    context.tones += 1;
    return { type: '', frequency: { value: 0 }, connect: (to: unknown) => to, start() {}, stop() {} };
  },
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-fullscreen');
});

describe('referee alarm', () => {
  it('keeps ringing until it is silenced, and queues nothing while the page may not play', () => {
    vi.useFakeTimers();
    vi.stubGlobal('AudioContext', function AudioContext() { return context; });
    const silence = startRefereeAlarm();
    act(() => void vi.advanceTimersByTime(10_000));
    expect(context.tones).toBe(0);
    expect(context.resume).toHaveBeenCalled();

    // The first tap lets the page play.
    context.state = 'running';
    act(() => void vi.advanceTimersByTime(500));
    const oneRing = context.tones;
    expect(oneRing).toBeGreaterThan(0);
    for (let second = 0; second < 6; second += 1) {
      context.currentTime += 1;
      act(() => void vi.advanceTimersByTime(1000));
    }
    expect(context.tones).toBe(oneRing * 3);

    silence();
    context.currentTime += 60;
    act(() => void vi.advanceTimersByTime(10_000));
    expect(context.tones).toBe(oneRing * 3);
  });
});

describe('full screen button', () => {
  it('asks the browser for the whole screen, and gives it back when the browser leaves it', async () => {
    const root = document.documentElement;
    const request = vi.fn(async () => undefined);
    Object.defineProperty(root, 'requestFullscreen', { configurable: true, value: request });
    render(<FullScreenButton />);

    fireEvent.click(screen.getByRole('button', { name: 'Layar penuh' }));
    expect(request).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Keluar dari layar penuh' })).toBeInTheDocument();
    expect(root).toHaveAttribute('data-fullscreen');

    // Esc or the phone's back button.
    fireEvent(document, new Event('fullscreenchange'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Layar penuh' })).toBeInTheDocument());
    expect(root).not.toHaveAttribute('data-fullscreen');
    Reflect.deleteProperty(root, 'requestFullscreen');
  });
});
