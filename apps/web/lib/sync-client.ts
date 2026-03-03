import type { InventoryDatabase } from "@/lib/schema";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export type SyncUser = {
  id: string;
  email: string;
  name: string;
  paidUntil: string | null;
  cloudinaryFolder: string;
  latestSync: {
    publicId: string;
    secureUrl: string;
    bytes: number;
    checksum: string;
    syncedAt: string;
  } | null;
  createdAt: string;
  updatedAt: string;
};

export type SyncLog = {
  id: string;
  createdAt: string;
  type: string;
  message: string;
  meta: Record<string, unknown>;
};

async function apiRequest<T>(path: string, init?: RequestInit, token?: string) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });

  const payload = (await response.json().catch(() => null)) as { error?: string } & T;

  if (!response.ok) {
    throw new Error(payload?.error || `Request failed with ${response.status}`);
  }

  return payload;
}

export function getApiBaseUrl() {
  return API_BASE_URL;
}

export function getGoogleLoginUrl(returnTo?: string) {
  const url = new URL(`${API_BASE_URL}/auth/google/start`);

  if (returnTo) {
    url.searchParams.set("returnTo", returnTo);
  }

  return url.toString();
}

export function getSession(token: string) {
  return apiRequest<{ user: SyncUser; access: { canSync: boolean } }>("/auth/session", undefined, token);
}

export function logout(token: string) {
  return apiRequest<{ ok: boolean }>("/auth/logout", { method: "POST", body: JSON.stringify({}) }, token);
}

export function activateAnnualSync(token: string, returnTo?: string) {
  return apiRequest<{ ok: boolean; approveUrl: string }>(
    "/billing/paypal/create-order",
    { method: "POST", body: JSON.stringify({ returnTo }) },
    token,
  );
}

export function pushInventory(token: string, state: InventoryDatabase) {
  return apiRequest<{ ok: boolean; user: SyncUser; sync: SyncUser["latestSync"] }>(
    "/sync/push",
    {
      method: "POST",
      body: JSON.stringify({ state }),
    },
    token,
  );
}

export function pullInventory(token: string) {
  return apiRequest<{ ok: boolean; state: InventoryDatabase; sync: SyncUser["latestSync"] }>(
    "/sync/pull",
    undefined,
    token,
  );
}

export function getSyncLogs(token: string) {
  return apiRequest<{ logs: SyncLog[] }>("/logs", undefined, token);
}
