import { Shuttlecock } from "@/components/public/court-art";
import { cn } from "@/lib/utils";

export interface SquadPlayer {
  readonly id: string;
  readonly name: string;
}

/** A tie's squad can be large; its card names this many and counts the rest. */
const MAX_SHOWN = 6;

/** The players of a squad, under its name. Those on court now stand out. */
export function SquadPlayers({
  players,
  onCourt = [],
  servingId,
  className,
}: {
  players: readonly SquadPlayer[];
  /** Ids of the players in the relay segment being played. */
  onCourt?: readonly string[];
  /** The one of them serving now. */
  servingId?: string | null | undefined;
  className?: string;
}) {
  if (players.length === 0) return null;
  const isPlaying = (player: SquadPlayer) => onCourt.includes(player.id);
  const shown =
    players.length <= MAX_SHOWN
      ? players
      : [...players.filter(isPlaying), ...players.filter((player) => !isPlaying(player))].slice(0, MAX_SHOWN);
  const hidden = players.length - shown.length;
  return (
    <ul className={cn("mt-1 space-y-0.5 text-xs font-normal leading-snug text-slate-600", className)}>
      {shown.map((player) => (
        <li key={player.id} className={cn("break-words", isPlaying(player) && "font-semibold text-brand-800")}>
          {player.name}
          {isPlaying(player) ? (
            <span
              role="img"
              aria-label="sedang main"
              title="Sedang main"
              className="ml-1.5 inline-block size-1.5 rounded-full bg-brand-600 align-middle motion-safe:animate-pulse"
            />
          ) : null}
          {player.id === servingId ? (
            <span role="img" aria-label="sedang servis" className="ml-1.5 inline-flex align-middle text-brand-700">
              <Shuttlecock className="size-3.5" />
            </span>
          ) : null}
        </li>
      ))}
      {hidden > 0 ? <li className="text-slate-500">+{hidden} pemain lain</li> : null}
    </ul>
  );
}
