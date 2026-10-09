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
import { Router, type IRouter } from "express";
import {
  createHostedImageUpload,
  getPrivateObjectFile,
  isOwnedHostedImageUpload,
  removePrivateObject,
} from "../lib/object-storage";
import { ensureSocialProfile } from "../lib/social-profile";

const router: IRouter = Router();
const allowedImageTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const maxImageBytes = 10_000_000;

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

function hasImageSignature(
  contentType: string,
  bytes: Buffer,
): boolean {
  if (contentType === "image/png") {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (contentType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (contentType === "image/webp") {
    return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  }
  if (contentType === "image/gif") {
    const signature = bytes.toString("ascii", 0, 6);
    return signature === "GIF87a" || signature === "GIF89a";
  }
  return false;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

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
  const [metadata] = await file.getMetadata();
  if (
    Number(metadata.size) !== size ||
    metadata.contentType !== contentType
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

  const [header] = await file.download({ start: 0, end: 15 });
  if (!hasImageSignature(contentType, header)) {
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
  const [metadata] = await file.getMetadata();
  if (
    Number(metadata.size) !== image.size ||
    metadata.contentType !== image.contentType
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
  file.createReadStream().on("error", (error) => {
    req.log.error({ err: error, imageId: image.id }, "Could not stream a hosted image.");
    if (!res.headersSent) {
      res.status(404).end();
      return;
    }
    res.destroy(error);
  }).pipe(res);
});

export default router;
