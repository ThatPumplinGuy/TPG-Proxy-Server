import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, Dispatch, FormEvent, SetStateAction } from "react";
import {
  decryptPasswordVault,
  encryptPasswordVault,
  parseEncryptedVaultExport,
  PASSWORD_VAULT_FORMAT,
} from "@/lib/password-vault";
import type { PasswordVaultEnvelope } from "@/lib/password-vault";
import {
  mergeBookmarks,
  mergePasswordRecords,
  parseBookmarkExport,
  parseChromePasswordCsv,
} from "@/lib/browser-data";
import type { BrowserBookmark, PasswordRecord } from "@/lib/browser-data";
import type { BookmarkSyncStatus } from "@/lib/browser-data-sync";

type BookmarkSync = {
  status: BookmarkSyncStatus;
  remoteCount: number;
  enableSync: () => Promise<void>;
  keepLocalOnly: () => void;
  resumeSync: () => void;
  retry: () => void;
};

type Props = {
  bookmarks: BrowserBookmark[];
  setBookmarks: Dispatch<SetStateAction<BrowserBookmark[]>>;
  signedIn: boolean;
  userId?: string;
  bookmarkSync: BookmarkSync;
};

type VaultResponse = { vault: PasswordVaultEnvelope | null; revision: number };

async function apiJson<T>(url: string, init?: RequestInit, expectedUserId?: string): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init?.headers || {}),
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(expectedUserId ? { "X-Expected-User-Id": expectedUserId } : {}),
    },
  });
  if (!response.ok) {
    if (response.status === 409) throw new Error("This data changed on another device. Sync and try again.");
    let message = "The account data request failed.";
    try {
      const body = await response.json() as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Keep the same safe message when the server response is not JSON.
    }
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadName(prefix: string, extension: string): string {
  return `${prefix}-${new Date().toISOString().slice(0, 10)}.${extension}`;
}

function bookmarkStatus(status: BookmarkSyncStatus): string {
  switch (status) {
    case "signed-out": return "Sign in to sync bookmarks.";
    case "loading": return "Checking your account’s cloud bookmarks…";
    case "needs-choice": return "Review the local and cloud lists before enabling sync.";
    case "paused": return "Cloud sync is paused. Bookmarks stay on this browser.";
    case "syncing": return "Syncing bookmarks…";
    case "synced": return "Bookmarks are synced for this account.";
    case "error": return "Bookmark sync failed. Your local bookmarks are unchanged.";
  }
}

export function AccountDataSettings({
  bookmarks,
  setBookmarks,
  signedIn,
  userId,
  bookmarkSync,
}: Props) {
  const bookmarkFileRef = useRef<HTMLInputElement>(null);
  const passwordCsvRef = useRef<HTMLInputElement>(null);
  const vaultFileRef = useRef<HTMLInputElement>(null);
  const [bookmarkError, setBookmarkError] = useState("");
  const [vault, setVault] = useState<PasswordVaultEnvelope | null>(null);
  const [vaultRevision, setVaultRevision] = useState(0);
  const [vaultLoaded, setVaultLoaded] = useState(false);
  const [vaultRecords, setVaultRecords] = useState<PasswordRecord[] | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [importPassphrase, setImportPassphrase] = useState("");
  const [vaultError, setVaultError] = useState("");
  const [vaultNotice, setVaultNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [formName, setFormName] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [formUsername, setFormUsername] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [formNotes, setFormNotes] = useState("");

  const loadVault = useCallback(async (): Promise<VaultResponse> => {
    return apiJson<VaultResponse>("/api/account-data/password-vault", undefined, userId);
  }, [userId]);

  const refreshVault = useCallback(async () => {
    if (!signedIn || !userId) return;
    try {
      const latest = await loadVault();
      if (latest.revision <= vaultRevision) return;
      if (!latest.vault) {
        setVault(null);
        setVaultRevision(latest.revision);
        setVaultRecords(null);
        setPassphrase("");
        setVaultNotice("The cloud vault was removed.");
        return;
      }
      if (vaultRecords === null || !passphrase) {
        setVault(latest.vault);
        setVaultRevision(latest.revision);
        setVaultNotice("A newer encrypted vault is available. Unlock it to load the latest version.");
        return;
      }
      const remoteRecords = await decryptPasswordVault(latest.vault, passphrase);
      const merged = mergePasswordRecords(vaultRecords, remoteRecords);
      setVault(latest.vault);
      setVaultRevision(latest.revision);
      setVaultRecords(merged);
      if (JSON.stringify(merged) !== JSON.stringify(remoteRecords)) {
        const encrypted = await encryptPasswordVault(merged, passphrase);
        const saved = await apiJson<VaultResponse>("/api/account-data/password-vault", {
          method: "PUT",
          body: JSON.stringify({ vault: encrypted, revision: latest.revision }),
        }, userId);
        setVault(saved.vault);
        setVaultRevision(saved.revision);
        setVaultNotice("Changes from this device and your other devices are combined.");
      } else {
        setVaultNotice("Password vault is up to date.");
      }
      setVaultError("");
    } catch (error) {
      setVaultError(error instanceof Error ? error.message : "The password vault could not be synced.");
    }
  }, [loadVault, passphrase, signedIn, userId, vaultRecords, vaultRevision]);

  useEffect(() => {
    let cancelled = false;
    setVaultLoaded(false);
    setVault(null);
    setVaultRevision(0);
    setVaultRecords(null);
    setPassphrase("");
    setConfirmPassphrase("");
    setImportPassphrase("");
    setVaultError("");
    setVaultNotice("");
    if (!signedIn || !userId) {
      setVaultLoaded(true);
      return () => { cancelled = true; };
    }
    void loadVault()
      .then((result) => {
        if (cancelled) return;
        setVault(result.vault);
        setVaultRevision(result.revision);
        setVaultLoaded(true);
      })
      .catch((error) => {
        if (cancelled) return;
        setVaultError(error instanceof Error ? error.message : "The password vault could not be loaded.");
        setVaultLoaded(true);
      });
    return () => { cancelled = true; };
  }, [loadVault, signedIn, userId]);

  useEffect(() => {
    if (!vaultRecords || !signedIn || !userId) return;
    const onFocus = () => { void refreshVault(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshVault, signedIn, userId, vaultRecords]);

  const saveRecords = useCallback(async (nextRecords: PasswordRecord[]) => {
    if (!passphrase) throw new Error("Unlock the password vault before changing it.");
    setBusy(true);
    setVaultError("");
    setVaultNotice("");
    try {
      let encrypted = await encryptPasswordVault(nextRecords, passphrase);
      let expectedRevision = vaultRevision;
      let result: VaultResponse;
      try {
        result = await apiJson<VaultResponse>("/api/account-data/password-vault", {
          method: "PUT",
          body: JSON.stringify({ vault: encrypted, revision: expectedRevision }),
        }, userId);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("another device")) throw error;
        const latest = await loadVault();
        if (!latest.vault) {
          expectedRevision = latest.revision;
          result = await apiJson<VaultResponse>("/api/account-data/password-vault", {
            method: "PUT",
            body: JSON.stringify({ vault: encrypted, revision: expectedRevision }),
          }, userId);
        } else {
          const remoteRecords = await decryptPasswordVault(latest.vault, passphrase);
          const merged = mergePasswordRecords(nextRecords, remoteRecords);
          encrypted = await encryptPasswordVault(merged, passphrase);
          result = await apiJson<VaultResponse>("/api/account-data/password-vault", {
            method: "PUT",
            body: JSON.stringify({ vault: encrypted, revision: latest.revision }),
          }, userId);
          nextRecords = merged;
          setVaultNotice("Changes from this device and your other devices are combined.");
        }
      }
      setVault(result.vault);
      setVaultRevision(result.revision);
      setVaultRecords(nextRecords);
      return nextRecords;
    } catch (error) {
      const message = error instanceof Error ? error.message : "The password vault could not be saved.";
      setVaultError(message);
      throw error;
    } finally {
      setBusy(false);
    }
  }, [loadVault, passphrase, userId, vaultRevision]);

  const importBookmarks = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBookmarkError("");
    try {
      const imported = parseBookmarkExport(await file.text());
      setBookmarks((current) => mergeBookmarks(current, imported));
    } catch (error) {
      setBookmarkError(error instanceof Error ? error.message : "Bookmarks could not be imported.");
    }
  };

  const exportBookmarks = () => {
    downloadJson(downloadName("tpg-bookmarks", "json"), {
      format: "tpg-bookmarks",
      version: 1,
      exportedAt: new Date().toISOString(),
      bookmarks,
    });
  };

  const createOrUnlockVault = async () => {
    setVaultError("");
    setVaultNotice("");
    if (passphrase.length < 12) {
      setVaultError("Use a vault passphrase with at least 12 characters.");
      return;
    }
    setBusy(true);
    try {
      if (!vault) {
        if (passphrase !== confirmPassphrase) {
          throw new Error("The passphrases do not match.");
        }
        const encrypted = await encryptPasswordVault([], passphrase);
        const saved = await apiJson<VaultResponse>("/api/account-data/password-vault", {
          method: "PUT",
          body: JSON.stringify({ vault: encrypted, revision: vaultRevision }),
        }, userId);
        setVault(saved.vault);
        setVaultRevision(saved.revision);
        setVaultRecords([]);
        setConfirmPassphrase("");
        setVaultNotice("Encrypted password vault created.");
      } else {
        const records = await decryptPasswordVault(vault, passphrase);
        setVaultRecords(records);
        setVaultNotice("Password vault unlocked in this browser.");
      }
    } catch (error) {
      setVaultError(error instanceof Error ? error.message : "The vault could not be opened.");
    } finally {
      setBusy(false);
    }
  };

  const addPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    let normalizedUrl: string;
    try {
      const parsed = new URL(formUrl.trim());
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error();
      normalizedUrl = parsed.href;
    } catch {
      setVaultError("Enter a valid HTTP or HTTPS website address.");
      return;
    }
    if (!formName.trim() || !formPassword) {
      setVaultError("Add a site name and password.");
      return;
    }
    const next = [...(vaultRecords || []), {
      id: crypto.randomUUID(),
      name: formName.trim(),
      url: normalizedUrl,
      username: formUsername.trim(),
      password: formPassword,
      ...(formNotes.trim() ? { notes: formNotes.trim() } : {}),
    }];
    try {
      await saveRecords(next);
      setFormName("");
      setFormUrl("");
      setFormUsername("");
      setFormPassword("");
      setFormNotes("");
      setVaultNotice("Login saved and encrypted before cloud sync.");
    } catch {
      // saveRecords already reports the error without sending cleartext.
    }
  };

  const removePassword = async (id: string) => {
    const next = (vaultRecords || []).filter((record) => record.id !== id);
    try {
      await saveRecords(next);
      setVaultNotice("Login removed from the encrypted vault.");
    } catch {
      // saveRecords already reports the error.
    }
  };

  const importPasswordCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setVaultError("");
    if (!vaultRecords || !passphrase) {
      setVaultError("Unlock or create the vault before importing passwords.");
      return;
    }
    try {
      const imported = parseChromePasswordCsv(await file.text());
      const next = mergePasswordRecords(vaultRecords, imported);
      await saveRecords(next);
      setVaultNotice(`${imported.length} logins imported and encrypted in this browser.`);
    } catch (error) {
      setVaultError(error instanceof Error ? error.message : "The password CSV could not be imported.");
    }
  };

  const importEncryptedVault = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setVaultError("");
    setVaultNotice("");
    if (file.size > 3_000_000) {
      setVaultError("The encrypted vault file is too large.");
      return;
    }
    if (vault && vaultRecords === null) {
      setVaultError("Unlock the current vault before importing another one.");
      return;
    }
    if (!importPassphrase || importPassphrase.length < 12) {
      setVaultError("Enter the encrypted file’s passphrase (at least 12 characters).");
      return;
    }
    setBusy(true);
    try {
      const parsed = parseEncryptedVaultExport(JSON.parse(await file.text()));
      const importedRecords = await decryptPasswordVault(parsed, importPassphrase);
      if (vault && vaultRecords && passphrase) {
        await saveRecords(mergePasswordRecords(vaultRecords, importedRecords));
        setVaultNotice("Encrypted export imported and merged with this account’s vault.");
      } else {
        const saved = await apiJson<VaultResponse>("/api/account-data/password-vault", {
          method: "PUT",
          body: JSON.stringify({ vault: parsed, revision: vaultRevision }),
        }, userId);
        setVault(saved.vault);
        setVaultRevision(saved.revision);
        setVaultRecords(importedRecords);
        setPassphrase(importPassphrase);
        setVaultNotice("Encrypted export imported and unlocked.");
      }
      setImportPassphrase("");
    } catch (error) {
      setVaultError(error instanceof Error ? error.message : "The encrypted vault could not be imported.");
    } finally {
      setBusy(false);
    }
  };

  const exportVault = () => {
    if (!vault) return;
    downloadJson(downloadName("tpg-encrypted-vault", "json"), {
      format: PASSWORD_VAULT_FORMAT,
      exportedAt: new Date().toISOString(),
      vault,
    });
  };

  const lockVault = () => {
    setVaultRecords(null);
    setPassphrase("");
    setConfirmPassphrase("");
    setImportPassphrase("");
    setFormPassword("");
    setVaultNotice("Vault locked. Passwords were cleared from the page state.");
    setVaultError("");
  };

  const deleteVault = async () => {
    if (!window.confirm("Delete the encrypted password vault from this account? This cannot be undone unless you saved an encrypted export.")) return;
    setBusy(true);
    setVaultError("");
    try {
      const result = await apiJson<VaultResponse>("/api/account-data/password-vault", { method: "DELETE" }, userId);
      setVault(null);
      setVaultRevision(result.revision);
      setVaultRecords(null);
      setPassphrase("");
      setConfirmPassphrase("");
      setImportPassphrase("");
      setVaultNotice("Cloud password vault deleted. Save an encrypted export first if you may need it later.");
    } catch (error) {
      setVaultError(error instanceof Error ? error.message : "The encrypted vault could not be deleted.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="settings-section account-data-section">
        <h3>Account Data &amp; Sync</h3>
        <p className="setting-note account-data-environment-note" data-testid="text-data-environment-scope">
          Preview and the published app have separate sign-ins and databases. Profile and message data stays in the environment where it was created; future updates do not move it between them.
        </p>
        <div className="account-data-sync-card">
          <div className="account-data-sync-status" role="status" data-testid="status-bookmark-sync">{bookmarkStatus(bookmarkSync.status)}</div>
          {bookmarkSync.status === "needs-choice" && (
            <>
              <p className="setting-note">Enable sync to merge {bookmarks.length} local items with {bookmarkSync.remoteCount} cloud items. Neither list replaces the other.</p>
              <div className="account-data-actions">
                <button className="account-data-button primary" type="button" data-testid="button-enable-bookmark-sync" onClick={() => void bookmarkSync.enableSync()}>Merge and enable sync</button>
                <button className="account-data-button" type="button" data-testid="button-pause-bookmark-sync" onClick={bookmarkSync.keepLocalOnly}>Not now</button>
              </div>
            </>
          )}
          {bookmarkSync.status === "paused" && <button className="account-data-button" type="button" onClick={bookmarkSync.resumeSync}>Enable bookmark sync</button>}
          {bookmarkSync.status === "error" && <button className="account-data-button" type="button" onClick={bookmarkSync.retry}>Retry bookmark sync</button>}
          <p className="setting-note">Once enabled, bookmarks sync to this signed-in account and merge with changes from other browsers.</p>
        </div>
        <div className="account-data-actions">
          <button className="account-data-button" type="button" data-testid="button-export-bookmarks" onClick={exportBookmarks}>Export bookmarks</button>
          <button className="account-data-button" type="button" data-testid="button-import-bookmarks" onClick={() => bookmarkFileRef.current?.click()}>Import bookmarks</button>
          <input ref={bookmarkFileRef} type="file" accept=".json,application/json" className="account-data-file-input" aria-label="Import bookmark JSON file" onChange={(event) => void importBookmarks(event)} />
          <span className="account-data-count">{bookmarks.length} saved items</span>
        </div>
        {bookmarkError && <p className="account-data-error" role="alert">{bookmarkError}</p>}
      </section>

      <section className="settings-section account-data-section">
        <h3>Website Password Vault</h3>
        <p className="setting-note account-data-encryption-note">
          Logins are encrypted in this browser before cloud sync. TPG cannot read them. Use a separate passphrase of at least 12 characters; if it is lost, the vault cannot be recovered.
        </p>
        {!signedIn ? (
          <p className="account-data-callout">Sign in to create or sync a password vault.</p>
        ) : !vaultLoaded ? (
          <p className="account-data-callout" role="status">Loading encrypted vault…</p>
        ) : (
          <>
            {vaultError && <p className="account-data-error" role="alert" data-testid="text-vault-error">{vaultError}</p>}
            {vaultNotice && <p className="account-data-success" role="status" data-testid="text-vault-success">{vaultNotice}</p>}
            {!vaultRecords ? (
              <div className="account-data-vault-lock">
                <label className="account-data-field">
                  <span>{vault ? "Vault passphrase" : "Create a vault passphrase"}</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    value={passphrase}
                    onChange={(event) => setPassphrase(event.target.value)}
                    data-testid="input-vault-passphrase"
                  />
                </label>
                {!vault && (
                  <label className="account-data-field">
                    <span>Confirm passphrase</span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      minLength={12}
                      value={confirmPassphrase}
                      onChange={(event) => setConfirmPassphrase(event.target.value)}
                      data-testid="input-vault-passphrase-confirm"
                    />
                  </label>
                )}
                <button className="account-data-button primary" type="button" disabled={busy} data-testid="button-unlock-vault" onClick={() => void createOrUnlockVault()}>
                  {busy ? "Working…" : vault ? "Unlock vault" : "Create encrypted vault"}
                </button>
              </div>
            ) : (
              <>
                <div className="account-data-vault-heading">
                  <span>{vaultRecords.length} saved logins · encrypted cloud sync</span>
                  <button className="account-data-button" type="button" data-testid="button-lock-vault" onClick={lockVault}>Lock</button>
                </div>
                {vaultRecords.length > 0 && (
                  <div className="account-data-password-list" data-testid="list-vault-logins">
                    {vaultRecords.map((record) => (
                      <div className="account-data-password-row" key={record.id}>
                        <div><strong>{record.name}</strong><span>{record.username || "No username"} · {record.url}</span></div>
                        <button className="account-data-remove" type="button" aria-label={`Remove ${record.name}`} disabled={busy} onClick={() => void removePassword(record.id)}>Remove</button>
                      </div>
                    ))}
                  </div>
                )}
                <form className="account-data-password-form" onSubmit={(event) => void addPassword(event)}>
                  <label className="account-data-field"><span>Website name</span><input value={formName} maxLength={256} onChange={(event) => setFormName(event.target.value)} required /></label>
                  <label className="account-data-field"><span>Website address</span><input type="url" value={formUrl} maxLength={2048} onChange={(event) => setFormUrl(event.target.value)} placeholder="https://example.com" required /></label>
                  <label className="account-data-field"><span>Username</span><input autoComplete="off" value={formUsername} maxLength={256} onChange={(event) => setFormUsername(event.target.value)} /></label>
                  <label className="account-data-field"><span>Password</span><input type="password" autoComplete="new-password" value={formPassword} maxLength={4096} onChange={(event) => setFormPassword(event.target.value)} required /></label>
                  <label className="account-data-field"><span>Notes (optional)</span><textarea value={formNotes} maxLength={2000} onChange={(event) => setFormNotes(event.target.value)} /></label>
                  <button className="account-data-button primary" type="submit" disabled={busy} data-testid="button-save-vault-login">{busy ? "Saving…" : "Save encrypted login"}</button>
                </form>
              </>
            )}

            <div className="account-data-actions account-data-vault-actions">
              <button className="account-data-button" type="button" disabled={!vault} data-testid="button-export-encrypted-vault" onClick={exportVault}>Export encrypted vault</button>
              <button className="account-data-button" type="button" disabled={!vaultRecords || busy} data-testid="button-import-password-csv" onClick={() => passwordCsvRef.current?.click()}>Import Chrome CSV</button>
              <input ref={passwordCsvRef} type="file" accept=".csv,text/csv" className="account-data-file-input" aria-label="Import Chrome password CSV" onChange={(event) => void importPasswordCsv(event)} />
              <button className="account-data-button" type="button" disabled={busy || Boolean(vault && vaultRecords === null)} data-testid="button-import-encrypted-vault" onClick={() => vaultFileRef.current?.click()}>Import encrypted vault</button>
              <input ref={vaultFileRef} type="file" accept=".json,application/json" className="account-data-file-input" aria-label="Import encrypted password vault" onChange={(event) => void importEncryptedVault(event)} />
              <button className="account-data-button" type="button" disabled={!vaultRecords || busy} onClick={() => void refreshVault()}>Sync now</button>
            </div>
            <label className="account-data-field import-passphrase-field">
              <span>Encrypted file passphrase</span>
              <input type="password" autoComplete="new-password" minLength={12} value={importPassphrase} onChange={(event) => setImportPassphrase(event.target.value)} />
            </label>
            <p className="setting-note">Password CSV files are read locally, then encrypted before upload. Exports contain ciphertext only. Keep a copy of the encrypted export and its passphrase somewhere safe.</p>
            {vault && <button className="danger-btn" type="button" disabled={busy} data-testid="button-delete-vault" onClick={() => void deleteVault()}>Delete encrypted password vault</button>}
          </>
        )}
      </section>
    </>
  );
}
