export type BrowserBookmark = {
  id: string;
  type: "folder" | "link";
  title: string;
  url?: string;
  children?: BrowserBookmark[];
};

export type PasswordRecord = {
  id: string;
  name: string;
  url: string;
  username: string;
  password: string;
  notes?: string;
};

const MAX_BOOKMARKS = 5000;
const MAX_BOOKMARK_FILE_BYTES = 2_000_000;
const MAX_PASSWORD_CSV_BYTES = 2_000_000;
const MAX_PASSWORD_RECORDS = 10_000;

function bookmarkUrlKey(value?: string): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    return `${url.origin.toLowerCase()}${url.pathname}${url.search}${url.hash}`;
  } catch {
    return value.trim().toLowerCase();
  }
}

function bookmarkContentKey(item: BrowserBookmark): string | null {
  return item.type === "link"
    ? `link:${bookmarkUrlKey(item.url)}:${item.title.trim().toLocaleLowerCase()}`
    : null;
}

function cloneBookmark(item: BrowserBookmark): BrowserBookmark {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    ...(item.url === undefined ? {} : { url: item.url }),
    ...(item.children ? { children: item.children.map(cloneBookmark) } : {}),
  };
}

function uniqueCopyId(originalId: string, used: Set<string>): string {
  let suffix = 1;
  let candidate = `${originalId}-copy`;
  while (used.has(candidate)) {
    suffix += 1;
    candidate = `${originalId}-copy-${suffix}`;
  }
  return candidate;
}

function markBookmarkIds(item: BrowserBookmark, used: Set<string>): void {
  used.add(item.id);
  item.children?.forEach((child) => markBookmarkIds(child, used));
}

function mergeLevel(
  first: BrowserBookmark[],
  second: BrowserBookmark[],
  usedIds: Set<string>,
): BrowserBookmark[] {
  const result = first.map(cloneBookmark);
  const idIndex = new Map(result.map((item, index) => [item.id, index]));
  const contentKeys = new Set(
    result.map(bookmarkContentKey).filter((key): key is string => key !== null),
  );

  for (const incoming of second) {
    const existingIndex = idIndex.get(incoming.id);
    if (existingIndex !== undefined) {
      const existing = result[existingIndex];
      if (
        existing.type === "folder" &&
        incoming.type === "folder" &&
        existing.title.trim().toLocaleLowerCase() === incoming.title.trim().toLocaleLowerCase()
      ) {
        const mergedChildren = mergeLevel(
          existing.children ?? [],
          incoming.children ?? [],
          usedIds,
        );
        result[existingIndex] = { ...existing, children: mergedChildren };
        continue;
      }
      const sameRecord = existing.type === incoming.type
        && existing.title === incoming.title
        && existing.url === incoming.url;
      if (sameRecord) continue;

      // Both devices edited the same item differently. Keep both copies rather
      // than silently replacing one device's version with the other.
      const copy = cloneBookmark(incoming);
      copy.id = uniqueCopyId(incoming.id, usedIds);
      markBookmarkIds(copy, usedIds);
      result.push(copy);
      idIndex.set(copy.id, result.length - 1);
      const copyKey = bookmarkContentKey(copy);
      if (copyKey) contentKeys.add(copyKey);
      continue;
    }

    const contentKey = bookmarkContentKey(incoming);
    if (contentKey && contentKeys.has(contentKey)) continue;
    const copy = cloneBookmark(incoming);
    if (usedIds.has(copy.id)) {
      copy.id = uniqueCopyId(copy.id, usedIds);
    }
    markBookmarkIds(copy, usedIds);
    result.push(copy);
    idIndex.set(copy.id, result.length - 1);
    if (contentKey) contentKeys.add(contentKey);
  }
  return result;
}

export function mergeBookmarks(
  local: BrowserBookmark[],
  cloud: BrowserBookmark[],
): BrowserBookmark[] {
  const usedIds = new Set<string>();
  local.forEach((entry) => markBookmarkIds(entry, usedIds));
  return mergeLevel(local, cloud, usedIds);
}

type FlatBookmark = {
  id: string;
  type: "folder" | "link";
  title: string;
  url?: string;
  parentId: string | null;
  position: number;
};

function flattenBookmarks(
  entries: BrowserBookmark[],
  parentId: string | null = null,
  result = new Map<string, FlatBookmark>(),
): Map<string, FlatBookmark> {
  entries.forEach((entry, position) => {
    const { children, ...fields } = entry;
    result.set(entry.id, { ...fields, parentId, position });
    if (children) flattenBookmarks(children, entry.id, result);
  });
  return result;
}

function sameBookmarkVersion(
  first?: FlatBookmark,
  second?: FlatBookmark,
): boolean {
  return Boolean(first && second
    && first.type === second.type
    && first.title === second.title
    && first.url === second.url
    && first.parentId === second.parentId);
}

