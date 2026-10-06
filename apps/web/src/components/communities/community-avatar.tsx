import { cn } from "@/lib/utils";

const GRADIENTS = [
  "from-brand-500 to-brand-800",
  "from-brand-700 to-slate-900",
  "from-accent-400 to-brand-700",
  "from-slate-600 to-brand-900",
  "from-brand-400 to-brand-700",
];

/** Up to two initials from a name: "Bedahulu Badminton Club" → "BB". */
export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0][0], words[1][0]] : [...(words[0] ?? "?").slice(0, 2)];
  return letters.join("").toUpperCase();
}

/** The same name always gets the same gradient, so a community is recognisable at a glance. */
function gradientFor(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return GRADIENTS[Math.abs(hash) % GRADIENTS.length];
}

export function CommunityAvatar({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-12 shrink-0 place-items-center rounded-xl bg-gradient-to-br font-black text-white shadow-sm",
        gradientFor(name),
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
