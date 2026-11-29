import { Router, type RequestHandler } from "express";
import { getAuth } from "@clerk/express";
import {
  GetMyBookmarksResponse,
  GetMyPasswordVaultResponse,
  SaveMyBookmarksBody,
  SaveMyBookmarksResponse,
  SaveMyPasswordVaultBody,
  SaveMyPasswordVaultResponse,
} from "@workspace/api-zod";
import { db } from "@workspace/db";
import { accountDataTable } from "@workspace/db/schema";
import type { SyncedBookmark } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { expectedAccountMatches } from "../lib/account-data-security";
import { ensureSocialProfile } from "../lib/social-profile";

const router = Router();

const requireAccountProfile: RequestHandler = (req, res, next) => {
  const { userId } = getAuth(req);
  if (!userId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }
  const expectedUserId = req.get("X-Expected-User-Id");
  if (expectedUserId && !expectedAccountMatches(userId, expectedUserId)) {
    res.status(409).json({ error: "The signed-in account changed. Reload before saving." });
    return;
  }
  void ensureSocialProfile(userId)
    .then((profile) => {
      res.locals.accountProfileId = profile.id;
      res.locals.accountClerkId = userId;
      next();
    })
    .catch(next);
};

const requireExpectedAccount: RequestHandler = (req, res, next) => {
  const expectedUserId = req.get("X-Expected-User-Id");
  if (!expectedAccountMatches(res.locals.accountClerkId, expectedUserId)) {
    res.status(409).json({ error: "The signed-in account changed. Reload before saving." });
    return;
  }
  next();
};

router.use("/account-data", requireAccountProfile);

router.get("/account-data/bookmarks", async (_req, res): Promise<void> => {
  const userId = res.locals.accountProfileId as string;
  const [record] = await db
    .select()
    .from(accountDataTable)
    .where(eq(accountDataTable.userId, userId))
    .limit(1);

  res.json(
    GetMyBookmarksResponse.parse({
      bookmarks: record?.bookmarks ?? [],
      revision: record?.bookmarkRevision ?? 0,
    }),
  );
});

