import type { CategoryDetail } from "@tournament/contracts";
import Link from "next/link";

import { LinkPending } from "@/components/ui/link-pending";
import { cn } from "@/lib/utils";

/** Chooses the category a section shows. Kept in the address (`?category=`), so it can be shared. */
export function CategoryPicker({
  categories,
  selectedId,
  basePath,
}: {
  categories: readonly Pick<CategoryDetail, "id" | "name">[];
  selectedId: string;
  basePath: string;
}) {
  if (categories.length < 2) return null;
  return (
    <nav
      aria-label="Pilih kategori"
      className="scrollbar-none -mx-4 mb-5 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:px-0"
    >
      {categories.map((category) => {
        const selected = category.id === selectedId;
        return (
          <Link
            key={category.id}
            href={`${basePath}?category=${category.id}`}
            scroll={false}
            aria-current={selected ? "true" : undefined}
            className={cn(
              "relative inline-flex min-h-10 shrink-0 items-center overflow-hidden rounded-full border px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 motion-reduce:transition-none",
              selected
                ? "border-brand-700 bg-brand-50 text-brand-800"
                : "border-slate-200 bg-white text-slate-600 hover:border-brand-300 hover:text-brand-800",
            )}
          >
            {category.name}
            <LinkPending />
          </Link>
        );
      })}
    </nav>
  );
}
