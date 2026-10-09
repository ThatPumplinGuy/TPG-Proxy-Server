import { createHash } from "node:crypto";
import { clerkClient } from "@clerk/express";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { socialProfilesTable } from "@workspace/db/schema";

export async function ensureSocialProfile(clerkUserId: string) {
  const identity = await clerkClient.users.getUser(clerkUserId);
  const email = identity.emailAddresses.find(
    (address) => address.id === identity.primaryEmailAddressId,
  )?.emailAddress;
  if (!email) {
    throw new Error("Your sign-in provider did not supply a primary email address.");
  }

  const displayName =
    [identity.firstName, identity.lastName].filter(Boolean).join(" ").trim() ||
    email.split("@")[0] ||
    "Member";
  const [existing] = await db
    .select()
    .from(socialProfilesTable)
    .where(eq(socialProfilesTable.clerkId, clerkUserId))
    .limit(1);

  if (existing) {
    const [updated] = await db
      .update(socialProfilesTable)
      .set({ email, updatedAt: new Date() })
      .where(eq(socialProfilesTable.id, existing.id))
      .returning();
    return updated;
  }

  const base = (email.split("@")[0] ?? "member")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 19) || "member";
  const suffix = createHash("sha256").update(clerkUserId).digest("hex").slice(0, 10);
  const [created] = await db
    .insert(socialProfilesTable)
    .values({
      clerkId: clerkUserId,
      email,
      displayName,
      username: `${base}-${suffix}`,
    })
    .returning();
  return created;
}
