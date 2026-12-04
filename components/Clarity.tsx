"use client";

import { useEffect } from "react";
import { startAnalytics } from "@/lib/analytics";

// Starts Clarity on every screen for people who said yes (lib/analytics.ts).
export default function Clarity() {
  useEffect(() => startAnalytics(), []);
  return null;
}
