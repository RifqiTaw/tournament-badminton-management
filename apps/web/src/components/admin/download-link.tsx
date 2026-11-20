import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Opens a printable document (/print/*) in a new tab, where it can be saved as PDF or
 * downloaded as Excel. A new tab keeps the admin's place in the workspace.
 */
export function DownloadLink({ href, label, tone = "dark" }: { href: string; label: string; tone?: "dark" | "light" }) {
  return (
    <Button
      asChild
      size="sm"
      variant="outline"
      className={cn(tone === "dark" && "border-white/20 bg-white/10 text-white hover:bg-white/20")}
    >
      <a href={href} target="_blank" rel="noopener">
        <Download aria-hidden="true" className="size-4" />
        {label}
      </a>
    </Button>
  );
}
