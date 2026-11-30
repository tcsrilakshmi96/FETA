import "server-only";

// Where a set's time goes (founder, 30 Nov 2026: "I want the picks to be
// instant"): with FETA_TIMING=1 the server prints how long after the
// request each step finished. Off unless set.
let start = 0;
export const timingStart = () => {
  start = Date.now();
};
export const stamp = (step: string) => {
  if (process.env.FETA_TIMING === "1") console.log(`[timing] ${String(Date.now() - start).padStart(5)} ms  ${step}`);
};
