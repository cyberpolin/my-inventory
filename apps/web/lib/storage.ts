"use client";

import {
  inventoryDatabaseSchema,
  type DeletedInventoryItem,
  type InventoryDatabase,
  type InventoryItem,
} from "@/lib/schema";

const STORAGE_KEY = "myinv.inventory.v1";

export function createInventoryState(items: InventoryItem[], trash: DeletedInventoryItem[]): InventoryDatabase {
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    items,
    trash,
  };
}

function emptyInventoryState(): InventoryDatabase {
  return createInventoryState([], []);
}

export function readInventoryState(): InventoryDatabase {
  if (typeof window === "undefined") {
    return emptyInventoryState();
  }

  const raw = window.localStorage.getItem(STORAGE_KEY);

  if (!raw) {
    return emptyInventoryState();
  }

  try {
    const parsed = JSON.parse(raw) as InventoryDatabase;
    return inventoryDatabaseSchema.parse(parsed);
  } catch {
    return emptyInventoryState();
  }
}

export function writeInventoryState(items: InventoryItem[], trash: DeletedInventoryItem[]) {
  if (typeof window === "undefined") {
    return;
  }

  const payload = createInventoryState(items, trash);

  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}

export function exportInventory(items: InventoryItem[], trash: DeletedInventoryItem[]) {
  const payload = createInventoryState(items, trash);

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `myinv-export-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

export function importInventory(file: File) {
  return new Promise<InventoryDatabase>((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as InventoryDatabase;
        const validated = inventoryDatabaseSchema.parse(parsed);
        resolve(validated);
      } catch (error) {
        reject(error);
      }
    };

    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}
