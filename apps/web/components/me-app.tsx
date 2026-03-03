"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { persistAuthToken, readPersistedAuthToken } from "@/lib/auth-storage";
import { activateAnnualSync, getApiBaseUrl, getGoogleLoginUrl, getSession, getSyncLogs, logout, pullInventory, pushInventory, type SyncLog, type SyncUser } from "@/lib/sync-client";
import { readInventoryState, writeInventoryState } from "@/lib/storage";

type SyncActionState = "push" | "pull" | "payment" | "login" | null;

export function MeApp({ version }: { version: string }) {
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [syncUser, setSyncUser] = useState<SyncUser | null>(null);
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>([]);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncAction, setSyncAction] = useState<SyncActionState>(null);
  const [isSessionHydrating, setIsSessionHydrating] = useState(true);

  const hasPaidSync = Boolean(syncUser?.paidUntil && new Date(syncUser.paidUntil).getTime() > Date.now());

  const refreshSyncLogs = async (token: string) => {
    const payload = await getSyncLogs(token);
    setSyncLogs(payload.logs);
  };

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const currentUrl = new URL(window.location.href);
    const urlToken = currentUrl.searchParams.get("syncToken");
    const urlError = currentUrl.searchParams.get("syncError");
    const urlNotice = currentUrl.searchParams.get("syncNotice");
    const token = urlToken || readPersistedAuthToken();

    if (urlToken || urlError || urlNotice) {
      currentUrl.searchParams.delete("syncToken");
      currentUrl.searchParams.delete("syncError");
      currentUrl.searchParams.delete("syncNotice");
      window.history.replaceState({}, "", currentUrl.toString());
    }

    if (urlError) {
      setSyncError(urlError);
    }

    if (urlNotice) {
      setSyncNotice(urlNotice);
    }

    if (!token) {
      setIsSessionHydrating(false);
      return;
    }

    if (urlToken) {
      persistAuthToken(urlToken);
    }

    void (async () => {
      try {
        const payload = await getSession(token);
        setAuthToken(token);
        setSyncUser(payload.user);
        await refreshSyncLogs(token);
        setSyncError(null);
        if (urlToken) {
          setSyncNotice("Signed in with Google.");
        }
      } catch (error) {
        persistAuthToken(null);
        setAuthToken(null);
        setSyncUser(null);
        setSyncLogs([]);
        setSyncError(error instanceof Error ? error.message : "Session restore failed");
      } finally {
        setIsSessionHydrating(false);
      }
    })();
  }, []);

  const handleGoogleLogin = () => {
    if (typeof window === "undefined") {
      return;
    }

    setSyncAction("login");
    setSyncError(null);
    setSyncNotice(null);
    window.location.href = getGoogleLoginUrl(`${window.location.origin}/me`);
  };

  const handleLogout = async () => {
    setSyncAction("login");
    setSyncError(null);
    setSyncNotice(null);

    try {
      if (authToken) {
        await logout(authToken);
      }
    } catch {
      // Clear local session regardless of remote state.
    } finally {
      persistAuthToken(null);
      setAuthToken(null);
      setSyncUser(null);
      setSyncLogs([]);
      setSyncAction(null);
      setSyncNotice("Signed out on this device.");
    }
  };

  const handleActivateSync = async () => {
    if (!authToken || typeof window === "undefined") {
      setSyncError("Sign in first.");
      return;
    }

    setSyncAction("payment");
    setSyncError(null);
    setSyncNotice(null);

    try {
      const payload = await activateAnnualSync(authToken, `${window.location.origin}/me`);
      window.location.href = payload.approveUrl;
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : "Payment failed");
      setSyncAction(null);
    }
  };

  const handlePushSync = async () => {
    if (!authToken) {
      setSyncError("Sign in first.");
      return;
    }

    setSyncAction("push");
    setSyncError(null);
    setSyncNotice(null);

    try {
      const state = readInventoryState();
      const payload = await pushInventory(authToken, state);
      setSyncUser(payload.user);
      await refreshSyncLogs(authToken);
      setSyncNotice("Local inventory pushed to Cloudinary.");
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : "Push failed");
    } finally {
      setSyncAction(null);
    }
  };

  const handlePullSync = async () => {
    if (!authToken) {
      setSyncError("Sign in first.");
      return;
    }

    setSyncAction("pull");
    setSyncError(null);
    setSyncNotice(null);

    try {
      const payload = await pullInventory(authToken);
      writeInventoryState(payload.state.items, payload.state.trash);
      setSyncUser((current) =>
        current
          ? {
              ...current,
              latestSync: payload.sync || current.latestSync,
            }
          : current,
      );
      await refreshSyncLogs(authToken);
      setSyncNotice("Cloud inventory pulled onto this device.");
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : "Pull failed");
    } finally {
      setSyncAction(null);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8">
      <section className="rounded-[1rem] border border-[var(--border)] bg-[rgba(255,255,255,0.82)] p-6 shadow-[var(--shadow)] backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.4em] text-[var(--text-muted)]">myInv / me</p>
            <h1 className="mt-3 text-4xl font-semibold tracking-[-0.04em] text-[var(--text)]">Account and sync</h1>
            <p className="mt-2 text-sm text-[var(--text-muted)]">
              Google login, annual sync access, and device sync controls live here now.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1 text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">
              v{version}
            </p>
            <Link href="/" className={secondaryButtonClassName}>
              Back to inventory
            </Link>
          </div>
        </div>
      </section>

      <section className="rounded-[1rem] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[var(--shadow)]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.25em] text-[var(--text-muted)]">Sync access</p>
            <h2 className="mt-2 text-2xl font-semibold text-[var(--text)]">Google login + annual cloud sync</h2>
            <p className="mt-2 text-sm text-[var(--text-muted)]">
              API: {getApiBaseUrl()} · Google login and PayPal checkout are live.
            </p>
            <p className="mt-1 text-sm text-[var(--text-muted)]">
              Auto-sync pushes local changes every 90 seconds while sync is unlocked.
            </p>
          </div>
          {syncUser ? (
            <button type="button" onClick={handleLogout} className={secondaryButtonClassName}>
              Sign out
            </button>
          ) : null}
        </div>

        {syncUser ? (
          <div className="mt-5 space-y-4">
            <div className="grid gap-3 rounded-[0.75rem] border border-[var(--border)] bg-[var(--surface-muted)] p-4 sm:grid-cols-2">
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">Account</p>
                <p className="mt-2 text-sm font-medium text-[var(--text)]">{syncUser.name}</p>
                <p className="text-sm text-[var(--text-muted)]">{syncUser.email}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">Sync status</p>
                <p className="mt-2 text-sm font-medium text-[var(--text)]">{hasPaidSync ? "Unlocked" : "Locked"}</p>
                <p className="text-sm text-[var(--text-muted)]">
                  {syncUser.paidUntil
                    ? `Paid until ${new Date(syncUser.paidUntil).toLocaleDateString()}`
                    : "Annual sync not active yet"}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {!hasPaidSync ? (
                <button
                  type="button"
                  onClick={handleActivateSync}
                  disabled={syncAction !== null}
                  className="rounded-full border border-[var(--text)] bg-[var(--text)] px-4 py-2 text-sm text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {syncAction === "payment" ? "Redirecting..." : "Unlock sync for $10/year"}
                </button>
              ) : null}
              <button
                type="button"
                onClick={handlePushSync}
                disabled={!hasPaidSync || syncAction !== null}
                className={secondaryButtonClassName}
              >
                {syncAction === "push" ? "Pushing..." : "Push this device to cloud"}
              </button>
              <button
                type="button"
                onClick={handlePullSync}
                disabled={!hasPaidSync || syncAction !== null}
                className={secondaryButtonClassName}
              >
                {syncAction === "pull" ? "Pulling..." : "Pull cloud to this device"}
              </button>
            </div>

            <div className="rounded-[0.75rem] border border-[var(--border)] bg-[var(--surface-muted)] p-4">
              <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">Latest sync</p>
              <p className="mt-2 text-sm text-[var(--text)]">
                {syncUser.latestSync?.syncedAt
                  ? `Last push ${new Date(syncUser.latestSync.syncedAt).toLocaleString()}`
                  : "No Cloudinary sync file uploaded yet"}
              </p>
              {syncUser.latestSync ? (
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {syncUser.latestSync.publicId} · {syncUser.latestSync.bytes} bytes
                </p>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={syncAction !== null || isSessionHydrating}
              className="rounded-full border border-[var(--text)] bg-[var(--text)] px-4 py-3 text-sm text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSessionHydrating || syncAction === "login" ? "Connecting..." : "Continue with Google"}
            </button>
            <p className="text-sm text-[var(--text-muted)]">
              You will be redirected to Google and returned here after approval.
            </p>
          </div>
        )}

        {syncNotice ? <p className="mt-4 text-sm text-[var(--text)]">{syncNotice}</p> : null}
        {syncError ? <p className="mt-4 text-sm text-[var(--text-muted)]">{syncError}</p> : null}

        {syncLogs.length > 0 ? (
          <div className="mt-5 rounded-[0.75rem] border border-[var(--border)] bg-[var(--surface-muted)] p-4">
            <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">Recent sync logs</p>
            <div className="mt-3 grid gap-2">
              {syncLogs.slice(0, 8).map((entry) => (
                <div key={entry.id} className="rounded-[0.65rem] border border-[var(--border)] bg-white px-3 py-2">
                  <p className="text-sm font-medium text-[var(--text)]">{entry.message}</p>
                  <p className="mt-1 text-xs uppercase tracking-[0.18em] text-[var(--text-muted)]">
                    {entry.type} · {new Date(entry.createdAt).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>
    </main>
  );
}

const secondaryButtonClassName =
  "rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-2 text-sm text-[var(--text)] transition hover:border-[var(--border-strong)] hover:bg-white disabled:cursor-not-allowed disabled:opacity-60";
