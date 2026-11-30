import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

// Where a set's time goes (founder, 30 Nov 2026: "I want the picks to be
// instant"): each step's time since the request began, printed with
// FETA_TIMING=1 and sent back to test accounts only (engine.ts), so a live
// test can see it. Nothing is stored.
type Steps = { start: number; steps: string[]; test: boolean };
const store = new AsyncLocalStorage<Steps>();

export const timingStart = () => store.enterWith({ start: Date.now(), steps: [], test: false });

export const stamp = (step: string) => {
  const s = store.getStore();
  if (!s) return;
  const line = `${String(Date.now() - s.start).padStart(5)} ms  ${step}`;
  s.steps.push(line);
  if (process.env.FETA_TIMING === "1") console.log(`[timing] ${line}`);
};

// A test account's request: its reply carries the steps.
export const timingForTest = (test: boolean) => {
  const s = store.getStore();
  if (s) s.test = test;
};
export const timingSteps = () => {
  const s = store.getStore();
  return s?.test ? s.steps : undefined;
};
