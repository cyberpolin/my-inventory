import { z } from "zod";

export const inventoryItemSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().default(""),
  hobby: z.string().min(1),
  box: z.string().min(1),
  imageUrl: z.string().url().nullable().default(null),
  imagePublicId: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const deletedInventoryItemSchema = inventoryItemSchema.extend({
  deletedAt: z.string(),
});

const inventoryDatabaseSchemaV1 = z.object({
  version: z.literal(1),
  exportedAt: z.string(),
  items: z.array(inventoryItemSchema),
});

const inventoryDatabaseSchemaV2 = z.object({
  version: z.literal(2),
  exportedAt: z.string(),
  items: z.array(inventoryItemSchema),
  trash: z.array(deletedInventoryItemSchema),
});

export const inventoryDatabaseSchema = z
  .union([inventoryDatabaseSchemaV1, inventoryDatabaseSchemaV2])
  .transform((value) =>
    value.version === 1
      ? {
          version: 2 as const,
          exportedAt: value.exportedAt,
          items: value.items,
          trash: [],
        }
      : value,
  );

export const inventoryFormSchema = z.object({
  name: z.string().min(1, "Tool name is required"),
  hobby: z.string().min(1, "Hobby is required"),
  box: z.string().min(1, "Box is required"),
  description: z.string().default(""),
  imageUrl: z.string().url().nullable(),
  imagePublicId: z.string().nullable(),
});

export type InventoryItem = z.infer<typeof inventoryItemSchema>;
export type InventoryDatabase = z.infer<typeof inventoryDatabaseSchema>;
export type DeletedInventoryItem = z.infer<typeof deletedInventoryItemSchema>;
export type InventoryFormValues = z.infer<typeof inventoryFormSchema>;
