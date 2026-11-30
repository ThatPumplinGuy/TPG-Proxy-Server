import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeBookmarks,
  mergeBookmarkSnapshots,
  mergePasswordRecords,
  parseBookmarkExport,
  parseChromePasswordCsv,
} from "./browser-data.ts";
import {
  decryptPasswordVault,
  encryptPasswordVault,
  parseEncryptedVaultExport,
} from "./password-vault.ts";
import { expectedAccountMatches } from "../../../api-server/src/lib/account-data-security.ts";
import { isAuthFlowUrl, isGoogleAuthHost } from "./proxy-auth.ts";

test("provider login entry points retain native popup behavior", () => {
  for (const url of [
    "https://login.live.com/",
    "https://login.microsoftonline.com/",
    "https://auth.google.com/",
    "https://accounts.google.com/",
  ]) {
    assert.equal(isAuthFlowUrl(url, "https://example.com/"), true, url);
  }
  assert.equal(
    isAuthFlowUrl("https://www.google.com/search?q=login", "https://example.com/"),
    false,
  );
  assert.equal(isGoogleAuthHost("auth.google.com"), true);
  assert.equal(isGoogleAuthHost("https://accounts.google.com/"), true);
  assert.equal(isGoogleAuthHost("https://www.google.com/"), false);
});

test("bookmark merging keeps both device lists and merges matching folders", () => {
  const local = [{
    id: "folder",
    type: "folder",
    title: "Saved",
    children: [{ id: "one", type: "link", title: "One", url: "https://one.example/" }],
  }];
  const cloud = [{
    id: "folder",
    type: "folder",
    title: "Saved",
    children: [{ id: "two", type: "link", title: "Two", url: "https://two.example/" }],
  }];
  const merged = mergeBookmarks(local, cloud);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].children.map((item) => item.id), ["one", "two"]);
});

test("bookmark merging preserves conflicting edits rather than overwriting", () => {
  const merged = mergeBookmarks(
    [{ id: "same", type: "link", title: "Local title", url: "https://local.example/" }],
    [{ id: "same", type: "link", title: "Cloud title", url: "https://cloud.example/" }],
  );
  assert.equal(merged.length, 2);
  assert.deepEqual(new Set(merged.map((item) => item.title)), new Set(["Local title", "Cloud title"]));
});

test("bookmark sync propagates deletions and merges independent additions", () => {
  const base = [
    { id: "keep", type: "link", title: "Keep", url: "https://keep.example/" },
    { id: "remove", type: "link", title: "Remove", url: "https://remove.example/" },
  ];
  const local = [
    ...base.filter((item) => item.id === "keep"),
    { id: "local", type: "link", title: "Local", url: "https://local.example/" },
  ];
  const cloud = [
    ...base,
    { id: "cloud", type: "link", title: "Cloud", url: "https://cloud.example/" },
  ];
  const merged = mergeBookmarkSnapshots(base, local, cloud);
  assert.deepEqual(new Set(merged.map((item) => item.id)), new Set(["keep", "local", "cloud"]));
});

test("bookmark sync keeps a remote edit when the local copy was deleted", () => {
  const base = [{ id: "same", type: "link", title: "Old", url: "https://site.example/old" }];
  const cloud = [{ id: "same", type: "link", title: "Updated", url: "https://site.example/new" }];
  assert.deepEqual(mergeBookmarkSnapshots(base, [], cloud), cloud);
});

test("bookmark import validates URLs and rejects executable schemes", () => {
  assert.deepEqual(
    parseBookmarkExport(JSON.stringify({ version: 1, bookmarks: [
      { id: "ok", type: "link", title: "Safe", url: "https://safe.example/" },
    ] })).map((item) => item.url),
    ["https://safe.example/"],
  );
  assert.throws(
    () => parseBookmarkExport(JSON.stringify([
      { id: "bad", type: "link", title: "Bad", url: "javascript:alert(1)" },
    ])),
    /HTTP or HTTPS/,
  );
});

test("Chrome password CSV parsing handles quoted commas without losing fields", () => {
  const records = parseChromePasswordCsv(
    'name,url,username,password,note\r\n"Work, email",https://mail.example/,jay,"p,a""ss","line one, line two"\r\n',
  );
  assert.equal(records.length, 1);
  assert.equal(records[0].name, "Work, email");
  assert.equal(records[0].password, 'p,a"ss');
  assert.equal(records[0].notes, "line one, line two");
});

test("password record merge keeps divergent records", () => {
  const merged = mergePasswordRecords(
    [{ id: "one", name: "Mail", url: "https://mail.example/", username: "jay", password: "old" }],
    [{ id: "one", name: "Mail", url: "https://mail.example/", username: "jay", password: "new" }],
  );
  assert.equal(merged.length, 2);
  assert.deepEqual(new Set(merged.map((item) => item.password)), new Set(["old", "new"]));
});

test("account writes only accept the identity that authenticated the request", () => {
  assert.equal(expectedAccountMatches("user-live-1", "user-live-1"), true);
  assert.equal(expectedAccountMatches("user-live-1", "user-live-2"), false);
  assert.equal(expectedAccountMatches("user-live-1", undefined), false);
  assert.equal(expectedAccountMatches(undefined, "user-live-1"), false);
});

test("password vault encrypts records before cloud transport and checks passphrases", async () => {
  const passphrase = "correct horse battery staple";
  const record = {
    id: "vault-one",
    name: "Example",
    url: "https://example.com/",
    username: "member",
    password: "not-for-the-server",
  };
  const envelope = await encryptPasswordVault([record], passphrase);
  assert.equal(JSON.stringify(envelope).includes(record.password), false);
  assert.deepEqual(await decryptPasswordVault(envelope, passphrase), [record]);
  await assert.rejects(
    () => decryptPasswordVault(envelope, "wrong passphrase"),
    /Could not unlock/,
  );
  assert.deepEqual(
    parseEncryptedVaultExport({ format: "tpg-password-vault", vault: envelope }),
    envelope,
  );
});
