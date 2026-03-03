"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useDropzone } from "react-dropzone";
import { zodResolver } from "@hookform/resolvers/zod";

import {
  inventoryFormSchema,
  type DeletedInventoryItem,
  type InventoryFormValues,
  type InventoryDatabase,
  type InventoryItem,
} from "@/lib/schema";
import { persistAuthToken, readPersistedAuthToken } from "@/lib/auth-storage";
import { addIntervalCallback, setIntervalServiceEnabled, startIntervalService, stopIntervalService } from "@/lib/interval-service";
import { createId } from "@/lib/utils";
import { activateAnnualSync, getGoogleLoginUrl, getSession, pushInventory, type SyncUser } from "@/lib/sync-client";
import { createInventoryState, exportInventory, importInventory, readInventoryState, writeInventoryState } from "@/lib/storage";

const defaultValues: InventoryFormValues = {
  name: "",
  hobby: "",
  box: "",
  description: "",
  imageUrl: null,
  imagePublicId: null,
};

type UploadState =
  | { status: "idle" }
  | { status: "uploading"; fileName: string }
  | { status: "error"; message: string };

type ItemImageUploadState =
  | { status: "idle" }
  | { status: "uploading"; itemId: string }
  | { status: "error"; itemId: string; message: string };

type SaveToastState = {
  id: string;
  name: string;
  imageUrl: string | null;
  phase: "entering" | "visible" | "leaving";
} | null;

type DeleteDialogState = {
  id: string;
  name: string;
} | null;

type ContextMenuState = {
  x: number;
  y: number;
} | null;

type SwipeGestureState = {
  startY: number | null;
  startX: number | null;
};

type SwipePanelActionState = "login" | "payment" | null;

