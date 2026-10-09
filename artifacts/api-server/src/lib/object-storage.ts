import { randomUUID } from "node:crypto";
import { Storage, type File } from "@google-cloud/storage";

const SIDECAR = "http://127.0.0.1:1106";

export const objectStorageClient = new Storage({
  credentials: {
    audience: "replit",
    subject_token_type: "access_token",
    token_url: `${SIDECAR}/token`,
    type: "external_account",
    credential_source: {
      url: `${SIDECAR}/credential`,
      format: { type: "json", subject_token_field_name: "access_token" },
    },
    universe_domain: "googleapis.com",
  },
  projectId: "",
});

function privateObjectDir(): string {
  const dir = process.env.PRIVATE_OBJECT_DIR?.trim();
  if (!dir) throw new Error("PRIVATE_OBJECT_DIR is not configured.");
  return dir.replace(/\/+$/, "");
}

function parseObjectPath(path: string): { bucketName: string; objectName: string } {
  const parts = path.replace(/^\/+/, "").split("/");
  if (parts.length < 2 || !parts[0] || !parts.slice(1).join("/")) {
    throw new Error("Invalid private object path.");
  }
  return { bucketName: parts[0], objectName: parts.slice(1).join("/") };
}

async function signUploadUrl(bucketName: string, objectName: string): Promise<string> {
  const response = await fetch(`${SIDECAR}/object-storage/signed-object-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bucket_name: bucketName,
      object_name: objectName,
      method: "PUT",
      expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Could not create a private upload URL (${response.status}).`);
  }
  const payload: unknown = await response.json();
  if (
    !payload ||
    typeof payload !== "object" ||
    !("signed_url" in payload) ||
    typeof payload.signed_url !== "string"
  ) {
    throw new Error("The object storage service returned an invalid upload URL.");
  }
  return payload.signed_url;
}

export async function createAvatarUpload(
  clerkUserId: string,
): Promise<{ uploadURL: string; objectPath: string }> {
  if (!/^user_[A-Za-z0-9]+$/.test(clerkUserId)) {
    throw new Error("Invalid authenticated user identifier.");
  }
  const objectName = `uploads/${clerkUserId}/${randomUUID()}`;
  const { bucketName } = parseObjectPath(`${privateObjectDir()}/${objectName}`);
  return {
    uploadURL: await signUploadUrl(bucketName, objectName),
    objectPath: `/objects/${objectName}`,
  };
}

export async function createHostedImageUpload(
  clerkUserId: string,
): Promise<{ uploadURL: string; objectPath: string }> {
  if (!/^user_[A-Za-z0-9]+$/.test(clerkUserId)) {
    throw new Error("Invalid authenticated user identifier.");
  }
  const objectName = `uploads/${clerkUserId}/images/${randomUUID()}`;
  const { bucketName } = parseObjectPath(`${privateObjectDir()}/${objectName}`);
  return {
    uploadURL: await signUploadUrl(bucketName, objectName),
    objectPath: `/objects/${objectName}`,
  };
}

export function isOwnedAvatarUpload(objectPath: string, clerkUserId: string): boolean {
  return new RegExp(
    `^/objects/uploads/${clerkUserId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[0-9a-f-]{36}$`,
    "i",
  ).test(objectPath);
}

export function isOwnedHostedImageUpload(
  objectPath: string,
  clerkUserId: string,
): boolean {
  const escapedUserId = clerkUserId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^/objects/uploads/${escapedUserId}/images/[0-9a-f-]{36}$`,
    "i",
  ).test(objectPath);
}

export async function getPrivateObjectFile(objectPath: string): Promise<File> {
  if (!objectPath.startsWith("/objects/uploads/")) {
    throw new Error("Invalid private object path.");
  }
  const objectName = objectPath.slice("/objects/".length);
  const { bucketName, objectName: key } = parseObjectPath(
    `${privateObjectDir()}/${objectName}`,
  );
  const file = objectStorageClient.bucket(bucketName).file(key);
  const [exists] = await file.exists();
  if (!exists) {
    const error = new Error("Stored object not found.");
    error.name = "ObjectNotFoundError";
    throw error;
  }
  return file;
}

export async function removePrivateObject(objectPath: string): Promise<void> {
  const file = await getPrivateObjectFile(objectPath);
  await file.delete({ ignoreNotFound: true });
}
