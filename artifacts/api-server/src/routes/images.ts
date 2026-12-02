import { randomUUID } from "node:crypto";
import { getAuth } from "@clerk/express";
import {
  CreateHostedImageBody,
  CreateHostedImageResponse,
  DeleteHostedImageParams,
  GetHostedImageParams,
  ListMyHostedImagesResponse,
  RequestHostedImageUploadUrlBody,
  RequestHostedImageUploadUrlResponse,
} from "@workspace/api-zod";
import { db, hostedImagesTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";
import express, { Router, type IRouter } from "express";
import {
  createHostedImageUpload,
  getPrivateObjectFile,
  isNetlifyBlobStorageEnabled,
  isOwnedHostedImageUpload,
  removePrivateObject,
  savePrivateObject,
} from "../lib/object-storage";
import { ensureSocialProfile } from "../lib/social-profile";
import { hasImageSignature, isSameOriginRequest } from "../lib/upload-validation";

const router: IRouter = Router();
const allowedImageTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const maxImageBytes = 10_000_000;
const uploadIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type HostedImageRow = typeof hostedImagesTable.$inferSelect;

function imageResponse(image: HostedImageRow) {
  return {
    id: image.id,
    slug: image.slug,
    name: image.name,
    contentType: image.contentType as
      | "image/png"
      | "image/jpeg"
      | "image/webp"
      | "image/gif",
    size: image.size,
    imageUrl: `/api/images/${image.slug}`,
    createdAt: image.createdAt,
  };
}

function generatedSlug(filename: string): string {
  const base = filename
    .replace(/\.[^.]+$/, "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return `${base || "image"}-${randomUUID().slice(0, 8)}`;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

router.put(
  "/image-host/uploads/:uploadUserId/images/:uploadId",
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
      res.status(400).json({ error: "Invalid or unsupported image upload." });
      return;
    }
    next();
  },
  express.raw({ type: [...allowedImageTypes], limit: maxImageBytes }),
  async (req, res): Promise<void> => {
    const contentType = (req.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const body = Buffer.isBuffer(req.body) ? req.body : null;
    if (
      !allowedImageTypes.has(contentType) ||
      !body?.length ||
      body.length > maxImageBytes ||
      !hasImageSignature(contentType, body)
    ) {
      res.status(400).json({ error: "Invalid or unsupported image upload." });
      return;
    }

    const objectPath =
      `/objects/uploads/${req.params.uploadUserId}/images/${req.params.uploadId}`;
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

router.post("/image-host/uploads/request-url", async (req, res): Promise<void> => {
  const { userId } = getAuth(req);
  if (!userId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }

  const parsed = RequestHostedImageUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid image upload details." });
    return;
  }
  const { name, size, contentType } = parsed.data;
  if (!name.trim() || size > maxImageBytes || !allowedImageTypes.has(contentType)) {
    res.status(400).json({
      error: "Images must be PNG, JPEG, WebP, or GIF and no larger than 10 MB.",
    });
    return;
  }

  const upload = await createHostedImageUpload(userId);
  res.json(
    RequestHostedImageUploadUrlResponse.parse({
      ...upload,
      metadata: parsed.data,
    }),
  );
});

router.get("/image-host", async (req, res): Promise<void> => {
  const { userId } = getAuth(req);
  if (!userId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }

  const profile = await ensureSocialProfile(userId);
  const images = await db
    .select()
    .from(hostedImagesTable)
    .where(eq(hostedImagesTable.ownerProfileId, profile.id))
    .orderBy(desc(hostedImagesTable.createdAt))
    .limit(100);
  res.json(ListMyHostedImagesResponse.parse(images.map(imageResponse)));
});

router.post("/image-host", async (req, res): Promise<void> => {
  const { userId } = getAuth(req);
  if (!userId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }

  const parsed = CreateHostedImageBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid hosted image details." });
    return;
  }
  const { objectPath, name, size, contentType, slug: requestedSlug } = parsed.data;
  if (
    !isOwnedHostedImageUpload(objectPath, userId) ||
    !name.trim() ||
    size > maxImageBytes ||
    !allowedImageTypes.has(contentType)
  ) {
    res.status(400).json({ error: "Invalid or unsupported image upload." });
    return;
  }

  const profile = await ensureSocialProfile(userId);
  const file = await getPrivateObjectFile(objectPath);
  if (
    file.size !== size ||
    file.contentType !== contentType
  ) {
    try {
      await removePrivateObject(objectPath);
    } catch (error) {
      req.log.warn({ err: error }, "Could not remove a mismatched image upload.");
    }
    res.status(400).json({
      error: "Uploaded image does not match the requested file details.",
    });
    return;
  }

  if (!hasImageSignature(contentType, file.data.subarray(0, 16))) {
    try {
      await removePrivateObject(objectPath);
    } catch (error) {
      req.log.warn({ err: error }, "Could not remove an invalid image upload.");
    }
    res.status(400).json({ error: "The uploaded file is not a supported image." });
    return;
  }

  const slug = requestedSlug || generatedSlug(name);
  const [existingSlug] = await db
    .select({ id: hostedImagesTable.id })
    .from(hostedImagesTable)
    .where(eq(hostedImagesTable.slug, slug))
    .limit(1);
  if (existingSlug) {
    res.status(409).json({ error: "That image URL is already in use." });
    return;
  }

  let image: HostedImageRow;
  try {
    [image] = await db
      .insert(hostedImagesTable)
      .values({
        ownerProfileId: profile.id,
        objectPath,
        name: name.trim(),
        contentType,
        size,
        slug,
      })
      .returning();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;

    const [existingPath] = await db
      .select({ id: hostedImagesTable.id })
      .from(hostedImagesTable)
      .where(eq(hostedImagesTable.objectPath, objectPath))
      .limit(1);
    if (!existingPath) {
      try {
        await removePrivateObject(objectPath);
      } catch (cleanupError) {
        req.log.warn({ err: cleanupError }, "Could not remove an unclaimed image upload.");
      }
    }
    res.status(409).json({ error: "That image URL is already in use." });
    return;
  }

  res.status(201).json(CreateHostedImageResponse.parse(imageResponse(image)));
});

router.delete("/image-host/:imageId", async (req, res): Promise<void> => {
  const { userId } = getAuth(req);
  if (!userId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }

  const parsed = DeleteHostedImageParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(404).json({ error: "Hosted image not found." });
    return;
  }
  const profile = await ensureSocialProfile(userId);
  const [image] = await db
    .select()
    .from(hostedImagesTable)
    .where(eq(hostedImagesTable.id, parsed.data.imageId))
    .limit(1);
  if (!image || image.ownerProfileId !== profile.id) {
    res.status(404).json({ error: "Hosted image not found." });
    return;
  }

  await db.delete(hostedImagesTable).where(eq(hostedImagesTable.id, image.id));
  try {
    await removePrivateObject(image.objectPath);
  } catch (error) {
    req.log.warn({ err: error, imageId: image.id }, "Could not remove a hosted image from storage.");
  }
  res.status(204).end();
});

router.get("/images/:slug", async (req, res): Promise<void> => {
  const parsed = GetHostedImageParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(404).json({ error: "Image not found." });
    return;
  }
  const [image] = await db
    .select()
    .from(hostedImagesTable)
    .where(eq(hostedImagesTable.slug, parsed.data.slug))
    .limit(1);
  if (!image) {
    res.status(404).json({ error: "Image not found." });
    return;
  }

  let file: Awaited<ReturnType<typeof getPrivateObjectFile>>;
  try {
    file = await getPrivateObjectFile(image.objectPath);
  } catch (error) {
    if (error instanceof Error && error.name === "ObjectNotFoundError") {
      res.status(404).json({ error: "Image not found." });
      return;
    }
    throw error;
  }
  if (
    file.size !== image.size ||
    file.contentType !== image.contentType
  ) {
    res.status(404).json({ error: "Image not found." });
    return;
  }

  res.set({
    "Content-Type": image.contentType,
    "Content-Length": String(image.size),
    "Cache-Control": "public, max-age=86400, immutable",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(file.data);
});

export default router;
