import {
  index,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { socialProfilesTable } from "./social";

export const hostedImagesTable = pgTable(
  "hosted_images",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerProfileId: uuid("owner_profile_id")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    slug: varchar("slug", { length: 64 }).notNull(),
    objectPath: varchar("object_path", { length: 500 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    contentType: varchar("content_type", { length: 32 }).notNull(),
    size: integer("size").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("hosted_images_slug_unique").on(table.slug),
    uniqueIndex("hosted_images_object_path_unique").on(table.objectPath),
    index("hosted_images_owner_created_idx").on(
      table.ownerProfileId,
      table.createdAt,
    ),
  ],
);
