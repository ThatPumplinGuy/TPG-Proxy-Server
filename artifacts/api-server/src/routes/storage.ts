import express, { Router, type IRouter } from "express";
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
  isNetlifyBlobStorageEnabled,
  isOwnedAvatarUpload,
  removePrivateObject,
  savePrivateObject,
} from "../lib/object-storage";
import { ensureSocialProfile } from "../lib/social-profile";
import { hasImageSignature, isSameOriginRequest } from "../lib/upload-validation";

const router: IRouter = Router();
const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const maxAvatarBytes = 500_000;
const uploadIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.put(
  "/storage/uploads/:uploadUserId/:uploadId",
  (req, res, next) => {
    if (!isNetlifyBlobStorageEnabled()) {
      res.status(404).end();
      return;
    }
    if (!isSameOriginRequest(req)) {
      res.status(403).json({ error: "Uploads must come from this site." });
      return;
    }
    const { userId } = getAuth(req);
    if (!userId) {
      res.status(401).json({ error: "Sign in is required." });
      return;
    }
    if (
      req.params.uploadUserId !== userId ||
      !uploadIdPattern.test(req.params.uploadId)
    ) {
      res.status(400).json({ error: "Invalid avatar upload." });
      return;
    }
    next();
  },
  express.raw({ type: [...allowedTypes], limit: maxAvatarBytes }),
  async (req, res): Promise<void> => {
    const contentType = (req.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const body = Buffer.isBuffer(req.body) ? req.body : null;
    if (
      !allowedTypes.has(contentType) ||
      !body?.length ||
      body.length > maxAvatarBytes ||
      !hasImageSignature(contentType, body)
    ) {
      res.status(400).json({ error: "Invalid avatar upload." });
      return;
    }

    const objectPath = `/objects/uploads/${req.params.uploadUserId}/${req.params.uploadId}`;
    try {
      await savePrivateObject(objectPath, body, contentType);
    } catch (error) {
      if (error instanceof Error && error.name === "ObjectAlreadyExistsError") {
        res.status(409).json({ error: "This upload URL has already been used." });
        return;
      }
      throw error;
    }
    res.status(204).end();
  },
);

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
  if (
    file.size > maxAvatarBytes ||
    file.contentType !== parsed.data.contentType ||
    !hasImageSignature(file.contentType, file.data)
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