export function mergeBookmarkSnapshots(
  base: BrowserBookmark[] | null,
  local: BrowserBookmark[],
  cloud: BrowserBookmark[],
): BrowserBookmark[] {
  if (!base) return mergeBookmarks(local, cloud);
  const baseById = flattenBookmarks(base);
  const localById = flattenBookmarks(local);
  const cloudById = flattenBookmarks(cloud);
  const merged = new Map<string, FlatBookmark>();
  const usedIds = new Set([...baseById.keys(), ...localById.keys(), ...cloudById.keys()]);
  const ids = new Set([...baseById.keys(), ...localById.keys(), ...cloudById.keys()]);

  const add = (entry: FlatBookmark, newId = entry.id) => {
    merged.set(newId, { ...entry, id: newId });
  };

  for (const id of ids) {
    const baseline = baseById.get(id);
    const localEntry = localById.get(id);
    const cloudEntry = cloudById.get(id);

    if (!baseline) {
      if (localEntry && cloudEntry) {
        if (sameBookmarkVersion(localEntry, cloudEntry)) {
          add(localEntry);
        } else {
          add(localEntry);
          if (localEntry.type === "link" && cloudEntry.type === "link") {
            const copyId = uniqueCopyId(cloudEntry.id, usedIds);
            usedIds.add(copyId);
            add(cloudEntry, copyId);
          } else if (cloudEntry.type === "link") {
            const copyId = uniqueCopyId(cloudEntry.id, usedIds);
            usedIds.add(copyId);
            add(cloudEntry, copyId);
          }
        }
      } else if (localEntry) {
        add(localEntry);
      } else if (cloudEntry) {
        add(cloudEntry);
      }
      continue;
    }

    if (!localEntry && !cloudEntry) continue;
    if (!localEntry && cloudEntry) {
      if (!sameBookmarkVersion(cloudEntry, baseline)) add(cloudEntry);
      continue;
    }
    if (localEntry && !cloudEntry) {
      if (!sameBookmarkVersion(localEntry, baseline)) add(localEntry);
      continue;
    }
    if (!localEntry || !cloudEntry) continue;

    const localChanged = !sameBookmarkVersion(localEntry, baseline);
    const cloudChanged = !sameBookmarkVersion(cloudEntry, baseline);
    if (!localChanged) {
      add(cloudEntry);
    } else if (!cloudChanged || sameBookmarkVersion(localEntry, cloudEntry)) {
      add(localEntry);
    } else if (localEntry.type === "link" && cloudEntry.type === "link") {
      add(localEntry);
      const copyId = uniqueCopyId(cloudEntry.id, usedIds);
      usedIds.add(copyId);
      add(cloudEntry, copyId);
    } else {
      // Folder contents are merged independently by id. Keep the local folder
      // name/position while retaining added or changed child entries.
      add(localEntry);
    }
  }

  const childrenByParent = new Map<string | null, FlatBookmark[]>();
  for (const entry of merged.values()) {
    let parent = entry.parentId && merged.get(entry.parentId)?.type === "folder"
      ? entry.parentId
      : null;
    const ancestors = new Set([entry.id]);
    let cursor = parent;
    while (cursor) {
      if (ancestors.has(cursor)) {
        parent = null;
        break;
      }
      ancestors.add(cursor);
      cursor = merged.get(cursor)?.parentId ?? null;
    }
    const siblings = childrenByParent.get(parent) ?? [];
    siblings.push({ ...entry, parentId: parent });
    childrenByParent.set(parent, siblings);
  }

  const buildLevel = (parentId: string | null, ancestors: Set<string>): BrowserBookmark[] => {
    const siblings = childrenByParent.get(parentId) ?? [];
    siblings.sort((first, second) => first.position - second.position || first.id.localeCompare(second.id));
    return siblings.map((entry) => {
      const { parentId: _parentId, position: _position, ...fields } = entry;
      if (entry.type !== "folder") return fields;
      if (ancestors.has(entry.id)) {
        return { ...fields, children: [] };
      }
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(entry.id);
      return { ...fields, children: buildLevel(entry.id, nextAncestors) };
    });
  };

  return buildLevel(null, new Set());
}

