"use client";

import { createContext, useContext } from "react";

export interface AppUser {
  id?: string;
  name: string;
  email: string;
  department: string;
  organizationId?: string | null;
  organizationName?: string | null;
  orgRole?: string;
  role: string;
  tier: string;
  avatarUrl?: string;
  freeChecksUsed?: number;
  ndaAcceptedAt?: string | null;
}

export const UserContext = createContext<AppUser | null>(null);

export function useCurrentUser(): AppUser | null {
  return useContext(UserContext);
}