router.put("/account-data/bookmarks", requireExpectedAccount, async (req, res): Promise<void> => {
  const body = SaveMyBookmarksBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Bookmarks are invalid or too large." });
    return;
  }
  const bookmarks = normalizeBookmarks(body.data.bookmarks);
  if (!bookmarks) {
    res.status(400).json({ error: "Bookmarks contain an invalid or unsupported item." });
    return;
  }

  const userId = res.locals.accountProfileId as string;
  const [current] = await db
    .select()
    .from(accountDataTable)
    .where(eq(accountDataTable.userId, userId))
    .limit(1);

  if (!current) {
    if (body.data.revision !== 0) {
      res.status(409).json({ error: "Bookmarks changed on another device. Sync again." });
      return;
    }
    const [created] = await db
      .insert(accountDataTable)
      .values({
        userId,
        bookmarks,
        bookmarkRevision: 1,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      res.json(SaveMyBookmarksResponse.parse({
        bookmarks: created.bookmarks,
        revision: created.bookmarkRevision,
      }));
      return;
    }
  }

  const [latest] = current
    ? [current]
    : await db
        .select()
        .from(accountDataTable)
        .where(eq(accountDataTable.userId, userId))
        .limit(1);
  if (!latest || latest.bookmarkRevision !== body.data.revision) {
    res.status(409).json({ error: "Bookmarks changed on another device. Sync again." });
    return;
  }

  const [updated] = await db
    .update(accountDataTable)
    .set({
      bookmarks,
      bookmarkRevision: sql`${accountDataTable.bookmarkRevision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(accountDataTable.userId, userId),
        eq(accountDataTable.bookmarkRevision, body.data.revision),
      ),
    )
    .returning();

  if (!updated) {
    res.status(409).json({ error: "Bookmarks changed on another device. Sync again." });
    return;
  }

  res.json(SaveMyBookmarksResponse.parse({
    bookmarks: updated.bookmarks,
    revision: updated.bookmarkRevision,
  }));
});

router.get("/account-data/password-vault", async (_req, res): Promise<void> => {
  const userId = res.locals.accountProfileId as string;
  const [record] = await db
    .select()
    .from(accountDataTable)
    .where(eq(accountDataTable.userId, userId))
    .limit(1);

  res.json(
    GetMyPasswordVaultResponse.parse({
      vault: record?.passwordVault ?? null,
      revision: record?.vaultRevision ?? 0,
    }),
  );
});

router.put("/account-data/password-vault", requireExpectedAccount, async (req, res): Promise<void> => {
  const body = SaveMyPasswordVaultBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "The encrypted vault is invalid or too large." });
    return;
  }
  if (
    body.data.vault.iterations < 310_000 ||
    body.data.vault.iterations > 2_000_000 ||
    !isBase64OfLength(body.data.vault.salt, 16) ||
    !isBase64OfLength(body.data.vault.iv, 12)
  ) {
    res.status(400).json({ error: "The encrypted vault settings are not supported." });
    return;
  }

  const userId = res.locals.accountProfileId as string;
  const [current] = await db
    .select()
    .from(accountDataTable)
    .where(eq(accountDataTable.userId, userId))
    .limit(1);

  if (!current) {
    if (body.data.revision !== 0) {
      res.status(409).json({ error: "The vault changed on another device. Sync again." });
      return;
    }
    const [created] = await db
      .insert(accountDataTable)
      .values({
        userId,
        passwordVault: body.data.vault,
        vaultRevision: 1,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      res.json(SaveMyPasswordVaultResponse.parse({
        vault: created.passwordVault,
        revision: created.vaultRevision,
      }));
      return;
    }
  }

  const [latest] = current
    ? [current]
    : await db
        .select()
        .from(accountDataTable)
        .where(eq(accountDataTable.userId, userId))
        .limit(1);
  if (!latest || latest.vaultRevision !== body.data.revision) {
    res.status(409).json({ error: "The vault changed on another device. Sync again." });
    return;
  }

  const [updated] = await db
    .update(accountDataTable)
    .set({
      passwordVault: body.data.vault,
      vaultRevision: sql`${accountDataTable.vaultRevision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(accountDataTable.userId, userId),
        eq(accountDataTable.vaultRevision, body.data.revision),
      ),
    )
    .returning();

  if (!updated) {
    res.status(409).json({ error: "The vault changed on another device. Sync again." });
    return;
  }

  res.json(SaveMyPasswordVaultResponse.parse({
    vault: updated.passwordVault,
    revision: updated.vaultRevision,
  }));
});

router.delete("/account-data/password-vault", requireExpectedAccount, async (_req, res): Promise<void> => {
  const userId = res.locals.accountProfileId as string;
  const [record] = await db
    .update(accountDataTable)
    .set({
      passwordVault: null,
      vaultRevision: sql`${accountDataTable.vaultRevision} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(accountDataTable.userId, userId))
    .returning();

  res.json(
    SaveMyPasswordVaultResponse.parse({
      vault: record?.passwordVault ?? null,
      revision: record?.vaultRevision ?? 0,
    }),
  );
});

function isBase64OfLength(value: string, expectedLength: number): boolean {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return false;
  }
  try {
    return Buffer.from(value, "base64").length === expectedLength;
  } catch {
    return false;
  }
}

function normalizeBookmarks(value: unknown): SyncedBookmark[] | null {
  if (!Array.isArray(value)) return null;
  let nodeCount = 0;

  const visit = (item: unknown, depth: number): SyncedBookmark | null => {
    nodeCount += 1;
    if (nodeCount > 5000 || depth > 20 || !item || typeof item !== "object" || Array.isArray(item)) {
      return null;
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.id !== "string" ||
      record.id.length < 1 ||
      record.id.length > 128 ||
      (record.type !== "folder" && record.type !== "link") ||
      typeof record.title !== "string" ||
      !record.title.trim() ||
      record.title.length > 256
    ) {
      return null;
    }

    if (record.type === "link") {
      if (typeof record.url !== "string" || record.url.length > 2048) return null;
      try {
        const url = new URL(record.url);
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      } catch {
        return null;
      }
      return { id: record.id, type: "link", title: record.title.trim(), url: record.url };
    }

    const rawChildren = record.children === undefined ? [] : record.children;
    if (!Array.isArray(rawChildren) || rawChildren.length > 5000) return null;
    const children: SyncedBookmark[] = [];
    for (const child of rawChildren) {
      const normalized = visit(child, depth + 1);
      if (!normalized) return null;
      children.push(normalized);
    }
    return { id: record.id, type: "folder", title: record.title.trim(), children };
  };

  const result: SyncedBookmark[] = [];
  for (const item of value) {
    const normalized = visit(item, 0);
    if (!normalized) return null;
    result.push(normalized);
  }
  return result;
}

export default router;
