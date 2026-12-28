import { TournamentSkeleton } from "@/components/public/page-skeleton";

/**
 * Links to a tournament prefetch down to here, so a click answers at once. It sits above
 * the layout that reads the tournament: prefetching a page of cards must not call the API.
 */
export default function Loading() {
  return <TournamentSkeleton />;
}