export function validateBookmarkTree(value: unknown): BrowserBookmark[] {
  if (!Array.isArray(value)) throw new Error("The bookmark file must contain a list.");
  let nodeCount = 0;

  const parse = (item: unknown, depth: number): BrowserBookmark => {
    nodeCount += 1;
    if (nodeCount > MAX_BOOKMARKS || depth > 20) {
      throw new Error("The bookmark file has too many items or nested folders.");
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("The bookmark file contains an invalid item.");
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.title !== "string" ||
      !record.title.trim() ||
      record.title.length > 256 ||
      (record.type !== "folder" && record.type !== "link")
    ) {
      throw new Error("Each bookmark needs a name and a valid type.");
    }
    const id = typeof record.id === "string" && record.id.length <= 128
      ? record.id
      : crypto.randomUUID();
    if (record.type === "link") {
      if (typeof record.url !== "string" || record.url.length > 2048) {
        throw new Error("A saved link has an invalid address.");
      }
      let parsed: URL;
      try {
        parsed = new URL(record.url);
      } catch {
        throw new Error("A saved link has an invalid address.");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Bookmarks can only use HTTP or HTTPS addresses.");
      }
      return { id, type: "link", title: record.title.trim(), url: parsed.href };
    }
    const children = record.children === undefined ? [] : record.children;
    if (!Array.isArray(children)) throw new Error("A bookmark folder has invalid contents.");
    return {
      id,
      type: "folder",
      title: record.title.trim(),
      children: children.map((child) => parse(child, depth + 1)),
    };
  };

  return value.map((item) => parse(item, 0));
}

export function parseBookmarkExport(text: string): BrowserBookmark[] {
  if (new TextEncoder().encode(text).length > MAX_BOOKMARK_FILE_BYTES) {
    throw new Error("The bookmark file is too large.");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Choose a valid TPG bookmark JSON file.");
  }
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "bookmarks" in value
  ) {
    value = (value as { bookmarks: unknown }).bookmarks;
  }
  return validateBookmarkTree(value);
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"' && cell.length === 0) {
      quoted = true;
    } else if (character === ",") {
      row.push(cell);
      cell = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  if (quoted) throw new Error("The password CSV has an unfinished quoted field.");
  row.push(cell);
  if (row.some((value) => value.length > 0)) rows.push(row);
  return rows;
}

export function parseChromePasswordCsv(text: string): PasswordRecord[] {
  if (new TextEncoder().encode(text).length > MAX_PASSWORD_CSV_BYTES) {
    throw new Error("The password CSV is too large.");
  }
  const rows = parseCsvRows(text);
  if (rows.length < 2) throw new Error("The password CSV has no saved logins.");
  const headers = rows[0].map((value) => value.trim().toLowerCase());
  const indexes = {
    name: headers.indexOf("name"),
    url: headers.indexOf("url"),
    username: headers.indexOf("username"),
    password: headers.indexOf("password"),
    notes: headers.indexOf("note"),
  };
  if (indexes.url < 0 || indexes.username < 0 || indexes.password < 0) {
    throw new Error("Use a Chrome password CSV with url, username, and password columns.");
  }
  if (rows.length - 1 > MAX_PASSWORD_RECORDS) {
    throw new Error("The password CSV has too many saved logins.");
  }

  const records: PasswordRecord[] = [];
  for (const row of rows.slice(1)) {
    const field = (index: number) => index >= 0 ? row[index] ?? "" : "";
    const url = field(indexes.url).trim();
    const username = field(indexes.username).trim();
    const password = field(indexes.password);
    if (!url && !username && !password) continue;
    if (!url || !password || url.length > 2048 || username.length > 256 || password.length > 4096) {
      throw new Error("A password CSV row is missing a required value or is too long.");
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error("A password CSV row contains an invalid website address.");
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error("Imported logins must use HTTP or HTTPS websites.");
    }
    const name = field(indexes.name).trim() || parsedUrl.hostname;
    const notes = field(indexes.notes).trim();
    if (name.length > 256 || notes.length > 2000) {
      throw new Error("A password CSV row has a name or note that is too long.");
    }
    records.push({
      id: crypto.randomUUID(),
      name,
      url: parsedUrl.href,
      username,
      password,
      ...(notes ? { notes } : {}),
    });
  }
  if (!records.length) throw new Error("The password CSV has no valid saved logins.");
  return records;
}

export function mergePasswordRecords(
  local: PasswordRecord[],
  remote: PasswordRecord[],
): PasswordRecord[] {
  const merged = local.map((item) => ({ ...item }));
  const seenIds = new Map(merged.map((item) => [item.id, item]));
  const exactKeys = new Set(
    merged.map((item) => `${item.url}\n${item.username}\n${item.password}\n${item.name}`),
  );

  for (const item of remote) {
    const existing = seenIds.get(item.id);
    if (existing) {
      const same = existing.name === item.name
        && existing.url === item.url
        && existing.username === item.username
        && existing.password === item.password
        && existing.notes === item.notes;
      if (same) continue;
      const copy = { ...item, id: crypto.randomUUID() };
      merged.push(copy);
      seenIds.set(copy.id, copy);
      continue;
    }
    const key = `${item.url}\n${item.username}\n${item.password}\n${item.name}`;
    if (exactKeys.has(key)) continue;
    const copy = { ...item };
    merged.push(copy);
    seenIds.set(copy.id, copy);
    exactKeys.add(key);
  }
  return merged;
}
