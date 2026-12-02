/**
 * Paystack Client & Pricing Definitions for WellQC Studio.
 */

import { PaymentStatus, BillingInterval } from "@/types/enums";

export type { PaymentStatus, TransactionStatus, BillingInterval } from "@/types/enums";

export interface PlanDefinition {
  id: string;
  name: string;
  badge?: string;
  description: string;
  amount_ngn: number;
  amount_usd: number;
  display_price_ngn: string;
  display_price_usd: string;
  interval: BillingInterval;
  features: string[];
  popular?: boolean;
}

export interface PlansResponse {
  plans: PlanDefinition[];
  paystack_public_key?: string | null;
}

export interface InitializePaymentResponse {
  authorization_url: string;
  access_code: string;
  reference: string;
  amount: number;
  currency: string;
  plan_id: string;
}

export interface PaymentVerificationResponse {
  status: PaymentStatus;
  reference: string;
  amount: number;
  currency: string;
  plan: string;
  paid_at?: string | null;
  tier: string;
  message: string;
}

/**
 * Fetch authoritative plans from the FastAPI backend.
 */
export async function getPlansCatalog(): Promise<PlansResponse> {
  const res = await fetch("/api/payments/plans", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Failed to load pricing plans (${res.status})`);
  }
  return res.json();
}

function extractApiError(errorData: unknown, fallback: string): string {
  if (!errorData || typeof errorData !== "object") return fallback;
  const obj = errorData as Record<string, unknown>;
  const detail = obj.detail ?? obj.error ?? obj.message;
  if (typeof detail === "string" && detail.trim()) {
    return detail;
  }
  if (Array.isArray(detail) && detail.length > 0) {
    const messages = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "msg" in item) {
          return String((item as { msg: unknown }).msg);
        }
        return "";
      })
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  if (detail && typeof detail === "object" && "message" in detail) {
    return String((detail as { message: unknown }).message);
  }
  return fallback;
}

/**
 * Initialize a Paystack transaction session.
 */
export async function initializePayment(
  planId: string,
  currency: "NGN" | "USD" = "NGN",
  callbackUrl?: string
): Promise<InitializePaymentResponse> {
  const res = await fetch("/api/payments/initialize", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      plan_id: planId,
      currency,
      callback_url: callbackUrl,
    }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(extractApiError(errorData, `Payment initialization failed (${res.status})`));
  }

  return res.json();
}

/**
 * Verify a Paystack transaction reference after checkout redirect.
 */
export async function verifyPaymentReference(
  reference: string
): Promise<PaymentVerificationResponse> {
  const res = await fetch(`/api/payments/verify/${encodeURIComponent(reference)}`, {
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(extractApiError(errorData, `Payment verification failed (${res.status})`));
  }

  return res.json();
}

export interface PaymentHistoryItem {
  id: string;
  reference: string;
  amount: number;
  currency: string;
  plan: string;
  status: PaymentStatus;
  channel?: string | null;
  paidAt?: string | null;
  createdAt: string;
}

export interface PaymentHistoryResponse {
  currentTier: string;
  transactions: PaymentHistoryItem[];
}

/**
 * Fetch authenticated user's payment transaction history.
 */
export async function getPaymentHistory(): Promise<PaymentHistoryResponse> {
  const res = await fetch("/api/payments/history", { cache: "no-store" });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(extractApiError(errorData, `Failed to fetch payment history (${res.status})`));
  }
  return res.json();
}

