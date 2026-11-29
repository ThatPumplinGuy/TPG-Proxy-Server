import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { mergeBookmarkSnapshots, mergeBookmarks, validateBookmarkTree } from "./browser-data";
import type { BrowserBookmark } from "./browser-data";

export type BookmarkSyncStatus =
  | "signed-out"
  | "loading"
  | "needs-choice"
  | "paused"
  | "syncing"
  | "synced"
  | "error";

type BookmarkSnapshot = { bookmarks: BrowserBookmark[]; revision: number };
type ApiError = { error?: string };

async function readBookmarks(expectedUserId: string): Promise<BookmarkSnapshot> {
  const response = await fetch("/api/account-data/bookmarks", {
    credentials: "same-origin",
    headers: { "X-Expected-User-Id": expectedUserId },
  });
  if (!response.ok) throw new Error("Cloud bookmarks could not be loaded.");
  const payload = await response.json() as BookmarkSnapshot;
  return {
    bookmarks: validateBookmarkTree(payload.bookmarks),
    revision: Number.isInteger(payload.revision) && payload.revision >= 0 ? payload.revision : 0,
  };
}

async function writeBookmarks(snapshot: BookmarkSnapshot, expectedUserId: string): Promise<BookmarkSnapshot> {
  const response = await fetch("/api/account-data/bookmarks", {
    method: "PUT",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-Expected-User-Id": expectedUserId,
    },
    body: JSON.stringify(snapshot),
  });
  if (response.status === 409) {
    const error = await response.json().catch(() => null) as { error?: string } | null;
    if (error?.error?.includes("another device")) throw new Error("BOOKMARK_CONFLICT");
    throw new Error(error?.error || "The signed-in account changed. Reload before saving.");
  }
  if (!response.ok) throw new Error("Cloud bookmarks could not be saved.");
  const payload = await response.json() as BookmarkSnapshot;
  return {
    bookmarks: validateBookmarkTree(payload.bookmarks),
    revision: payload.revision,
  };
}

function syncPreferenceKey(userId: string): string {
  return `wpv_bookmark_cloud_sync_v1:${userId}`;
}

function bookmarkBaseKey(userId: string): string {
  return `wpv_bookmark_cloud_base_v1:${userId}`;
}

