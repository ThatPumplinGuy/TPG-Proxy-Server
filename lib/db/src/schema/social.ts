import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const socialProfilesTable = pgTable(
  "social_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clerkId: text("clerk_id").notNull(),
    email: varchar("email", { length: 320 }).notNull(),
    username: varchar("username", { length: 30 }).notNull(),
    displayName: varchar("display_name", { length: 100 }).notNull(),
    avatarObjectPath: text("avatar_object_path"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("social_profiles_clerk_id_unique").on(table.clerkId),
    uniqueIndex("social_profiles_username_unique").on(table.username),
  ],
);

export const friendRequestsTable = pgTable(
  "friend_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    status: varchar("status", { length: 16 }).notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("friend_requests_pair_unique").on(
      table.requesterId,
      table.recipientId,
    ),
    index("friend_requests_recipient_status_idx").on(
      table.recipientId,
      table.status,
    ),
    check(
      "friend_requests_status_check",
      sql`${table.status} IN ('pending', 'accepted', 'declined')`,
    ),
    check(
      "friend_requests_participants_check",
      sql`${table.requesterId} <> ${table.recipientId}`,
    ),
  ],
);

export const conversationsTable = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userOneId: uuid("user_one_id")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    userTwoId: uuid("user_two_id")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("conversations_pair_unique").on(
      table.userOneId,
      table.userTwoId,
    ),
    check(
      "conversations_canonical_pair_check",
      sql`${table.userOneId} < ${table.userTwoId}`,
    ),
  ],
);

export const directMessagesTable = pgTable(
  "direct_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversationsTable.id, { onDelete: "cascade" }),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (table) => [
    index("direct_messages_conversation_created_idx").on(
      table.conversationId,
      table.createdAt,
    ),
    index("direct_messages_conversation_unread_idx").on(
      table.conversationId,
      table.readAt,
    ),
    check(
      "direct_messages_content_length_check",
      sql`char_length(${table.content}) BETWEEN 1 AND 3000`,
    ),
  ],
);

export const groupConversationsTable = pgTable(
  "group_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 80 }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("group_conversations_updated_idx").on(table.updatedAt)],
);

export const groupConversationMembersTable = pgTable(
  "group_conversation_members",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => groupConversationsTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    addedById: uuid("added_by_id").references(() => socialProfilesTable.id, {
      onDelete: "set null",
    }),
    joinedAt: timestamp("joined_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("group_conversation_members_pair_unique").on(
      table.conversationId,
      table.userId,
    ),
    index("group_conversation_members_user_idx").on(table.userId),
  ],
);

export const groupMessagesTable = pgTable(
  "group_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => groupConversationsTable.id, { onDelete: "cascade" }),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => socialProfilesTable.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("group_messages_conversation_created_idx").on(
      table.conversationId,
      table.createdAt,
    ),
    check(
      "group_messages_content_length_check",
      sql`char_length(${table.content}) BETWEEN 1 AND 3000`,
    ),
  ],
);
