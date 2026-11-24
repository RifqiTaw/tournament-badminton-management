import type { ScorerMatch } from '@tournament/contracts';

/**
 * Same-device link between the scorer screen and a court monitor (a second window on
 * the same laptop, an external display, a cast tab). Every change on the scorer's
 * screen reaches the monitor at once, with no server in between — so it keeps working
 * while the internet is down. Other devices are reached through the server instead.
 */
const CHANNEL = 'court-scoreboard.v1';

export interface LocalScoreMessage {
  type: 'score';
  /** What the scorer's screen shows right now (it may be ahead of the server). */
  view: ScorerMatch;
  sentAt: number;
}

function open(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
}

let sender: BroadcastChannel | null | undefined;

export function publishLocalScore(view: ScorerMatch): void {
  if (sender === undefined) sender = open();
  try {
    sender?.postMessage({ type: 'score', view, sentAt: Date.now() } satisfies LocalScoreMessage);
  } catch {
    // A monitor on this device is a bonus; the server path still carries the score.
  }
}

export function subscribeLocalScore(listener: (message: LocalScoreMessage) => void): () => void {
  const channel = open();
  if (channel === null) return () => undefined;
  channel.onmessage = (event: MessageEvent<unknown>) => {
    const data = event.data as Partial<LocalScoreMessage> | null;
    if (data?.type === 'score' && data.view && typeof data.sentAt === 'number') listener(data as LocalScoreMessage);
  };
  return () => channel.close();
}