function readBookmarkBase(userId: string): BrowserBookmark[] | null {
  try {
    const raw = localStorage.getItem(bookmarkBaseKey(userId));
    return raw ? validateBookmarkTree(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function saveBookmarkBase(userId: string, entries: BrowserBookmark[]): void {
  try {
    localStorage.setItem(bookmarkBaseKey(userId), JSON.stringify(entries));
  } catch {
    // The account copy remains authoritative if this browser cannot save a base.
  }
}

export function useBookmarkCloudSync(
  signedIn: boolean,
  userId: string | undefined,
  bookmarks: BrowserBookmark[],
  setBookmarks: Dispatch<SetStateAction<BrowserBookmark[]>>,
) {
  const [status, setStatus] = useState<BookmarkSyncStatus>("signed-out");
  const [remoteCount, setRemoteCount] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  const bookmarksRef = useRef(bookmarks);
  const remoteRef = useRef<BrowserBookmark[]>([]);
  const revisionRef = useRef(0);
  const readyUserRef = useRef<string | null>(null);
  const enabledRef = useRef(false);
  const lastSavedSignatureRef = useRef("");
  const pendingSignatureRef = useRef("");
  const serialized = useMemo(() => JSON.stringify(bookmarks), [bookmarks]);

  useEffect(() => {
    bookmarksRef.current = bookmarks;
  }, [bookmarks]);

  const applyMerged = useCallback((
    merged: BrowserBookmark[],
    cloud: BrowserBookmark[],
    revision: number,
  ) => {
    revisionRef.current = revision;
    remoteRef.current = cloud;
    setRemoteCount(cloud.length);
    bookmarksRef.current = merged;
    setBookmarks(merged);
  }, [setBookmarks]);

  const persistCurrent = useCallback(async (user: string, start: BrowserBookmark[]) => {
    let next = start;
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        pendingSignatureRef.current = JSON.stringify(next);
        try {
          const saved = await writeBookmarks({
            bookmarks: next,
            revision: revisionRef.current,
          }, user);
          if (readyUserRef.current !== user) return;
          revisionRef.current = saved.revision;
          remoteRef.current = saved.bookmarks;
          setRemoteCount(saved.bookmarks.length);
          saveBookmarkBase(user, saved.bookmarks);
          lastSavedSignatureRef.current = JSON.stringify(saved.bookmarks);
          pendingSignatureRef.current = "";
          setStatus("synced");
          return;
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "BOOKMARK_CONFLICT") throw error;
          const latest = await readBookmarks(user);
          if (readyUserRef.current !== user) return;
          revisionRef.current = latest.revision;
          remoteRef.current = latest.bookmarks;
          setRemoteCount(latest.bookmarks.length);
          next = mergeBookmarkSnapshots(
            readBookmarkBase(user),
            bookmarksRef.current,
            latest.bookmarks,
          );
          bookmarksRef.current = next;
          setBookmarks(next);
          if (JSON.stringify(next) === JSON.stringify(latest.bookmarks)) {
            saveBookmarkBase(user, latest.bookmarks);
            lastSavedSignatureRef.current = JSON.stringify(latest.bookmarks);
            pendingSignatureRef.current = "";
            setStatus("synced");
            return;
          }
        }
      }
      throw new Error("Bookmarks changed repeatedly on another device. Try syncing again.");
    } catch (error) {
      pendingSignatureRef.current = "";
      throw error;
    }
  }, [setBookmarks]);

  const refresh = useCallback(async () => {
    if (!signedIn || !userId || !enabledRef.current || readyUserRef.current !== userId) return;
    const latest = await readBookmarks(userId);
    if (readyUserRef.current !== userId) return;
    revisionRef.current = latest.revision;
    remoteRef.current = latest.bookmarks;
    setRemoteCount(latest.bookmarks.length);
    const merged = mergeBookmarkSnapshots(
      readBookmarkBase(userId),
      bookmarksRef.current,
      latest.bookmarks,
    );
    bookmarksRef.current = merged;
    setBookmarks(merged);
    if (JSON.stringify(merged) !== JSON.stringify(latest.bookmarks)) {
      setStatus("syncing");
      await persistCurrent(userId, merged);
    } else {
      saveBookmarkBase(userId, latest.bookmarks);
      lastSavedSignatureRef.current = JSON.stringify(latest.bookmarks);
      setStatus("synced");
    }
  }, [persistCurrent, setBookmarks, signedIn, userId]);

  useEffect(() => {
    let cancelled = false;
    readyUserRef.current = null;
    enabledRef.current = false;
    lastSavedSignatureRef.current = "";
    pendingSignatureRef.current = "";
    if (!signedIn || !userId) {
      setStatus("signed-out");
      setRemoteCount(0);
      return () => { cancelled = true; };
    }

    setStatus("loading");
    void readBookmarks(userId)
      .then((snapshot) => {
        if (cancelled) return;
        remoteRef.current = snapshot.bookmarks;
        revisionRef.current = snapshot.revision;
        lastSavedSignatureRef.current = JSON.stringify(snapshot.bookmarks);
        setRemoteCount(snapshot.bookmarks.length);
        const optedIn = localStorage.getItem(syncPreferenceKey(userId)) === "enabled";
        enabledRef.current = optedIn;
        readyUserRef.current = userId;
        if (optedIn) {
          const baseline = readBookmarkBase(userId);
          const merged = baseline
            ? mergeBookmarkSnapshots(baseline, bookmarksRef.current, snapshot.bookmarks)
            : mergeBookmarks(bookmarksRef.current, snapshot.bookmarks);
          applyMerged(merged, snapshot.bookmarks, snapshot.revision);
          if (JSON.stringify(merged) === JSON.stringify(snapshot.bookmarks)) {
            saveBookmarkBase(userId, snapshot.bookmarks);
            setStatus("synced");
          } else {
            setStatus("syncing");
            void persistCurrent(userId, merged).catch(() => setStatus("error"));
          }
        } else {
          setStatus("needs-choice");
        }
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => { cancelled = true; };
  }, [applyMerged, persistCurrent, retryToken, signedIn, userId]);

  useEffect(() => {
    if (!signedIn || !userId || !enabledRef.current || readyUserRef.current !== userId) return;
    if (serialized === lastSavedSignatureRef.current || serialized === pendingSignatureRef.current) return;
    const timer = window.setTimeout(() => {
      setStatus("syncing");
      void persistCurrent(userId, bookmarksRef.current).catch(() => setStatus("error"));
    }, 650);
    return () => window.clearTimeout(timer);
  }, [serialized, persistCurrent, signedIn, userId]);

  useEffect(() => {
    if (!signedIn || !userId || !enabledRef.current || readyUserRef.current !== userId) return;
    const syncWhenVisible = () => {
      if (document.visibilityState === "visible") {
        void refresh().catch(() => setStatus("error"));
      }
    };
    window.addEventListener("focus", syncWhenVisible);
    document.addEventListener("visibilitychange", syncWhenVisible);
    const interval = window.setInterval(syncWhenVisible, 30_000);
    return () => {
      window.removeEventListener("focus", syncWhenVisible);
      document.removeEventListener("visibilitychange", syncWhenVisible);
      window.clearInterval(interval);
    };
  }, [refresh, signedIn, userId, status]);

  const enableSync = useCallback(async () => {
    if (!signedIn || !userId || readyUserRef.current !== userId) return;
    localStorage.setItem(syncPreferenceKey(userId), "enabled");
    enabledRef.current = true;
    const merged = mergeBookmarks(bookmarksRef.current, remoteRef.current);
    bookmarksRef.current = merged;
    setBookmarks(merged);
    if (JSON.stringify(merged) === JSON.stringify(remoteRef.current)) {
      saveBookmarkBase(userId, remoteRef.current);
      setStatus("synced");
      return;
    }
    setStatus("syncing");
    try {
      await persistCurrent(userId, merged);
    } catch {
      setStatus("error");
    }
  }, [persistCurrent, setBookmarks, signedIn, userId]);

  const keepLocalOnly = useCallback(() => {
    if (!signedIn || !userId) return;
    localStorage.setItem(syncPreferenceKey(userId), "paused");
    enabledRef.current = false;
    setStatus("paused");
  }, [signedIn, userId]);

  const resumeSync = useCallback(() => {
    if (!signedIn || !userId) return;
    localStorage.setItem(syncPreferenceKey(userId), "enabled");
    enabledRef.current = true;
    setStatus("loading");
    setRetryToken((current) => current + 1);
  }, [signedIn, userId]);

  const retry = useCallback(() => setRetryToken((current) => current + 1), []);

  return { status, remoteCount, enableSync, keepLocalOnly, resumeSync, retry, refresh };
}