export function InventoryApp({ version }: { version: string }) {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [trashItems, setTrashItems] = useState<DeletedInventoryItem[]>([]);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [syncUser, setSyncUser] = useState<SyncUser | null>(null);
  const [swipePanelAction, setSwipePanelAction] = useState<SwipePanelActionState>(null);
  const [swipePanelNotice, setSwipePanelNotice] = useState<string | null>(null);
  const [swipePanelError, setSwipePanelError] = useState<string | null>(null);
  const [, setIsSessionHydrating] = useState(true);
  const [query, setQuery] = useState("");
  const [hobbyFilter, setHobbyFilter] = useState("all");
  const [isImporting, setIsImporting] = useState(false);
  const [uploadState, setUploadState] = useState<UploadState>({ status: "idle" });
  const [itemImageUploadState, setItemImageUploadState] = useState<ItemImageUploadState>({ status: "idle" });
  const [saveToast, setSaveToast] = useState<SaveToastState>(null);
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [isSwipeMenuOpen, setIsSwipeMenuOpen] = useState(false);
  const [isSwipeHintVisible, setIsSwipeHintVisible] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const itemImageInputRef = useRef<HTMLInputElement | null>(null);
  const pendingImageItemIdRef = useRef<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLElement>());
  const latestInventoryStateRef = useRef<InventoryDatabase>(createInventoryState([], []));
  const latestAuthTokenRef = useRef<string | null>(null);
  const latestHasPaidSyncRef = useRef(false);
  const autoSyncInFlightRef = useRef(false);
  const lastSyncedSignatureRef = useRef<string | null>(null);
  const autoSyncHandlerRef = useRef<() => Promise<void>>(async () => {});
  const swipeGestureRef = useRef<SwipeGestureState>({ startY: null, startX: null });

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    watch,
    setValue,
    reset,
  } = useForm<InventoryFormValues>({
    resolver: zodResolver(inventoryFormSchema),
    defaultValues,
  });

  const previewImage = watch("imageUrl");
  const hasPaidSync = Boolean(syncUser?.paidUntil && new Date(syncUser.paidUntil).getTime() > Date.now());
  const hasSyncedAtLeastOnce = Boolean(syncUser?.latestSync?.syncedAt);
  const syncHealthy = Boolean(authToken && hasPaidSync && hasSyncedAtLeastOnce);
  const syncStatusTitle = syncHealthy ? "Sync is healthy" : "Sync needs setup";
  const syncStatusDescription = !authToken
    ? "Login from Me to connect this device."
    : !hasPaidSync
      ? "Buy the annual sync plan to unlock multi-device access."
        : hasSyncedAtLeastOnce
          ? `Last sync ${new Date(syncUser?.latestSync?.syncedAt || "").toLocaleString()}`
          : "Plan is active, but this device has not synced yet.";

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    if (hasPaidSync) {
      setIsSwipeHintVisible(false);
      return;
    }

    let showTimeoutId: number | null = null;
    let hideTimeoutId: number | null = null;
    let intervalId: number | null = null;

    const showHint = () => {
      setIsSwipeHintVisible(true);

      if (hideTimeoutId !== null) {
        window.clearTimeout(hideTimeoutId);
      }

      hideTimeoutId = window.setTimeout(() => {
        setIsSwipeHintVisible(false);
      }, 60_000);
    };

    showHint();
    intervalId = window.setInterval(showHint, 10 * 60_000);

    return () => {
      if (showTimeoutId !== null) {
        window.clearTimeout(showTimeoutId);
      }

      if (hideTimeoutId !== null) {
        window.clearTimeout(hideTimeoutId);
      }

      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, [hasPaidSync]);

  useEffect(() => {
    const initialState = readInventoryState();
    setItems(initialState.items);
    setTrashItems(initialState.trash);
    setIsHydrated(true);
  }, []);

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
      setSwipePanelError(urlError);
    }

    if (urlNotice) {
      setSwipePanelNotice(urlNotice);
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
        setSwipePanelError(null);
        if (urlToken) {
          setSwipePanelNotice("Signed in with Google.");
        }
      } catch (error) {
        persistAuthToken(null);
        setAuthToken(null);
        setSyncUser(null);
      } finally {
        setIsSessionHydrating(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }

    writeInventoryState(items, trashItems);
  }, [isHydrated, items, trashItems]);

  useEffect(() => {
    latestInventoryStateRef.current = createInventoryState(items, trashItems);
  }, [items, trashItems]);

  useEffect(() => {
    latestAuthTokenRef.current = authToken;
  }, [authToken]);

  useEffect(() => {
    latestHasPaidSyncRef.current = hasPaidSync;
  }, [hasPaidSync]);

  useEffect(() => {
    autoSyncHandlerRef.current = async () => {
      const token = latestAuthTokenRef.current;

      if (!token || !latestHasPaidSyncRef.current || autoSyncInFlightRef.current) {
        return;
      }

      const nextState = latestInventoryStateRef.current;
      const nextSignature = JSON.stringify(nextState);

      if (lastSyncedSignatureRef.current === nextSignature) {
        return;
      }

      autoSyncInFlightRef.current = true;

      try {
        const payload = await pushInventory(token, nextState);
        setSyncUser(payload.user);
        lastSyncedSignatureRef.current = nextSignature;
      } catch {
      } finally {
        autoSyncInFlightRef.current = false;
      }
    };
  }, [items, trashItems, authToken, hasPaidSync]);

  useEffect(() => {
    startIntervalService();
    const removeCallback = addIntervalCallback(async () => {
      await autoSyncHandlerRef.current();
    });

    return () => {
      removeCallback();
      stopIntervalService();
    };
  }, []);

  useEffect(() => {
    setIntervalServiceEnabled(Boolean(authToken && hasPaidSync));
  }, [authToken, hasPaidSync]);

  const hobbies = useMemo(() => {
    return Array.from(new Set(items.map((item) => item.hobby))).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const filteredItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();

    return items
      .filter((item) => (hobbyFilter === "all" ? true : item.hobby === hobbyFilter))
      .filter((item) => {
        if (!normalizedQuery) {
          return true;
        }

        const haystack = [item.name, item.description, item.hobby, item.box].join(" ").toLowerCase();
        return haystack.includes(normalizedQuery);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [hobbyFilter, items, query]);

  const uploadImage = async (file: File) => {
    const base64 = await fileToDataUrl(file);
    const response = await fetch("/api/upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: base64 }),
    });

    const payload = (await response.json()) as {
      secureUrl?: string;
      publicId?: string;
      error?: string;
    };

    if (!response.ok || !payload.secureUrl) {
      throw new Error(payload.error || "Upload failed");
    }

    return {
      imageUrl: payload.secureUrl,
      imagePublicId: payload.publicId || null,
    };
  };

  const onDrop = async (acceptedFiles: File[]) => {
    const file = acceptedFiles[0];

    if (!file) {
      return;
    }

    setUploadState({ status: "uploading", fileName: file.name });

    try {
      const uploadedImage = await uploadImage(file);
      setValue("imageUrl", uploadedImage.imageUrl, { shouldValidate: true });
      setValue("imagePublicId", uploadedImage.imagePublicId, { shouldValidate: true });
      setUploadState({ status: "idle" });
    } catch (error) {
      setUploadState({
        status: "error",
        message: error instanceof Error ? error.message : "Upload failed",
      });
    }
  };

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDrop,
    multiple: false,
    noClick: true,
    accept: {
      "image/*": [],
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    const now = new Date().toISOString();
    const nextItem: InventoryItem = {
      id: createId(),
      name: values.name.trim(),
      description: values.description.trim(),
      hobby: values.hobby.trim(),
      box: values.box.trim(),
      imageUrl: values.imageUrl,
      imagePublicId: values.imagePublicId,
      createdAt: now,
      updatedAt: now,
    };

    setItems((current) => [nextItem, ...current]);
    setSaveToast({
      id: nextItem.id,
      name: nextItem.name,
      imageUrl: nextItem.imageUrl,
      phase: "entering",
    });

    reset(defaultValues);
    setUploadState({ status: "idle" });
  });

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleImportChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    setIsImporting(true);
    setImportError(null);

    try {
      const imported = await importInventory(file);
      setItems(imported.items);
      setTrashItems(imported.trash);
    } catch {
      setImportError("The selected file is not a valid myInv export.");
    } finally {
      setIsImporting(false);
      event.target.value = "";
    }
  };

  const handleSwipeGoogleLogin = () => {
    if (typeof window === "undefined") {
      return;
    }

    setSwipePanelAction("login");
    setSwipePanelError(null);
    setSwipePanelNotice(null);
    window.location.href = getGoogleLoginUrl(`${window.location.origin}${window.location.pathname}`);
  };

  const handleSwipeUnlockPlan = async () => {
    if (!authToken || typeof window === "undefined") {
      setSwipePanelError("Sign in first.");
      return;
    }

    setSwipePanelAction("payment");
    setSwipePanelError(null);
    setSwipePanelNotice(null);

    try {
      const payload = await activateAnnualSync(authToken, `${window.location.origin}${window.location.pathname}`);
      window.location.href = payload.approveUrl;
    } catch (error) {
      setSwipePanelError(error instanceof Error ? error.message : "Payment failed");
      setSwipePanelAction(null);
    }
  };

  const requestDeleteItem = (id: string, name: string) => {
    setDeleteDialog({ id, name });
  };

  const confirmDeleteItem = () => {
    if (!deleteDialog) {
      return;
    }

    const deletedAt = new Date().toISOString();
    setItems((current) => {
      const target = current.find((item) => item.id === deleteDialog.id);

      if (!target) {
        return current;
      }

      setTrashItems((trashCurrent) => [{ ...target, deletedAt }, ...trashCurrent]);
      return current.filter((item) => item.id !== deleteDialog.id);
    });
    setDeleteDialog(null);
  };

  const emptyTrash = () => {
    setTrashItems([]);
    setIsTrashOpen(false);
  };

  const restoreTrashItem = (itemId: string, deletedAt: string) => {
    const sourceItem = trashItems.find((item) => item.id === itemId && item.deletedAt === deletedAt);

    if (!sourceItem) {
      return;
    }

    const restoredItem: InventoryItem = {
      id: sourceItem.id,
      name: sourceItem.name,
      description: sourceItem.description,
      hobby: sourceItem.hobby,
      box: sourceItem.box,
      imageUrl: sourceItem.imageUrl,
      imagePublicId: sourceItem.imagePublicId,
      createdAt: sourceItem.createdAt,
      updatedAt: new Date().toISOString(),
    };

    setTrashItems((current) => current.filter((item) => !(item.id === itemId && item.deletedAt === deletedAt)));

    setItems((current) => [restoredItem, ...current]);
    setSaveToast({
      id: restoredItem.id,
      name: restoredItem.name,
      imageUrl: restoredItem.imageUrl,
      phase: "entering",
    });
    setIsTrashOpen(false);
  };

  const handleAddImageClick = (itemId: string) => {
    pendingImageItemIdRef.current = itemId;
    setItemImageUploadState({ status: "idle" });
    itemImageInputRef.current?.click();
  };

  const handleItemImageChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    const itemId = pendingImageItemIdRef.current;

    if (!file || !itemId) {
      return;
    }

    setItemImageUploadState({ status: "uploading", itemId });

    try {
      const uploadedImage = await uploadImage(file);
      setItems((current) =>
        current.map((item) =>
          item.id === itemId
            ? {
                ...item,
                imageUrl: uploadedImage.imageUrl,
                imagePublicId: uploadedImage.imagePublicId,
                updatedAt: new Date().toISOString(),
              }
            : item,
        ),
      );
      setItemImageUploadState({ status: "idle" });
    } catch (error) {
      setItemImageUploadState({
        status: "error",
        itemId,
        message: error instanceof Error ? error.message : "Upload failed",
      });
    } finally {
      event.target.value = "";
      pendingImageItemIdRef.current = null;
    }
  };

  const scrollToItem = (itemId: string) => {
    setQuery("");
    setHobbyFilter("all");

    window.setTimeout(() => {
      itemRefs.current.get(itemId)?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      setSaveToast(null);
    }, 50);
  };

  useEffect(() => {
    if (!saveToast) {
      return;
    }

    if (saveToast.phase === "entering") {
      const enterTimer = window.setTimeout(() => {
        setSaveToast((current) => (current ? { ...current, phase: "visible" } : null));
      }, 160);

      return () => window.clearTimeout(enterTimer);
    }

    if (saveToast.phase === "visible") {
      const leaveTimer = window.setTimeout(() => {
        setSaveToast((current) => (current ? { ...current, phase: "leaving" } : null));
      }, 2600);

      return () => window.clearTimeout(leaveTimer);
    }

    const removeTimer = window.setTimeout(() => {
      setSaveToast(null);
    }, 220);

    return () => window.clearTimeout(removeTimer);
  }, [saveToast]);

  useEffect(() => {
    const handleWindowClick = () => setContextMenu(null);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setContextMenu(null);
        setDeleteDialog(null);
        setIsTrashOpen(false);
        setIsSwipeMenuOpen(false);
      }
    };
    const handleScroll = () => setContextMenu(null);

    window.addEventListener("click", handleWindowClick);
    window.addEventListener("keydown", handleEscape);
    window.addEventListener("scroll", handleScroll, true);

    return () => {
      window.removeEventListener("click", handleWindowClick);
      window.removeEventListener("keydown", handleEscape);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, []);

  return (
    <main
      className="mx-auto flex min-h-screen max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8"
      onContextMenu={(event) => {
        event.preventDefault();
        setContextMenu({ x: event.clientX, y: event.clientY });
      }}
      onTouchStart={(event) => {
        const touch = event.touches[0];
        swipeGestureRef.current = {
          startY: touch?.clientY ?? null,
          startX: touch?.clientX ?? null,
        };
      }}
      onTouchEnd={(event) => {
        const { startY, startX } = swipeGestureRef.current;
        const touch = event.changedTouches[0];

        swipeGestureRef.current = { startY: null, startX: null };

        if (
          startY === null ||
          startX === null ||
          typeof window === "undefined" ||
          window.innerWidth >= 640 ||
          window.scrollY > 12
        ) {
          return;
        }

        const deltaY = (touch?.clientY ?? 0) - startY;
        const deltaX = Math.abs((touch?.clientX ?? 0) - startX);

        if (startY <= 88 && deltaY > 72 && deltaX < 64) {
          setIsSwipeMenuOpen(true);
        }
      }}
    >
      {saveToast ? (
        <button
          type="button"
          onClick={() => scrollToItem(saveToast.id)}
          className="fixed right-4 top-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] items-center gap-3 rounded-[0.875rem] border border-[var(--border)] bg-[rgba(255,255,255,0.96)] p-3 text-left shadow-[var(--shadow)] backdrop-blur transition hover:border-[var(--border-strong)]"
          style={{
            animation:
              saveToast.phase === "leaving"
                ? "toast-out 220ms ease forwards"
                : "toast-in 220ms ease forwards",
          }}
        >
          <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-[0.65rem] border border-[var(--border)] bg-[var(--surface-muted)]">
            {saveToast.imageUrl ? (
              <Image src={saveToast.imageUrl} alt={saveToast.name} fill className="object-cover" />
            ) : (
              <div className="flex h-full items-center justify-center text-[10px] uppercase tracking-[0.25em] text-[var(--text-muted)]">
                No image
              </div>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.25em] text-[var(--text-muted)]">Saved</p>
            <p className="truncate text-sm font-medium text-[var(--text)]">{saveToast.name}</p>
            <p className="text-xs text-[var(--text-muted)]">Tap to jump to this item</p>
          </div>
        </button>
      ) : null}

      {!isSwipeMenuOpen && isSwipeHintVisible && !hasPaidSync ? (
        <div className="pointer-events-none fixed inset-x-0 top-2 z-40 flex justify-center sm:hidden">
          <div
            className="flex items-center gap-2 rounded-full border border-[rgba(28,25,23,0.08)] bg-[rgba(255,255,255,0.88)] px-3 py-1.5 shadow-[0_10px_30px_rgba(28,25,23,0.08)] backdrop-blur"
            style={{ animation: "swipe-hint-bob 1.8s ease-in-out infinite" }}
          >
            <span className="text-[11px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
              Comparte con todos tus dispositivos.
            </span>
            <span className="text-[var(--text-muted)]">↓</span>
          </div>
        </div>
      ) : null}

      {isSwipeMenuOpen ? (
        <div className="fixed inset-0 z-50 bg-[rgba(17,17,17,0.92)] px-4 py-6 text-white sm:hidden">
          <section className="mx-auto flex h-full w-full max-w-md flex-col rounded-[1rem] border border-[rgba(255,255,255,0.14)] bg-[rgba(24,24,24,0.96)] p-5 shadow-[var(--shadow)]">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-[0.32em] text-[rgba(255,255,255,0.6)]">Quick access</p>
                <h2 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Swipe menu</h2>
              </div>
              <button
                type="button"
                onClick={() => setIsSwipeMenuOpen(false)}
                className="rounded-full border border-[rgba(255,255,255,0.2)] px-4 py-2 text-sm text-white transition hover:border-white"
              >
                Close
              </button>
            </div>

            {!authToken || !hasPaidSync ? (
              <div className="mt-6 rounded-[1rem] border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.05)] p-5">
                <p className="text-xs uppercase tracking-[0.32em] text-[rgba(255,255,255,0.58)]">Sync plan</p>
                <h3 className="mt-3 text-3xl font-semibold tracking-[-0.04em]">Sync across devices</h3>

                <ul className="mt-5 space-y-2 text-sm text-[rgba(255,255,255,0.76)]">
                  <li>Access your inventory on any device</li>
                  <li>Secure cloud backup</li>
                  <li>Share lists with family/team</li>
                </ul>

                <p className="mt-6 text-2xl font-semibold">$10 USD / year</p>

                <div className="mt-5 flex flex-col gap-3">
                  {!authToken ? (
                    <button
                      type="button"
                      onClick={handleSwipeGoogleLogin}
                      disabled={swipePanelAction !== null}
                      className="rounded-full border border-white bg-white px-4 py-3 text-sm font-medium text-black transition hover:bg-[rgba(255,255,255,0.88)] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {swipePanelAction === "login" ? "Connecting..." : "Continue with Google"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSwipeUnlockPlan}
                      disabled={swipePanelAction !== null}
                      className="rounded-full border border-white bg-white px-4 py-3 text-sm font-medium text-black transition hover:bg-[rgba(255,255,255,0.88)] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {swipePanelAction === "payment" ? "Redirecting..." : "Unlock for $10/year"}
                    </button>
                  )}

                  <Link
                    href="/me"
                    onClick={() => setIsSwipeMenuOpen(false)}
                    className="text-sm text-[rgba(255,255,255,0.72)] underline decoration-[rgba(255,255,255,0.32)] underline-offset-4"
                  >
                    Learn more
                  </Link>
                </div>

                <p className="mt-5 text-sm text-[rgba(255,255,255,0.62)]">
                  You&apos;re currently in local-only mode. Your data stays on this device until you unlock sync.
                </p>

                {swipePanelNotice ? <p className="mt-4 text-sm text-white">{swipePanelNotice}</p> : null}
                {swipePanelError ? <p className="mt-4 text-sm text-[rgba(255,255,255,0.72)]">{swipePanelError}</p> : null}
              </div>
            ) : (
              <div className="mt-6 grid gap-3">
                <Link
                  href="/me#sync"
                  onClick={() => setIsSwipeMenuOpen(false)}
                  className="rounded-[1rem] border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.05)] p-4 transition hover:bg-[rgba(255,255,255,0.08)]"
                >
                  <div className="flex items-start gap-3">
                    <StatusGlyph active={syncHealthy} />
                    <div>
                      <p className="text-lg font-semibold">{syncStatusTitle}</p>
                      <p className="mt-1 text-sm text-[rgba(255,255,255,0.68)]">{syncStatusDescription}</p>
                    </div>
                  </div>
                </Link>

                <Link
                  href="/me"
                  onClick={() => setIsSwipeMenuOpen(false)}
                  className="rounded-[1rem] border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.05)] p-4 transition hover:bg-[rgba(255,255,255,0.08)]"
                >
                  <div className="flex items-start gap-3">
                    <UserGlyph />
                    <div>
                      <p className="text-lg font-semibold">{syncUser ? syncUser.name : "User info"}</p>
                      <p className="mt-1 text-sm text-[rgba(255,255,255,0.68)]">
                        {syncUser ? syncUser.email : "Open Me to login and manage your account."}
                      </p>
                    </div>
                  </div>
                </Link>

                <Link
                  href="/me#billing"
                  onClick={() => setIsSwipeMenuOpen(false)}
                  className="rounded-[1rem] border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.05)] p-4 transition hover:bg-[rgba(255,255,255,0.08)]"
                >
                  <div className="flex items-start gap-3">
                    <PlanGlyph />
                    <div>
                      <p className="text-lg font-semibold">Plan and payment</p>
                      <p className="mt-1 text-sm text-[rgba(255,255,255,0.68)]">
                        Review your sync access and payment details in Me.
                      </p>
                    </div>
                  </div>
                </Link>

                <button
                  type="button"
                  onClick={() => {
                    exportInventory(items, trashItems);
                    setIsSwipeMenuOpen(false);
                  }}
                  className="rounded-[1rem] border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.05)] p-4 text-left transition hover:bg-[rgba(255,255,255,0.08)]"
                >
                  <div className="flex items-start gap-3">
                    <PlanGlyph />
                    <div>
                      <p className="text-lg font-semibold">Export DB</p>
                      <p className="mt-1 text-sm text-[rgba(255,255,255,0.68)]">
                        Download the inventory and trash JSON backup.
                      </p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    handleImportClick();
                    setIsSwipeMenuOpen(false);
                  }}
                  className="rounded-[1rem] border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.05)] p-4 text-left transition hover:bg-[rgba(255,255,255,0.08)]"
                >
                  <div className="flex items-start gap-3">
                    <PlanGlyph />
                    <div>
                      <p className="text-lg font-semibold">Import DB</p>
                      <p className="mt-1 text-sm text-[rgba(255,255,255,0.68)]">
                        Load a previously exported backup onto this device.
                      </p>
                    </div>
                  </div>
                </button>
              </div>
            )}

            <p className="mt-auto pt-6 text-sm text-[rgba(255,255,255,0.55)]">
              Mobile only. Swipe down from the top edge to reopen.
            </p>
          </section>
        </div>
      ) : null}

      {contextMenu ? (
        <div
          className="fixed z-50 min-w-52 rounded-[0.875rem] border border-[var(--border)] bg-[rgba(255,255,255,0.98)] p-2 shadow-[var(--shadow)] backdrop-blur"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              setIsTrashOpen(true);
              setContextMenu(null);
            }}
            className="flex w-full items-center justify-between rounded-[0.65rem] px-3 py-2 text-sm text-[var(--text)] transition hover:bg-[var(--surface-muted)]"
          >
            <span>Open trash</span>
            <span className="text-[var(--text-muted)]">{trashItems.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setContextMenu(null)}
            className="flex w-full items-center justify-between rounded-[0.65rem] px-3 py-2 text-sm text-[var(--text)] transition hover:bg-[var(--surface-muted)]"
          >
            <span>Close menu</span>
          </button>
        </div>
      ) : null}

      {deleteDialog ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-[rgba(28,25,23,0.28)] px-4">
          <section className="w-full max-w-md rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[var(--shadow)]">
            <p className="text-xs uppercase tracking-[0.3em] text-[var(--text-muted)]">Confirm removal</p>
            <h2 className="mt-3 text-2xl font-semibold tracking-[-0.03em] text-[var(--text)]">
              Move this item to trash?
            </h2>
            <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">
              <span className="font-medium text-[var(--text)]">{deleteDialog.name}</span> will leave the main inventory but stay protected in the trash until you empty it.
            </p>
            <div className="mt-6 flex gap-3">
              <button type="button" onClick={() => setDeleteDialog(null)} className={secondaryButtonClassName}>
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteItem}
                className="rounded-full border border-[var(--text)] bg-[var(--text)] px-4 py-2 text-sm text-white transition hover:bg-black"
              >
                Move to trash
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {isTrashOpen ? (
        <div className="fixed inset-0 z-40 bg-[rgba(28,25,23,0.28)] px-4 py-8" onClick={() => setIsTrashOpen(false)}>
          <section
            className="mx-auto flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-6 py-4">
              <div>
                <p className="text-xs uppercase tracking-[0.3em] text-[var(--text-muted)]">Trash</p>
                <h2 className="mt-2 text-2xl font-semibold tracking-[-0.03em] text-[var(--text)]">
                  Deleted items
                </h2>
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => setIsTrashOpen(false)} className={secondaryButtonClassName}>
                  Close
                </button>
                <button
                  type="button"
                  onClick={emptyTrash}
                  disabled={trashItems.length === 0}
                  className="rounded-full border border-[var(--text)] bg-[var(--text)] px-4 py-2 text-sm text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Empty trash
                </button>
              </div>
            </div>
            <div className="overflow-y-auto px-6 py-5">
              {trashItems.length > 0 ? (
                <div className="grid gap-4">
                  {trashItems.map((item) => (
                    <article
                      key={`${item.id}-${item.deletedAt}`}
                      className="grid gap-4 rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-[120px_minmax(0,1fr)]"
                    >
                      <div className="relative overflow-hidden rounded-[0.75rem] border border-[var(--border)] bg-[var(--surface-muted)]">
                        {item.imageUrl ? (
                          <div className="relative aspect-square">
                            <Image src={item.imageUrl} alt={item.name} fill className="object-cover" />
                          </div>
                        ) : (
                          <div className="flex aspect-square items-center justify-center text-[10px] uppercase tracking-[0.25em] text-[var(--text-muted)]">
                            No image
                          </div>
                        )}
                      </div>
                      <div className="space-y-3">
                        <div className="flex flex-wrap gap-2 text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">
                          <span className="rounded-md border border-[var(--border)] px-3 py-1">{item.hobby}</span>
                          <span className="rounded-md border border-[var(--border)] px-3 py-1">{item.box}</span>
                        </div>
                        <h3 className="text-xl font-semibold tracking-[-0.03em] text-[var(--text)]">{item.name}</h3>
                        <p className="text-sm leading-6 text-[var(--text-muted)]">
                          {item.description || "No extra description added for this tool."}
                        </p>
                        <p className="text-xs uppercase tracking-[0.18em] text-[var(--text-muted)]">
                          Deleted {new Date(item.deletedAt).toLocaleDateString()}
                        </p>
                        <div>
                          <button
                            type="button"
                            onClick={() => restoreTrashItem(item.id, item.deletedAt)}
                            className={secondaryButtonClassName}
                          >
                            Restore
                          </button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface-muted)] px-6 py-12 text-center">
                  <p className="text-lg font-medium text-[var(--text)]">Trash is empty.</p>
                  <p className="mt-2 text-sm text-[var(--text-muted)]">
                    Items removed from inventory will stay here until you empty the trash.
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>
      ) : null}

      <section className="flex flex-col overflow-hidden rounded-[1rem] border border-[var(--border)] bg-[rgba(255,255,255,0.8)] shadow-[var(--shadow)] backdrop-blur">
        {!authToken || !hasPaidSync ? (
          <div className="hidden border-b border-[var(--border)] bg-[linear-gradient(135deg,rgba(28,25,23,0.96),rgba(68,64,60,0.96))] text-white lg:block lg:sticky lg:top-0 lg:z-20">
            <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-10 py-5">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-[0.35em] text-[rgba(255,255,255,0.58)]">Sync across devices</p>
                <h2 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Take your inventory everywhere.</h2>
                <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm text-[rgba(255,255,255,0.76)]">
                  <span>Access your inventory on any device</span>
                  <span>Secure cloud backup</span>
                  <span>Share lists with family/team</span>
                </div>
                <p className="mt-3 text-sm text-[rgba(255,255,255,0.62)]">
                  You&apos;re currently in local-only mode. Your data stays on this device until you unlock sync.
                </p>
                {swipePanelNotice ? <p className="mt-3 text-sm text-white">{swipePanelNotice}</p> : null}
                {swipePanelError ? <p className="mt-3 text-sm text-[rgba(255,255,255,0.72)]">{swipePanelError}</p> : null}
              </div>

              <div className="flex shrink-0 items-center gap-3">
                <p className="text-2xl font-semibold">$10 USD / year</p>
                {!authToken ? (
                  <button
                    type="button"
                    onClick={handleSwipeGoogleLogin}
                    disabled={swipePanelAction !== null}
                    className="rounded-full border border-white bg-white px-4 py-3 text-sm font-medium text-black transition hover:bg-[rgba(255,255,255,0.9)] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {swipePanelAction === "login" ? "Connecting..." : "Continue with Google"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSwipeUnlockPlan}
                    disabled={swipePanelAction !== null}
                    className="rounded-full border border-white bg-white px-4 py-3 text-sm font-medium text-black transition hover:bg-[rgba(255,255,255,0.9)] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {swipePanelAction === "payment" ? "Redirecting..." : "Unlock for $10/year"}
                  </button>
                )}
                <Link
                  href="/me"
                  className="rounded-full border border-[rgba(255,255,255,0.24)] px-4 py-3 text-sm text-white transition hover:border-white"
                >
                  Learn more
                </Link>
              </div>
            </div>
          </div>
        ) : (
          <nav className="hidden items-center justify-between gap-4 border-b border-[var(--border)] bg-[rgba(255,255,255,0.9)] px-6 py-4 backdrop-blur lg:flex lg:sticky lg:top-0 lg:z-20 lg:px-10">
            <div className="flex items-center gap-3">
              <p className="text-xs uppercase tracking-[0.35em] text-[var(--text-muted)]">Desktop menu</p>
              <p className="rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1 text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">
                v{version}
              </p>
            </div>

            <div className="flex items-center gap-3">
              <Link
                href="/me#sync"
                className="flex items-center gap-3 rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-2 transition hover:border-[var(--border-strong)] hover:bg-white"
              >
                <StatusGlyph active={syncHealthy} />
                <div className="leading-tight">
                  <p className="text-sm font-medium text-[var(--text)]">{syncStatusTitle}</p>
                  <p className="text-xs text-[var(--text-muted)]">{syncHealthy ? "Open sync" : "Open setup"}</p>
                </div>
              </Link>
              <Link href="/me" className={secondaryButtonClassName}>
                Me
              </Link>
              <Link href="/me#billing" className={secondaryButtonClassName}>
                Plan
              </Link>
              <button
                type="button"
                onClick={() => exportInventory(items, trashItems)}
                className={secondaryButtonClassName}
              >
                Export DB
              </button>
              <button
                type="button"
                onClick={handleImportClick}
                disabled={isImporting}
                className={secondaryButtonClassName}
              >
                {isImporting ? "Importing..." : "Import DB"}
              </button>
            </div>
          </nav>
        )}

        <div className="order-2 grid gap-8 border-b border-[var(--border)] px-6 py-8 lg:order-1 lg:grid-cols-[1.2fr_0.8fr] lg:px-10">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-xs uppercase tracking-[0.4em] text-[var(--text-muted)]">myInv / warehouse index</p>
              <p className="rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1 text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">
                v{version}
              </p>
            </div>
            <div className="space-y-3">
              <h1 className="max-w-2xl text-4xl font-semibold tracking-[-0.04em] text-[var(--text)] sm:text-6xl">
                One monochrome place to remember what box holds what.
              </h1>
              <p className="max-w-xl text-sm leading-6 text-[var(--text-muted)] sm:text-base">
                Track tools by hobby, box, and notes. Search by tool name, hobby, description, or container before you buy duplicates.
              </p>
            </div>
          </div>

          <div className="grid gap-3 rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface-muted)] p-4 text-sm text-[var(--text-muted)] sm:grid-cols-3 lg:grid-cols-1">
            <Metric label="Items indexed" value={String(items.length).padStart(2, "0")} />
            <Metric label="Hobbies tracked" value={String(hobbies.length).padStart(2, "0")} />
            <Metric label="Search results" value={String(filteredItems.length).padStart(2, "0")} />
          </div>
        </div>

        <div className="grid gap-6 px-6 py-6 lg:grid-cols-[420px_minmax(0,1fr)] lg:px-10 lg:py-8">
          <section className="order-1 rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface)] p-5 lg:order-1">
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold tracking-[-0.03em]">Add tool</h2>
                <p className="mt-1 text-sm text-[var(--text-muted)]">Store the tool, its hobby, and the box where it lives.</p>
              </div>
            </div>

            <form className="space-y-4" onSubmit={onSubmit}>
              <Field label="Tool name" error={errors.name?.message}>
                <input
                  {...register("name")}
                  className={inputClassName}
                  placeholder="Ball peen hammer"
                />
              </Field>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Hobby" error={errors.hobby?.message}>
                  <input
                    {...register("hobby")}
                    list="hobby-suggestions"
                    className={inputClassName}
                    placeholder="Metalwork"
                  />
                  <datalist id="hobby-suggestions">
                    {hobbies.map((hobby) => (
                      <option key={hobby} value={hobby} />
                    ))}
                  </datalist>
                </Field>

                <Field label="Box / container" error={errors.box?.message}>
                  <input
                    {...register("box")}
                    className={inputClassName}
                    placeholder="Big black box #2"
                  />
                </Field>
              </div>

              <Field label="Description" error={errors.description?.message}>
                <textarea
                  {...register("description")}
                  className={`${inputClassName} min-h-28 resize-y`}
                  placeholder="Forged steel head, medium weight, bought for brackets."
                />
              </Field>

              <Field label="Image">
                <div
                  {...getRootProps()}
                  className={`rounded-[0.875rem] border border-dashed p-4 transition ${
                    isDragActive
                      ? "border-[var(--border-strong)] bg-[var(--surface-muted)]"
                      : "border-[var(--border)] bg-[var(--surface-muted)]"
                  } ${uploadState.status === "uploading" ? "pointer-events-none opacity-75" : ""}`}
                >
                  <input {...getInputProps()} />
                  <div className="space-y-3">
                    <p className="text-sm text-[var(--text)]">
                      {uploadState.status === "uploading"
                        ? "Processing image..."
                        : "Drop an image here or choose a file."}
                    </p>
                    <p className="text-xs uppercase tracking-[0.25em] text-[var(--text-muted)]">
                      {uploadState.status === "uploading"
                        ? uploadState.fileName
                        : uploadState.status === "error"
                          ? uploadState.message
                          : "Cloudinary-backed image storage"}
                    </p>
                    <button
                      type="button"
                      onClick={open}
                      disabled={uploadState.status === "uploading"}
                      className={secondaryButtonClassName}
                    >
                      {uploadState.status === "uploading" ? "Processing..." : "Choose image"}
                    </button>
                  </div>
                </div>

                {previewImage || uploadState.status === "uploading" ? (
                  <div className="relative mt-4 overflow-hidden rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface-muted)]">
                    <div className="relative aspect-[4/3]">
                      {previewImage ? (
                        <Image src={previewImage} alt="Tool preview" fill className="object-cover" />
                      ) : (
                        <div className="flex h-full items-center justify-center bg-[linear-gradient(135deg,#f5f5f4,#e7e5e4)]">
                          <div className="space-y-2 text-center">
                            <div className="mx-auto h-8 w-8 animate-pulse rounded-full border border-[var(--border-strong)]" />
                            <p className="text-xs uppercase tracking-[0.3em] text-[var(--text-muted)]">
                              Processing
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </Field>

              <button
                type="submit"
                disabled={isSubmitting || uploadState.status === "uploading"}
                className="w-full rounded-full border border-[var(--text)] bg-[var(--text)] px-4 py-3 text-sm font-medium text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-60"
              >
                Save tool
              </button>
            </form>
          </section>

          <section className="order-3 space-y-4 lg:order-2">
            <div className="flex flex-col gap-4 rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface)] p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-xl font-semibold tracking-[-0.03em]">Inventory</h2>
                  <p className="mt-1 text-sm text-[var(--text-muted)]">Search everything across hobbies, notes, and containers.</p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setIsTrashOpen(true)}
                    className={secondaryButtonClassName}
                  >
                    Trash ({trashItems.length})
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json"
                    onChange={handleImportChange}
                    className="hidden"
                  />
                  <input
                    ref={itemImageInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleItemImageChange}
                    className="hidden"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px]">
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search by hobby, tool, description, or box"
                  className={inputClassName}
                />

                <select
                  value={hobbyFilter}
                  onChange={(event) => setHobbyFilter(event.target.value)}
                  className={inputClassName}
                >
                  <option value="all">All hobbies</option>
                  {hobbies.map((hobby) => (
                    <option key={hobby} value={hobby}>
                      {hobby}
                    </option>
                  ))}
                </select>
              </div>

              {importError ? (
                <p className="text-sm text-[var(--text-muted)]">{importError}</p>
              ) : null}
            </div>

            <div className="grid gap-4">
              {filteredItems.length > 0 ? (
                filteredItems.map((item) => (
                  <article
                    key={item.id}
                    ref={(node) => {
                      if (node) {
                        itemRefs.current.set(item.id, node);
                      } else {
                        itemRefs.current.delete(item.id);
                      }
                    }}
                    id={`item-${item.id}`}
                    className="grid gap-4 rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm sm:grid-cols-[160px_minmax(0,1fr)]"
                  >
                    <div className="relative overflow-hidden rounded-[0.75rem] border border-[var(--border)] bg-[var(--surface-muted)]">
                      {item.imageUrl ? (
                        <div className="relative aspect-square">
                          <Image src={item.imageUrl} alt={item.name} fill className="object-cover" />
                        </div>
                      ) : (
                        <div className="flex aspect-square flex-col items-center justify-center gap-3 p-4 text-center">
                          <p className="text-xs uppercase tracking-[0.3em] text-[var(--text-muted)]">No image</p>
                          <button
                            type="button"
                            onClick={() => handleAddImageClick(item.id)}
                            disabled={itemImageUploadState.status === "uploading" && itemImageUploadState.itemId === item.id}
                            className={secondaryButtonClassName}
                          >
                            {itemImageUploadState.status === "uploading" && itemImageUploadState.itemId === item.id
                              ? "Uploading..."
                              : "Add image"}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col gap-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="space-y-2">
                          <div className="flex flex-wrap gap-2 text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">
                            <span className="rounded-md border border-[var(--border)] px-3 py-1">{item.hobby}</span>
                            <span className="rounded-md border border-[var(--border)] px-3 py-1">{item.box}</span>
                          </div>
                          <h3 className="text-2xl font-semibold tracking-[-0.03em]">{item.name}</h3>
                        </div>

                        <button
                          type="button"
                          onClick={() => requestDeleteItem(item.id, item.name)}
                          className="rounded-full border border-[var(--border)] px-3 py-2 text-sm text-[var(--text-muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text)]"
                        >
                          Remove
                        </button>
                      </div>

                      <p className="text-sm leading-6 text-[var(--text-muted)]">
                        {item.description || "No extra description added for this tool."}
                      </p>

                      {itemImageUploadState.status === "error" && itemImageUploadState.itemId === item.id ? (
                        <p className="text-sm text-[var(--text-muted)]">{itemImageUploadState.message}</p>
                      ) : null}

                      <p className="text-xs uppercase tracking-[0.18em] text-[var(--text-muted)]">
                        Updated {new Date(item.updatedAt).toLocaleDateString()}
                      </p>
                    </div>
                  </article>
                ))
              ) : (
                <div className="rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
                  <p className="text-lg font-medium">No tools found.</p>
                  <p className="mt-2 text-sm text-[var(--text-muted)]">
                    Add your first item or widen the search terms to see more results.
                  </p>
                </div>
              )}
            </div>
          </section>

          <aside className="order-2 hidden lg:block">
            <div className="sticky top-6 space-y-4 rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)]">
              <div>
                <p className="text-xs uppercase tracking-[0.3em] text-[var(--text-muted)]">Desktop menu</p>
                <h2 className="mt-2 text-2xl font-semibold tracking-[-0.03em] text-[var(--text)]">Account</h2>
                <p className="mt-2 text-sm text-[var(--text-muted)]">
                  Keep inventory clean here. Account, billing, and sync controls live in Me.
                </p>
              </div>

              <Link href="/me#sync" className="block rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface-muted)] p-4 transition hover:border-[var(--border-strong)] hover:bg-white">
                <div className="flex items-start gap-3">
                  <StatusGlyph active={syncHealthy} />
                  <div>
                    <p className="text-sm font-semibold text-[var(--text)]">{syncStatusTitle}</p>
                    <p className="mt-1 text-sm text-[var(--text-muted)]">{syncStatusDescription}</p>
                  </div>
                </div>
              </Link>

              <Link href="/me" className="block rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface-muted)] p-4 transition hover:border-[var(--border-strong)] hover:bg-white">
                <div className="flex items-start gap-3">
                  <UserGlyph dark />
                  <div>
                    <p className="text-sm font-semibold text-[var(--text)]">{syncUser ? syncUser.name : "User info"}</p>
                    <p className="mt-1 text-sm text-[var(--text-muted)]">
                      {syncUser ? syncUser.email : "Login and review account details in Me."}
                    </p>
                  </div>
                </div>
              </Link>

              <Link href="/me#billing" className="block rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface-muted)] p-4 transition hover:border-[var(--border-strong)] hover:bg-white">
                <div className="flex items-start gap-3">
                  <PlanGlyph dark />
                  <div>
                    <p className="text-sm font-semibold text-[var(--text)]">{hasPaidSync ? "Plan active" : "Get annual plan"}</p>
                    <p className="mt-1 text-sm text-[var(--text-muted)]">
                      {hasPaidSync ? "Review payment and sync access." : "Unlock sync across devices for $10/year."}
                    </p>
                  </div>
                </div>
              </Link>
            </div>
          </aside>
        </div>
      </section>
    </main>
  );
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-2">
      <span className="text-sm font-medium text-[var(--text)]">{label}</span>
      {children}
      {error ? <span className="text-xs text-[var(--text-muted)]">{error}</span> : null}
    </label>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[0.75rem] border border-[var(--border)] bg-white px-4 py-3">
      <p className="text-xs uppercase tracking-[0.25em] text-[var(--text-muted)]">{label}</p>
      <p className="mt-3 text-3xl font-semibold tracking-[-0.05em] text-[var(--text)]">{value}</p>
    </div>
  );
}

function StatusGlyph({ active }: { active: boolean }) {
  return (
    <div
      className={`mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border ${
        active
          ? "border-emerald-400/40 bg-emerald-500/18 text-emerald-200"
          : "border-red-400/30 bg-red-500/16 text-red-200"
      }`}
    >
      <span className={`h-3 w-3 rounded-full ${active ? "bg-emerald-300" : "bg-red-300"}`} />
    </div>
  );
}

function UserGlyph({ dark = false }: { dark?: boolean }) {
  return (
    <div
      className={`mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border ${
        dark
          ? "border-[var(--border)] bg-white text-[var(--text)]"
          : "border-[rgba(255,255,255,0.14)] bg-[rgba(255,255,255,0.08)] text-white"
      }`}
    >
      <span className="text-lg leading-none">U</span>
    </div>
  );
}

function PlanGlyph({ dark = false }: { dark?: boolean }) {
  return (
    <div
      className={`mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border ${
        dark
          ? "border-[var(--border)] bg-white text-[var(--text)]"
          : "border-[rgba(255,255,255,0.14)] bg-[rgba(255,255,255,0.08)] text-white"
      }`}
    >
      <span className="text-lg leading-none">$</span>
    </div>
  );
}

const inputClassName =
  "w-full rounded-[0.65rem] border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-3 text-sm text-[var(--text)] outline-none transition placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)]";

const secondaryButtonClassName =
  "rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-2 text-sm text-[var(--text)] transition hover:border-[var(--border-strong)] hover:bg-white disabled:cursor-not-allowed disabled:opacity-60";

function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
