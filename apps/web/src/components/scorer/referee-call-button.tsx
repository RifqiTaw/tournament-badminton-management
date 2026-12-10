"use client";

import type { RefereeCall, RefereeCallReason } from "@tournament/contracts";
import { Siren } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { scorerApi } from "@/lib/api/scorer";
import { refereeCallReasonLabel } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** While a call is open the phone asks how it stands this often, to see the desk handle it. */
const CHECK_EVERY_MS = 10_000;

const REASONS: RefereeCallReason[] = ["PROTEST", "SHUTTLES", "MEDICAL", "OTHER"];

/**
 * "Panggil referee": a small button off the score cards. The court's referee picks why,
 * and the match desk's card for this court flashes (with a sound) until the desk marks it
 * handled; the button stays lit meanwhile, and the call can be taken back. The same dialog
 * holds the cards and incidents of the match (`children`).
 */
export function RefereeCallButton({
  matchId,
  initial,
  className,
  canCall = true,
  children,
}: {
  /** False for a match without a court: there is nobody to call, only cards to note. */
  canCall?: boolean;
  /** More of the dialog, given how to close it. */
  children?: ((close: () => void) => ReactNode) | undefined;
  matchId: string;
  /** The call open when the match was read (the court's, whoever made it). */
  initial: RefereeCall | null | undefined;
  className?: string;
}) {
  const { api } = useAuth();
  const [call, setCall] = useState<RefereeCall | null>(initial ?? null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // A fresh read of the match (another phone, a reload) knows best.
  const initialAt = initial?.calledAt ?? null;
  const [readAt, setReadAt] = useState(initialAt);
  if (readAt !== initialAt) {
    setReadAt(initialAt);
    setCall(initial ?? null);
  }

  // Until the desk handles it: then the button goes quiet by itself.
  const active = call !== null;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      scorerApi.refereeCall(api, matchId).then(setCall, () => undefined);
    }, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [active, api, matchId]);

  async function run(operation: () => Promise<RefereeCall | null>) {
    setPending(true);
    setFailure(null);
    try {
      setCall(await operation());
      setOpen(false);
    } catch (cause) {
      setFailure(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setFailure(null);
      }}
    >
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={call ? `Referee dipanggil: ${refereeCallReasonLabel[call.reason]}` : "Referee dan kartu"}
          title={call ? "Referee sudah dipanggil, menunggu meja" : "Panggil referee, kartu, dan kejadian"}
          className={cn(
            "grid place-items-center rounded-2xl border active:scale-[0.98]",
            call
              ? "border-red-400 bg-red-600 text-white motion-safe:animate-ring-pulse"
              : "border-slate-300 bg-white text-red-700",
            className,
          )}
        >
          <Siren aria-hidden="true" className="size-6" />
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        {canCall ? <>
        <DialogHeader>
          <DialogTitle>{call ? "Referee sudah dipanggil" : "Panggil referee"}</DialogTitle>
          <DialogDescription>
            {call
              ? `Alasan: ${refereeCallReasonLabel[call.reason]}. Meja panggil melihat lapangan ini berkedip sampai referee datang. Pilih alasan lain untuk memanggil ulang.`
              : "Pilih alasannya. Lapangan ini di meja panggil langsung berkedip dan berbunyi."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2">
          {REASONS.map((reason) => (
            <Button
              key={reason}
              variant={call?.reason === reason ? "destructive" : "outline"}
              className="h-auto min-h-14 whitespace-normal text-base"
              disabled={pending}
              onClick={() => void run(() => scorerApi.callReferee(api, matchId, reason))}
            >
              {refereeCallReasonLabel[reason]}
            </Button>
          ))}
        </div>
        {call ? (
          <Button
            variant="ghost"
            disabled={pending}
            onClick={() => void run(() => scorerApi.cancelRefereeCall(api, matchId))}
          >
            Batalkan panggilan
          </Button>
        ) : null}
        {failure ? <p role="alert" className="text-sm text-red-700">{failure}</p> : null}
        </> : (
          <DialogHeader>
            <DialogTitle>Kartu dan kejadian</DialogTitle>
            <DialogDescription>Partai ini belum punya lapangan, jadi referee tidak bisa dipanggil dari sini.</DialogDescription>
          </DialogHeader>
        )}
        {children?.(() => setOpen(false))}
      </DialogContent>
    </Dialog>
  );
}
