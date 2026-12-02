import { randomUUID } from "node:crypto";
import { Storage, type File } from "@google-cloud/storage";
import { getStore } from "@netlify/blobs";

const SIDECAR = "http://127.0.0.1:1106";
const NETLIFY_STORE_NAME = "tpg-proxy-private-objects";

export type PrivateObjectFile = {
  data: Buffer;
  size: number;
  contentType: string;
};

let replitStorage: Storage | undefined;

function usesNetlifyBlobs(): boolean {
  return process.env.OBJECT_STORAGE_PROVIDER === "netlify-blobs";
}

export function isNetlifyBlobStorageEnabled(): boolean {
  return usesNetlifyBlobs();
}

function netlifyStore() {
  return getStore(NETLIFY_STORE_NAME);
}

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

function netlifyObjectKey(objectPath: string): string {
  if (!objectPath.startsWith("/objects/uploads/")) {
    throw new Error("Invalid private object path.");
  }
  return objectPath.slice("/objects/".length);
}

function replitStorageClient(): Storage {
  if (replitStorage) return replitStorage;
  replitStorage = new Storage({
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
  return replitStorage;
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
  const uploadId = randomUUID();
  const objectName = `uploads/${clerkUserId}/${uploadId}`;
  const objectPath = `/objects/${objectName}`;
  if (usesNetlifyBlobs()) {
    return {
      uploadURL: `/api/storage/uploads/${encodeURIComponent(clerkUserId)}/${uploadId}`,
      objectPath,
    };
  }
  const { bucketName } = parseObjectPath(`${privateObjectDir()}/${objectName}`);
  return { uploadURL: await signUploadUrl(bucketName, objectName), objectPath };
}

export async function createHostedImageUpload(
  clerkUserId: string,
): Promise<{ uploadURL: string; objectPath: string }> {
  if (!/^user_[A-Za-z0-9]+$/.test(clerkUserId)) {
    throw new Error("Invalid authenticated user identifier.");
  }
  const uploadId = randomUUID();
  const objectName = `uploads/${clerkUserId}/images/${uploadId}`;
  const objectPath = `/objects/${objectName}`;
  if (usesNetlifyBlobs()) {
    return {
      uploadURL: `/api/image-host/uploads/${encodeURIComponent(clerkUserId)}/images/${uploadId}`,
      objectPath,
    };
  }
  const { bucketName } = parseObjectPath(`${privateObjectDir()}/${objectName}`);
  return { uploadURL: await signUploadUrl(bucketName, objectName), objectPath };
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

function missingObjectError(): Error {
  const error = new Error("Stored object not found.");
  error.name = "ObjectNotFoundError";
  return error;
}

function objectFile(data: Buffer, contentType: string): PrivateObjectFile {
  return { data, size: data.byteLength, contentType };
}

export async function savePrivateObject(
  objectPath: string,
  data: Buffer,
  contentType: string,
): Promise<void> {
  if (!usesNetlifyBlobs()) {
    throw new Error("Direct object uploads are only enabled on Netlify.");
  }
  const key = netlifyObjectKey(objectPath);
  const bytes = new ArrayBuffer(data.byteLength);
  new Uint8Array(bytes).set(data);
  const result = await netlifyStore().set(key, bytes, {
    metadata: { contentType },
    onlyIfNew: true,
  });
  if (!result.modified) {
    const error = new Error("This upload URL has already been used.");
    error.name = "ObjectAlreadyExistsError";
    throw error;
  }
}

export async function getPrivateObjectFile(
  objectPath: string,
): Promise<PrivateObjectFile> {
  if (usesNetlifyBlobs()) {
    const key = netlifyObjectKey(objectPath);
    const stored = await netlifyStore().getWithMetadata(key, {
      type: "arrayBuffer",
    });
    if (!stored) throw missingObjectError();
    const data = Buffer.from(stored.data);
    const metadata = stored.metadata as Record<string, unknown>;
    const contentType =
      typeof metadata.contentType === "string"
        ? metadata.contentType
        : "application/octet-stream";
    return objectFile(data, contentType);
  }

  if (!objectPath.startsWith("/objects/uploads/")) {
    throw new Error("Invalid private object path.");
  }
  const objectName = objectPath.slice("/objects/".length);
  const { bucketName, objectName: key } = parseObjectPath(
    `${privateObjectDir()}/${objectName}`,
  );
  const file: File = replitStorageClient().bucket(bucketName).file(key);
  const [exists] = await file.exists();
  if (!exists) throw missingObjectError();
  const [[metadata], [data]] = await Promise.all([
    file.getMetadata(),
    file.download(),
  ]);
  return objectFile(
    data,
    typeof metadata.contentType === "string"
      ? metadata.contentType
      : "application/octet-stream",
  );
}

export async function removePrivateObject(objectPath: string): Promise<void> {
  if (usesNetlifyBlobs()) {
    await netlifyStore().delete(netlifyObjectKey(objectPath));
    return;
  }
  if (!objectPath.startsWith("/objects/uploads/")) {
    throw new Error("Invalid private object path.");
  }
  const objectName = objectPath.slice("/objects/".length);
  const { bucketName, objectName: key } = parseObjectPath(
    `${privateObjectDir()}/${objectName}`,
  );
  await replitStorageClient()
    .bucket(bucketName)
    .file(key)
    .delete({ ignoreNotFound: true });
}
