import { sql } from "drizzle-orm";
import {
  integer,
  jsonb,
  pgTable,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { socialProfilesTable } from "./social";

export interface SyncedBookmark {
  id: string;
  type: "folder" | "link";
  title: string;
  url?: string;
  children?: SyncedBookmark[];
}

export interface EncryptedPasswordVault {
  version: 1;
  kdf: "PBKDF2-SHA-256";
  iterations: number;
  salt: string;
  cipher: "AES-GCM";
  iv: string;
  ciphertext: string;
}

export const accountDataTable = pgTable("account_data", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
  bookmarks: jsonb("bookmarks")
    .$type<SyncedBookmark[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  bookmarkRevision: integer("bookmark_revision").notNull().default(0),
  passwordVault: jsonb("password_vault").$type<EncryptedPasswordVault | null>(),
  vaultRevision: integer("vault_revision").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
