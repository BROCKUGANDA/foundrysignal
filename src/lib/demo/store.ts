"use client";

// Demo session state. Deliberately separate from the real auth/session system:
// it lives in sessionStorage, is never sent to the server, and is cleared on
// exit. Nothing here creates a cookie, a database session or an audit event.

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { DemoRoleId } from "@/lib/demo/roles";
import { resetDemoMutable } from "@/lib/demo/data";

const safeStorage = {
  getItem: (name: string) => (typeof window === "undefined" ? null : window.sessionStorage.getItem(name)),
  setItem: (name: string, value: string) => {
    if (typeof window !== "undefined") window.sessionStorage.setItem(name, value);
  },
  removeItem: (name: string) => {
    if (typeof window !== "undefined") window.sessionStorage.removeItem(name);
  },
};

interface DemoState {
  active: boolean;
  roleId: DemoRoleId | null;
  /** Enter the sandbox as a role, resetting all simulated state. */
  enter: (roleId: DemoRoleId) => void;
  /** Switch role without leaving the sandbox (resets simulated state). */
  switchRole: (roleId: DemoRoleId) => void;
  exit: () => void;
}

export const useDemo = create<DemoState>()(
  persist(
    (set) => ({
      active: false,
      roleId: null,
      enter: (roleId) => {
        resetDemoMutable();
        set({ active: true, roleId });
      },
      switchRole: (roleId) => {
        resetDemoMutable();
        set({ active: true, roleId });
      },
      exit: () => {
        resetDemoMutable();
        set({ active: false, roleId: null });
      },
    }),
    {
      name: "fs-demo",
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({ active: s.active, roleId: s.roleId }),
    },
  ),
);

/** Non-hook read for the API client (which cannot call hooks). */
export function isDemoActive(): boolean {
  return typeof window !== "undefined" ? useDemo.getState().active : false;
}
