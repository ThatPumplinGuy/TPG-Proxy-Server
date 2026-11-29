import type { PasswordRecord } from "./browser-data";

export const PASSWORD_VAULT_ITERATIONS = 600_000;
export const PASSWORD_VAULT_FORMAT = "tpg-password-vault";

export type PasswordVaultEnvelope = {
  version: 1;
  kdf: "PBKDF2-SHA-256";
  iterations: number;
  salt: string;
  cipher: "AES-GCM";
  iv: string;
  ciphertext: string;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function isEnvelope(value: unknown): value is PasswordVaultEnvelope {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<PasswordVaultEnvelope>;
  if (
    candidate.version !== 1 ||
    candidate.kdf !== "PBKDF2-SHA-256" ||
    candidate.cipher !== "AES-GCM" ||
    typeof candidate.iterations !== "number" ||
    candidate.iterations < 310_000 ||
    candidate.iterations > 2_000_000 ||
    typeof candidate.salt !== "string" ||
    typeof candidate.iv !== "string" ||
    typeof candidate.ciphertext !== "string"
  ) return false;
  try {
    return fromBase64(candidate.salt).length === 16
      && fromBase64(candidate.iv).length === 12
      && fromBase64(candidate.ciphertext).length > 16;
  } catch {
    return false;
  }
}

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: toArrayBuffer(salt), iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function validateRecords(value: unknown): PasswordRecord[] {
  if (!Array.isArray(value) || value.length > 10_000) {
    throw new Error("This vault has an invalid or oversized login list.");
  }
  return value.map((item) => {
    if (!item || typeof item !== "object") throw new Error("This vault contains an invalid login.");
    const record = item as Partial<PasswordRecord>;
    if (
      typeof record.id !== "string" ||
      typeof record.name !== "string" ||
      typeof record.url !== "string" ||
      typeof record.username !== "string" ||
      typeof record.password !== "string" ||
      record.name.length > 256 ||
      record.url.length > 2048 ||
      record.username.length > 256 ||
      record.password.length > 4096 ||
      (record.notes !== undefined && (typeof record.notes !== "string" || record.notes.length > 2000))
    ) {
      throw new Error("This vault contains an invalid login.");
    }
    let url: URL;
    try {
      url = new URL(record.url);
    } catch {
      throw new Error("This vault contains an invalid website address.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("This vault contains an unsupported website address.");
    }
    return {
      id: record.id,
      name: record.name,
      url: url.href,
      username: record.username,
      password: record.password,
      ...(record.notes ? { notes: record.notes } : {}),
    };
  });
}

export async function encryptPasswordVault(
  records: PasswordRecord[],
  passphrase: string,
): Promise<PasswordVaultEnvelope> {
  if (passphrase.length < 12) throw new Error("Use a vault passphrase with at least 12 characters.");
  const validRecords = validateRecords(records);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, PASSWORD_VAULT_ITERATIONS);
  const payload = encoder.encode(JSON.stringify({
    format: PASSWORD_VAULT_FORMAT,
    version: 1,
    records: validRecords,
  }));
  if (payload.byteLength > 1_400_000) {
    throw new Error("This vault is too large to sync as one encrypted file.");
  }
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(payload),
  );
  return {
    version: 1,
    kdf: "PBKDF2-SHA-256",
    iterations: PASSWORD_VAULT_ITERATIONS,
    salt: toBase64(salt),
    cipher: "AES-GCM",
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptPasswordVault(
  envelope: PasswordVaultEnvelope,
  passphrase: string,
): Promise<PasswordRecord[]> {
  if (!isEnvelope(envelope)) throw new Error("This encrypted vault file is invalid or unsupported.");
  try {
    const key = await deriveKey(
      passphrase,
      fromBase64(envelope.salt),
      envelope.iterations,
    );
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(fromBase64(envelope.iv)) },
      key,
      toArrayBuffer(fromBase64(envelope.ciphertext)),
    );
    const payload: unknown = JSON.parse(decoder.decode(decrypted));
    if (
      !payload ||
      typeof payload !== "object" ||
      (payload as { format?: unknown }).format !== PASSWORD_VAULT_FORMAT ||
      (payload as { version?: unknown }).version !== 1
    ) {
      throw new Error("Invalid vault contents.");
    }
    return validateRecords((payload as { records?: unknown }).records);
  } catch {
    throw new Error("Could not unlock the vault. Check the passphrase or encrypted file.");
  }
}

export function parseEncryptedVaultExport(value: unknown): PasswordVaultEnvelope {
  if (
    !value ||
    typeof value !== "object" ||
    (value as { format?: unknown }).format !== PASSWORD_VAULT_FORMAT ||
    !("vault" in value)
  ) {
    throw new Error("Choose a TPG encrypted vault export.");
  }
  const envelope = (value as { vault: unknown }).vault;
  if (!isEnvelope(envelope)) throw new Error("This encrypted vault file is invalid or unsupported.");
  return envelope;
}
