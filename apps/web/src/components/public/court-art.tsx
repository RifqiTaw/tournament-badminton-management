import { cn } from "@/lib/utils";

/**
 * A top-down badminton court drawn to scale (13.4 m × 6.1 m, 1 unit = 10 cm).
 * Lines use `currentColor`, so the caller sets their colour with a text class.
 */
export function CourtLines({
  className,
  strokeWidth = 0.8,
}: {
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      viewBox="-2 -2 138 65"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      aria-hidden="true"
      className={className}
    >
      <rect x="0" y="0" width="134" height="61" />
      {/* Singles sidelines. */}
      <line x1="0" y1="4.6" x2="134" y2="4.6" />
      <line x1="0" y1="56.4" x2="134" y2="56.4" />
      {/* Short service lines, 1.98 m from the net. */}
      <line x1="47.2" y1="0" x2="47.2" y2="61" />
      <line x1="86.8" y1="0" x2="86.8" y2="61" />
      {/* Doubles long service lines. */}
      <line x1="7.6" y1="0" x2="7.6" y2="61" />
      <line x1="126.4" y1="0" x2="126.4" y2="61" />
      {/* Centre lines. */}
      <line x1="0" y1="30.5" x2="47.2" y2="30.5" />
      <line x1="86.8" y1="30.5" x2="134" y2="30.5" />
      {/* Net. */}
      <line
        x1="67"
        y1="-2"
        x2="67"
        y2="63"
        strokeWidth={strokeWidth * 2.2}
        strokeDasharray="1.2 1.2"
      />
    </svg>
  );
}

/** A shuttlecock seen from the side, cork pointing down-left. */
export function Shuttlecock({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn(className)}>
      <g transform="rotate(-35 32 32)">
        <path
          d="M20 6h24l-6 36H26z"
          fill="currentColor"
          fillOpacity="0.92"
        />
        <path
          d="M26 6l2 36M32 6v36M38 6l-2 36M22 18h20M23.5 30h17"
          stroke="black"
          strokeOpacity="0.12"
          strokeWidth="1.2"
          fill="none"
        />
        <rect x="25" y="41" width="14" height="4" rx="1" fill="#0f172a" fillOpacity="0.25" />
        <path d="M25 45h14v3a7 7 0 0 1-14 0z" fill="#fde68a" />
      </g>
    </svg>
  );
}
