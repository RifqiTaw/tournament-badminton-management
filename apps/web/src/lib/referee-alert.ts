/**
 * The match desk's sound for a court calling the referee: three short two-tone chimes,
 * made with Web Audio so there is no file to load. Browsers only play sound on a page the
 * user has touched; the desk is always clicked, and a silent failure is harmless (the card
 * still flashes).
 */
let audio: AudioContext | null = null;

export function playRefereeAlert(): void {
  try {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    audio ??= new Context();
    const context = audio;
    void context.resume?.().catch(() => undefined);
    const start = context.currentTime + 0.05;
    for (let chime = 0; chime < 3; chime += 1) {
      for (const [offset, frequency] of [[0, 880], [0.16, 660]] as const) {
        const at = start + chime * 0.6 + offset;
        const tone = context.createOscillator();
        const gain = context.createGain();
        tone.type = "sine";
        tone.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.15);
        tone.connect(gain).connect(context.destination);
        tone.start(at);
        tone.stop(at + 0.16);
      }
    }
  } catch {
    // No sound on this browser: the flashing card is still there.
  }
}
