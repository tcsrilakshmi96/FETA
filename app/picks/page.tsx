import { Suspense } from "react";
import Picks from "@/components/Picks";

// The list reads its address (useSearchParams), which needs Suspense.
export default function PicksPage() {
  return (
    <Suspense>
      <Picks />
    </Suspense>
  );
}
