import { Router, type IRouter } from "express";
import { getAuth } from "@clerk/express";
import {
  RequestUploadUrlBody,
  RequestUploadUrlResponse,
  DeleteMyAvatarResponse,
  UploadMyAvatarBody,
  UploadMyAvatarResponse,
} from "@workspace/api-zod";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { socialProfilesTable } from "@workspace/db/schema";
import {
  createAvatarUpload,
  getPrivateObjectFile,
  isOwnedAvatarUpload,
  removePrivateObject,
} from "../lib/object-storage";
import { ensureSocialProfile } from "../lib/social-profile";

const router: IRouter = Router();
const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const maxAvatarBytes = 500_000;

router.post("/storage/uploads/request-url", async (req, res) => {
  const { userId } = getAuth(req);
  if (!userId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }

  const parsed = RequestUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid avatar upload details." });
    return;
  }

  const { name, size, contentType } = parsed.data;
  if (!name.trim() || size > maxAvatarBytes || !allowedTypes.has(contentType)) {
    res.status(400).json({ error: "Avatars must be PNG, JPEG, or WebP and under 500 KB." });
    return;
  }

  const upload = await createAvatarUpload(userId);
  res.json(
    RequestUploadUrlResponse.parse({
      ...upload,
      metadata: parsed.data,
    }),
  );
});

router.put("/social/me/avatar", async (req, res) => {
  const { userId: clerkUserId } = getAuth(req);
  if (!clerkUserId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }

  const parsed = UploadMyAvatarBody.safeParse(req.body);
  if (!parsed.success || !isOwnedAvatarUpload(parsed.data.objectPath, clerkUserId)) {
    res.status(400).json({ error: "Invalid avatar upload." });
    return;
  }
  if (!allowedTypes.has(parsed.data.contentType)) {
    res.status(400).json({ error: "Avatar must be a PNG, JPEG, or WebP image." });
    return;
  }

  const profile = await ensureSocialProfile(clerkUserId);
  const file = await getPrivateObjectFile(parsed.data.objectPath);
  const [metadata] = await file.getMetadata();
  if (
    Number(metadata.size) > maxAvatarBytes ||
    metadata.contentType !== parsed.data.contentType
  ) {
    res.status(400).json({ error: "Uploaded image does not match the requested file details." });
    return;
  }

  const [updated] = await db
    .update(socialProfilesTable)
    .set({ avatarObjectPath: parsed.data.objectPath, updatedAt: new Date() })
    .where(eq(socialProfilesTable.id, profile.id))
    .returning();

  if (
    profile.avatarObjectPath &&
    profile.avatarObjectPath !== parsed.data.objectPath &&
    isOwnedAvatarUpload(profile.avatarObjectPath, clerkUserId)
  ) {
    try {
      await removePrivateObject(profile.avatarObjectPath);
    } catch (error) {
      req.log.warn({ err: error }, "Could not remove the previous profile photo.");
    }
  }

  res.json(
    UploadMyAvatarResponse.parse({
      id: updated.id,
      email: updated.email,
      username: updated.username,
      displayName: updated.displayName,
      avatarUrl: `/api/social/users/${updated.id}/avatar`,
      createdAt: updated.createdAt,
    }),
  );
});

router.delete("/social/me/avatar", async (req, res) => {
  const { userId: clerkUserId } = getAuth(req);
  if (!clerkUserId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }

  const profile = await ensureSocialProfile(clerkUserId);
  const [updated] = await db
    .update(socialProfilesTable)
    .set({ avatarObjectPath: null, updatedAt: new Date() })
    .where(eq(socialProfilesTable.id, profile.id))
    .returning();

  if (profile.avatarObjectPath && isOwnedAvatarUpload(profile.avatarObjectPath, clerkUserId)) {
    try {
      await removePrivateObject(profile.avatarObjectPath);
    } catch (error) {
      req.log.warn({ err: error }, "Could not remove the profile photo from storage.");
    }
  }

  res.json(
    DeleteMyAvatarResponse.parse({
      id: updated.id,
      email: updated.email,
      username: updated.username,
      displayName: updated.displayName,
      avatarUrl: null,
      createdAt: updated.createdAt,
    }),
  );
});

export default router;
