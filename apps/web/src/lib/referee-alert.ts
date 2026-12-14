/**
 * The match desk's alarm for a court calling the referee: a two-tone ring made with Web
 * Audio so there is no file to load, repeating until it is stopped. Browsers only play
 * sound on a page the user has touched; until then it stays quiet (the card still flashes)
 * and starts at the first tap.
 */

/** Seconds from one ring to the next: about two seconds of tones, then a breath. */
const RING_EVERY = 3;

let audio: AudioContext | null = null;

function ring(context: AudioContext, output: AudioNode): void {
  const start = context.currentTime + 0.05;
  for (let note = 0; note < 8; note += 1) {
    const at = start + note * 0.25;
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.type = "triangle";
    tone.frequency.value = note % 2 === 0 ? 988 : 740;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.6, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.23);
    tone.connect(gain).connect(output);
    tone.start(at);
    tone.stop(at + 0.24);
  }
}

/** Starts ringing; the returned function silences it at once. */
export function startRefereeAlarm(): () => void {
  try {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return () => undefined;
    audio ??= new Context();
    const context = audio;
    const output = context.createGain();
    output.connect(context.destination);
    const resume = () => void context.resume?.().catch(() => undefined);
    let next = 0;
    const tick = () => {
      // Nothing is scheduled while the page may not play: it would all sound at once later.
      if (context.state !== "running") return resume();
      if (context.currentTime < next) return;
      ring(context, output);
      next = context.currentTime + RING_EVERY;
    };
    tick();
    const timer = setInterval(tick, 500);
    window.addEventListener("pointerdown", resume);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointerdown", resume);
      output.disconnect();
    };
  } catch {
    // No sound on this browser: the flashing card is still there.
    return () => undefined;
  }
}
