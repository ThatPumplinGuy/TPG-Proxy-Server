import { Router, type RequestHandler } from "express";
import { getAuth } from "@clerk/express";
import {
  CreateGroupConversationBody,
  CreateGroupConversationResponse,
  GetGroupConversationMessagesParams,
  GetGroupConversationMessagesQueryParams,
  GetGroupConversationMessagesResponse,
  GetConversationMessagesParams,
  GetConversationMessagesQueryParams,
  GetConversationMessagesResponse,
  GetMySocialProfileResponse,
  ListGroupConversationsResponse,
  GetSocialUserAvatarParams,
  ListConversationsResponse,
  ListFriendRequestsQueryParams,
  ListFriendRequestsResponse,
  ListFriendsResponse,
  RemoveFriendParams,
  RemoveFriendResponse,
  RespondToFriendRequestBody,
  RespondToFriendRequestParams,
  RespondToFriendRequestResponse,
  SearchSocialUsersQueryParams,
  SearchSocialUsersResponse,
  SendFriendRequestBody,
  SendFriendRequestResponse,
  SendGroupConversationMessageBody,
  SendGroupConversationMessageParams,
  SendGroupConversationMessageResponse,
  SendMessageBody,
  SendMessageParams,
  SendMessageResponse,
  UpdateMySocialProfileBody,
} from "@workspace/api-zod";
import { db } from "@workspace/db";
import {
  conversationsTable,
  directMessagesTable,
  friendRequestsTable,
  groupConversationMembersTable,
  groupConversationsTable,
  groupMessagesTable,
  socialProfilesTable,
} from "@workspace/db/schema";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { pipeline } from "node:stream/promises";
import { ensureSocialProfile } from "../lib/social-profile";
import { getPrivateObjectFile, isOwnedAvatarUpload } from "../lib/object-storage";

const router = Router();
type Profile = typeof socialProfilesTable.$inferSelect;

function publicProfile(profile: Profile) {
  return {
    id: profile.id,
    username: profile.username,
    displayName: profile.displayName,
    avatarUrl: profile.avatarObjectPath
      ? `/api/social/users/${profile.id}/avatar`
      : null,
  };
}

function requestProfile(
  request: typeof friendRequestsTable.$inferSelect,
  direction: "incoming" | "outgoing",
  profile: Profile,
) {
  return {
    id: request.id,
    direction,
    status: request.status as "pending" | "accepted" | "declined",
    createdAt: request.createdAt,
    user: publicProfile(profile),
  };
}

const requireSocialProfile: RequestHandler = (req, res, next) => {
  const { userId } = getAuth(req);
  if (!userId) {
    res.status(401).json({ error: "Sign in is required." });
    return;
  }
  void ensureSocialProfile(userId)
    .then((profile) => {
      res.locals.socialProfile = profile;
      next();
    })
    .catch(next);
};

async function areFriends(firstId: string, secondId: string): Promise<boolean> {
  const [request] = await db
    .select({ id: friendRequestsTable.id })
    .from(friendRequestsTable)
    .where(
      and(
        eq(friendRequestsTable.status, "accepted"),
        or(
          and(
            eq(friendRequestsTable.requesterId, firstId),
            eq(friendRequestsTable.recipientId, secondId),
          ),
          and(
            eq(friendRequestsTable.requesterId, secondId),
            eq(friendRequestsTable.recipientId, firstId),
          ),
        ),
      ),
    )
    .limit(1);
  return Boolean(request);
}

async function getOrCreateConversation(firstId: string, secondId: string) {
  const [userOneId, userTwoId] = [firstId, secondId].sort();
  const [inserted] = await db
    .insert(conversationsTable)
    .values({ userOneId, userTwoId })
    .onConflictDoNothing({
      target: [conversationsTable.userOneId, conversationsTable.userTwoId],
    })
    .returning();
  if (inserted) return inserted;

  const [existing] = await db
    .select()
    .from(conversationsTable)
    .where(
      and(
        eq(conversationsTable.userOneId, userOneId),
        eq(conversationsTable.userTwoId, userTwoId),
      ),
    )
    .limit(1);
  if (!existing) throw new Error("Could not create the friend conversation.");
  return existing;
}

async function getGroupConversationForUser(
  conversationId: string,
  userId: string,
) {
  const [conversation] = await db
    .select()
    .from(groupConversationsTable)
    .innerJoin(
      groupConversationMembersTable,
      and(
        eq(groupConversationMembersTable.conversationId, groupConversationsTable.id),
        eq(groupConversationMembersTable.userId, userId),
      ),
    )
    .where(eq(groupConversationsTable.id, conversationId))
    .limit(1);
  if (!conversation) return null;

  const [memberRows, latestMessages, unreadRows] = await Promise.all([
    db
      .select({ profile: socialProfilesTable })
      .from(groupConversationMembersTable)
      .innerJoin(
        socialProfilesTable,
        eq(groupConversationMembersTable.userId, socialProfilesTable.id),
      )
      .where(eq(groupConversationMembersTable.conversationId, conversationId))
      .orderBy(asc(socialProfilesTable.displayName)),
    db
      .select()
      .from(groupMessagesTable)
      .where(eq(groupMessagesTable.conversationId, conversationId))
      .orderBy(desc(groupMessagesTable.createdAt), desc(groupMessagesTable.id))
      .limit(1),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(groupMessagesTable)
      .innerJoin(
        groupConversationMembersTable,
        and(
          eq(groupConversationMembersTable.conversationId, groupMessagesTable.conversationId),
          eq(groupConversationMembersTable.userId, userId),
        ),
      )
      .where(
        and(
          eq(groupMessagesTable.conversationId, conversationId),
          ne(groupMessagesTable.senderId, userId),
          or(
            isNull(groupConversationMembersTable.lastReadAt),
            gt(groupMessagesTable.createdAt, groupConversationMembersTable.lastReadAt),
          ),
        ),
      ),
  ]);
  const sender = latestMessages[0]
    ? memberRows.find(({ profile }) => profile.id === latestMessages[0].senderId)?.profile
    : undefined;

  return {
    id: conversation.group_conversations.id,
    name: conversation.group_conversations.name,
    members: memberRows.map(({ profile }) => publicProfile(profile)),
    latestMessage:
      latestMessages[0] && sender
        ? {
            id: latestMessages[0].id,
            content: latestMessages[0].content,
            createdAt: latestMessages[0].createdAt,
            sender: publicProfile(sender),
          }
        : null,
    unreadCount: Number(unreadRows[0]?.count ?? 0),
    updatedAt: conversation.group_conversations.updatedAt,
  };
}

async function formatGroupMessage(message: typeof groupMessagesTable.$inferSelect) {
  const [sender] = await db
    .select()
    .from(socialProfilesTable)
    .where(eq(socialProfilesTable.id, message.senderId))
    .limit(1);
  if (!sender) return null;
  return {
    id: message.id,
    conversationId: message.conversationId,
    sender: publicProfile(sender),
    content: message.content,
    createdAt: message.createdAt,
  };
}

router.use("/social", requireSocialProfile);

router.get("/social/me", (_req, res) => {
  const profile = res.locals.socialProfile as Profile;
  res.json(
    GetMySocialProfileResponse.parse({
      ...publicProfile(profile),
      email: profile.email,
      createdAt: profile.createdAt,
    }),
  );
});

router.patch("/social/me", async (req, res) => {
  const body = UpdateMySocialProfileBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enter a valid display name and username." });
    return;
  }

  const profile = res.locals.socialProfile as Profile;
  const username = body.data.username.trim().toLowerCase();
  const displayName = body.data.displayName.trim().replace(/\s+/g, " ");
  if (
    username.length < 3 ||
    displayName.length < 2 ||
    displayName.length > 100
  ) {
    res.status(400).json({ error: "Enter a valid display name and username." });
    return;
  }

  try {
    const [updated] = await db
      .update(socialProfilesTable)
      .set({ username, displayName, updatedAt: new Date() })
      .where(eq(socialProfilesTable.id, profile.id))
      .returning();
    res.json(
      GetMySocialProfileResponse.parse({
        ...publicProfile(updated),
        email: updated.email,
        createdAt: updated.createdAt,
      }),
    );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      res.status(409).json({ error: "That username is already in use." });
      return;
    }
    throw error;
  }
});

router.get("/social/users", async (req, res) => {
  const query = SearchSocialUsersQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: "Search must contain between 2 and 40 characters." });
    return;
  }
  const profile = res.locals.socialProfile as Profile;
  const escapedQuery = query.data.q.replace(/[\\%_]/g, "\\$&");
  const pattern = `%${escapedQuery}%`;
  const matches = await db
    .select()
    .from(socialProfilesTable)
    .where(
      and(
        ne(socialProfilesTable.id, profile.id),
        or(
          sql`${socialProfilesTable.username} ILIKE ${pattern}`,
          sql`${socialProfilesTable.displayName} ILIKE ${pattern}`,
        ),
      ),
    )
    .orderBy(asc(socialProfilesTable.displayName))
    .limit(30);
  res.json(SearchSocialUsersResponse.parse(matches.map(publicProfile)));
});

router.get("/social/friends", async (_req, res) => {
  const profile = res.locals.socialProfile as Profile;
  const relations = await db
    .select()
    .from(friendRequestsTable)
    .where(
      and(
        eq(friendRequestsTable.status, "accepted"),
        or(
          eq(friendRequestsTable.requesterId, profile.id),
          eq(friendRequestsTable.recipientId, profile.id),
        ),
      ),
    );
  const friendIds = relations.map((relation) =>
    relation.requesterId === profile.id
      ? relation.recipientId
      : relation.requesterId,
  );
  if (!friendIds.length) {
    res.json(ListFriendsResponse.parse([]));
    return;
  }
  const friends = await db
    .select()
    .from(socialProfilesTable)
    .where(inArray(socialProfilesTable.id, friendIds))
    .orderBy(asc(socialProfilesTable.displayName));
  res.json(ListFriendsResponse.parse(friends.map(publicProfile)));
});

router.delete("/social/friends/:userId", async (req, res) => {
  const params = RemoveFriendParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid friend identifier." });
    return;
  }
  const profile = res.locals.socialProfile as Profile;
  const friendId = params.data.userId;
  const removed = await db
    .delete(friendRequestsTable)
    .where(
      and(
        eq(friendRequestsTable.status, "accepted"),
        or(
          and(
            eq(friendRequestsTable.requesterId, profile.id),
            eq(friendRequestsTable.recipientId, friendId),
          ),
          and(
            eq(friendRequestsTable.requesterId, friendId),
            eq(friendRequestsTable.recipientId, profile.id),
          ),
        ),
      ),
    )
    .returning({ id: friendRequestsTable.id });
  if (!removed.length) {
    res.status(404).json({ error: "Friend not found." });
    return;
  }
  res.json(RemoveFriendResponse.parse({ success: true }));
});

router.get("/social/friend-requests", async (req, res) => {
  const query = ListFriendRequestsQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: "Direction must be incoming or outgoing." });
    return;
  }
  const profile = res.locals.socialProfile as Profile;
  const incoming = query.data.direction === "incoming";
  const requests = await db
    .select()
    .from(friendRequestsTable)
    .where(
      and(
        eq(friendRequestsTable.status, "pending"),
        eq(
          incoming ? friendRequestsTable.recipientId : friendRequestsTable.requesterId,
          profile.id,
        ),
      ),
    )
    .orderBy(desc(friendRequestsTable.createdAt));
  if (!requests.length) {
    res.json(ListFriendRequestsResponse.parse([]));
    return;
  }
  const otherIds = requests.map((request) =>
    incoming ? request.requesterId : request.recipientId,
  );
  const users = await db
    .select()
    .from(socialProfilesTable)
    .where(inArray(socialProfilesTable.id, otherIds));
  const userById = new Map(users.map((user) => [user.id, user]));
  const response = requests.flatMap((request) => {
    const userId = incoming ? request.requesterId : request.recipientId;
    const user = userById.get(userId);
    return user ? [requestProfile(request, query.data.direction, user)] : [];
  });
  res.json(ListFriendRequestsResponse.parse(response));
});

router.post("/social/friend-requests", async (req, res) => {
  const body = SendFriendRequestBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Choose a valid user to add." });
    return;
  }
  const profile = res.locals.socialProfile as Profile;
  const recipientId = body.data.userId;
  if (recipientId === profile.id) {
    res.status(400).json({ error: "You cannot send yourself a friend request." });
    return;
  }
  const [recipient] = await db
    .select()
    .from(socialProfilesTable)
    .where(eq(socialProfilesTable.id, recipientId))
    .limit(1);
  if (!recipient) {
    res.status(404).json({ error: "User not found." });
    return;
  }

  const relations = await db
    .select()
    .from(friendRequestsTable)
    .where(
      or(
        and(
          eq(friendRequestsTable.requesterId, profile.id),
          eq(friendRequestsTable.recipientId, recipientId),
        ),
        and(
          eq(friendRequestsTable.requesterId, recipientId),
          eq(friendRequestsTable.recipientId, profile.id),
        ),
      ),
    );
  const outgoing = relations.find((request) => request.requesterId === profile.id);
  const incoming = relations.find((request) => request.requesterId === recipientId);
  if (outgoing?.status === "pending" || outgoing?.status === "accepted" ||
      incoming?.status === "pending" || incoming?.status === "accepted") {
    res.status(400).json({ error: "A friend request or friendship already exists." });
    return;
  }

  const [request] = outgoing?.status === "declined"
    ? await db
        .update(friendRequestsTable)
        .set({ status: "pending", createdAt: new Date(), updatedAt: new Date() })
        .where(eq(friendRequestsTable.id, outgoing.id))
        .returning()
    : await db
        .insert(friendRequestsTable)
        .values({ requesterId: profile.id, recipientId })
        .returning();
  res.status(201).json(
    SendFriendRequestResponse.parse(requestProfile(request, "outgoing", recipient)),
  );
});

router.patch("/social/friend-requests/:requestId", async (req, res) => {
  const params = RespondToFriendRequestParams.safeParse(req.params);
  const body = RespondToFriendRequestBody.safeParse(req.body);
  if (!params.success || !body.success) {
    res.status(400).json({ error: "Invalid friend-request decision." });
    return;
  }
  const profile = res.locals.socialProfile as Profile;
  const [request] = await db
    .select()
    .from(friendRequestsTable)
    .where(
      and(
        eq(friendRequestsTable.id, params.data.requestId),
        eq(friendRequestsTable.recipientId, profile.id),
        eq(friendRequestsTable.status, "pending"),
      ),
    )
    .limit(1);
  if (!request) {
    res.status(404).json({ error: "Pending friend request not found." });
    return;
  }

  const nextStatus = body.data.action === "accept" ? "accepted" : "declined";
  const updatedRequest = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(friendRequestsTable)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(
        and(
          eq(friendRequestsTable.id, request.id),
          eq(friendRequestsTable.status, "pending"),
        ),
      )
      .returning();
    if (!updated) return undefined;
    if (nextStatus === "accepted") {
      const [userOneId, userTwoId] = [request.requesterId, request.recipientId].sort();
      await tx
        .insert(conversationsTable)
        .values({ userOneId, userTwoId })
        .onConflictDoNothing({
          target: [conversationsTable.userOneId, conversationsTable.userTwoId],
        });
    }
    return updated;
  });
  if (!updatedRequest) {
    res.status(400).json({ error: "This friend request has already been handled." });
    return;
  }
  const [requester] = await db
    .select()
    .from(socialProfilesTable)
    .where(eq(socialProfilesTable.id, request.requesterId))
    .limit(1);
  if (!requester) {
    res.status(404).json({ error: "The requesting user no longer exists." });
    return;
  }
  res.json(
    RespondToFriendRequestResponse.parse(
      requestProfile(updatedRequest, "incoming", requester),
    ),
  );
});

router.get("/social/group-conversations", async (_req, res) => {
  const profile = res.locals.socialProfile as Profile;
  const rows = await db
    .select({ conversationId: groupConversationMembersTable.conversationId })
    .from(groupConversationMembersTable)
    .innerJoin(
      groupConversationsTable,
      eq(groupConversationMembersTable.conversationId, groupConversationsTable.id),
    )
    .where(eq(groupConversationMembersTable.userId, profile.id))
    .orderBy(desc(groupConversationsTable.updatedAt));
  const response = await Promise.all(
    rows.map(({ conversationId }) =>
      getGroupConversationForUser(conversationId, profile.id),
    ),
  );
  res.json(
    ListGroupConversationsResponse.parse(
      response.filter((item): item is NonNullable<typeof item> => Boolean(item)),
    ),
  );
});

router.post("/social/group-conversations", async (req, res) => {
  const body = CreateGroupConversationBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enter a group name and choose at least one friend." });
    return;
  }
  const profile = res.locals.socialProfile as Profile;
  const name = body.data.name.trim().replace(/\s+/g, " ");
  const memberIds = [...new Set(body.data.memberIds)];
  if (name.length < 2 || name.length > 80 || memberIds.length !== body.data.memberIds.length) {
    res.status(400).json({ error: "Enter a valid group name and unique participants." });
    return;
  }
  if (
    memberIds.includes(profile.id) ||
    !(await Promise.all(memberIds.map((memberId) => areFriends(profile.id, memberId)))).every(Boolean)
  ) {
    res.status(400).json({ error: "Groups can only include your friends." });
    return;
  }

  const now = new Date();
  const created = await db.transaction(async (tx) => {
    const [group] = await tx
      .insert(groupConversationsTable)
      .values({ name, createdBy: profile.id, updatedAt: now })
      .returning();
    await tx.insert(groupConversationMembersTable).values(
      [profile.id, ...memberIds].map((userId) => ({
        conversationId: group.id,
        userId,
        addedById: userId === profile.id ? null : profile.id,
        lastReadAt: now,
      })),
    );
    return group;
  });
  const response = await getGroupConversationForUser(created.id, profile.id);
  res.status(201).json(CreateGroupConversationResponse.parse(response));
});

router.get(
  "/social/group-conversations/:conversationId/messages",
  async (req, res) => {
    const params = GetGroupConversationMessagesParams.safeParse(req.params);
    const rawAfter = req.query.after;
    const afterValue =
      typeof rawAfter === "string" ? new Date(rawAfter) : undefined;
    const query = GetGroupConversationMessagesQueryParams.safeParse({
      limit: req.query.limit,
      ...(rawAfter === undefined ? {} : { after: afterValue }),
    });
    if (!params.success || !query.success) {
      res.status(400).json({ error: "Invalid message query." });
      return;
    }
    const profile = res.locals.socialProfile as Profile;
    const [membership] = await db
      .select()
      .from(groupConversationMembersTable)
      .where(
        and(
          eq(groupConversationMembersTable.conversationId, params.data.conversationId),
          eq(groupConversationMembersTable.userId, profile.id),
        ),
      )
      .limit(1);
    if (!membership) {
      res.status(404).json({ error: "Group conversation not found." });
      return;
    }
    await db
      .update(groupConversationMembersTable)
      .set({ lastReadAt: new Date() })
      .where(
        and(
          eq(groupConversationMembersTable.conversationId, params.data.conversationId),
          eq(groupConversationMembersTable.userId, profile.id),
        ),
      );
    let messages = await db
      .select()
      .from(groupMessagesTable)
      .where(
        and(
          eq(groupMessagesTable.conversationId, params.data.conversationId),
          ...(query.data.after
            ? [gt(groupMessagesTable.createdAt, query.data.after)]
            : []),
        ),
      )
      .orderBy(
        query.data.after
          ? asc(groupMessagesTable.createdAt)
          : desc(groupMessagesTable.createdAt),
      )
      .limit(query.data.limit);
    if (!query.data.after) messages = messages.reverse();
    const formatted = await Promise.all(messages.map(formatGroupMessage));
    res.json(GetGroupConversationMessagesResponse.parse(formatted.filter(Boolean)));
  },
);

router.post(
  "/social/group-conversations/:conversationId/messages",
  async (req, res) => {
    const params = SendGroupConversationMessageParams.safeParse(req.params);
    const body = SendGroupConversationMessageBody.safeParse(req.body);
    if (!params.success || !body.success || !body.data.content.trim()) {
      res.status(400).json({ error: "Message must contain 1 to 3000 characters." });
      return;
    }
    const profile = res.locals.socialProfile as Profile;
    const [membership] = await db
      .select()
      .from(groupConversationMembersTable)
      .where(
        and(
          eq(groupConversationMembersTable.conversationId, params.data.conversationId),
          eq(groupConversationMembersTable.userId, profile.id),
        ),
      )
      .limit(1);
    if (!membership) {
      res.status(404).json({ error: "Group conversation not found." });
      return;
    }

    const now = new Date();
    const [message] = await db
      .insert(groupMessagesTable)
      .values({
        conversationId: params.data.conversationId,
        senderId: profile.id,
        content: body.data.content.trim(),
      })
      .returning();
    await db
      .update(groupConversationsTable)
      .set({ updatedAt: now })
      .where(eq(groupConversationsTable.id, params.data.conversationId));
    const formatted = await formatGroupMessage(message);
    res.status(201).json(SendGroupConversationMessageResponse.parse(formatted));
  },
);

router.get("/social/conversations", async (_req, res) => {
  const profile = res.locals.socialProfile as Profile;
  const conversations = await db
    .select()
    .from(conversationsTable)
    .where(
      or(
        eq(conversationsTable.userOneId, profile.id),
        eq(conversationsTable.userTwoId, profile.id),
      ),
    )
    .orderBy(desc(conversationsTable.updatedAt));
  const response = [];
  for (const conversation of conversations) {
    const friendId =
      conversation.userOneId === profile.id
        ? conversation.userTwoId
        : conversation.userOneId;
    if (!(await areFriends(profile.id, friendId))) continue;
    const [friend] = await db
      .select()
      .from(socialProfilesTable)
      .where(eq(socialProfilesTable.id, friendId))
      .limit(1);
    if (!friend) continue;
    const [latest] = await db
      .select()
      .from(directMessagesTable)
      .where(eq(directMessagesTable.conversationId, conversation.id))
      .orderBy(desc(directMessagesTable.createdAt))
      .limit(1);
    const [unread] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(directMessagesTable)
      .where(
        and(
          eq(directMessagesTable.conversationId, conversation.id),
          ne(directMessagesTable.senderId, profile.id),
          isNull(directMessagesTable.readAt),
        ),
      );
    response.push({
      id: conversation.id,
      friend: publicProfile(friend),
      latestMessage: latest
        ? {
            id: latest.id,
            content: latest.content,
            createdAt: latest.createdAt,
            senderId: latest.senderId,
          }
        : null,
      unreadCount: Number(unread?.count ?? 0),
      updatedAt: conversation.updatedAt,
    });
  }
  res.json(ListConversationsResponse.parse(response));
});

router.get("/social/conversations/:conversationId/messages", async (req, res) => {
  const params = GetConversationMessagesParams.safeParse(req.params);
  const rawAfter = req.query.after;
  const afterValue =
    typeof rawAfter === "string" ? new Date(rawAfter) : undefined;
  const query = GetConversationMessagesQueryParams.safeParse({
    limit: req.query.limit,
    ...(rawAfter === undefined ? {} : { after: afterValue }),
  });
  if (!params.success || !query.success) {
    res.status(400).json({ error: "Invalid message query." });
    return;
  }
  const profile = res.locals.socialProfile as Profile;
  const [conversation] = await db
    .select()
    .from(conversationsTable)
    .where(eq(conversationsTable.id, params.data.conversationId))
    .limit(1);
  if (
    !conversation ||
    (conversation.userOneId !== profile.id &&
      conversation.userTwoId !== profile.id)
  ) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  const friendId =
    conversation.userOneId === profile.id
      ? conversation.userTwoId
      : conversation.userOneId;
  if (!(await areFriends(profile.id, friendId))) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }

  await db
    .update(directMessagesTable)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(directMessagesTable.conversationId, conversation.id),
        ne(directMessagesTable.senderId, profile.id),
        isNull(directMessagesTable.readAt),
      ),
    );
  let messages = await db
    .select()
    .from(directMessagesTable)
    .where(
      and(
        eq(directMessagesTable.conversationId, conversation.id),
        ...(query.data.after
          ? [sql`${directMessagesTable.createdAt} > ${query.data.after}`]
          : []),
      ),
    )
    .orderBy(query.data.after ? asc(directMessagesTable.createdAt) : desc(directMessagesTable.createdAt))
    .limit(query.data.limit);
  if (!query.data.after) messages = messages.reverse();
  const senderIds = [...new Set(messages.map((message) => message.senderId))];
  const senders = senderIds.length
    ? await db
        .select()
        .from(socialProfilesTable)
        .where(inArray(socialProfilesTable.id, senderIds))
    : [];
  const senderById = new Map(senders.map((sender) => [sender.id, sender]));
  const result = messages.flatMap((message) => {
    const sender = senderById.get(message.senderId);
    return sender
      ? [
          {
            id: message.id,
            conversationId: message.conversationId,
            sender: publicProfile(sender),
            content: message.content,
            createdAt: message.createdAt,
            readAt: message.readAt,
          },
        ]
      : [];
  });
  res.json(GetConversationMessagesResponse.parse(result));
});

router.post("/social/conversations/:conversationId/messages", async (req, res) => {
  const params = SendMessageParams.safeParse(req.params);
  const body = SendMessageBody.safeParse(req.body);
  if (!params.success || !body.success || !body.data.content.trim()) {
    res.status(400).json({ error: "Message must contain 1 to 3000 characters." });
    return;
  }
  const profile = res.locals.socialProfile as Profile;
  const [conversation] = await db
    .select()
    .from(conversationsTable)
    .where(eq(conversationsTable.id, params.data.conversationId))
    .limit(1);
  if (
    !conversation ||
    (conversation.userOneId !== profile.id &&
      conversation.userTwoId !== profile.id)
  ) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  const friendId =
    conversation.userOneId === profile.id
      ? conversation.userTwoId
      : conversation.userOneId;
  if (!(await areFriends(profile.id, friendId))) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }

  const now = new Date();
  const [message] = await db
    .insert(directMessagesTable)
    .values({
      conversationId: conversation.id,
      senderId: profile.id,
      content: body.data.content.trim(),
    })
    .returning();
  await db
    .update(conversationsTable)
    .set({ updatedAt: now })
    .where(eq(conversationsTable.id, conversation.id));
  res.status(201).json(
    SendMessageResponse.parse({
      id: message.id,
      conversationId: message.conversationId,
      sender: publicProfile(profile),
      content: message.content,
      createdAt: message.createdAt,
      readAt: message.readAt,
    }),
  );
});

router.get("/social/users/:userId/avatar", async (req, res) => {
  const params = GetSocialUserAvatarParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: "Profile photo not found." });
    return;
  }
  const [profile] = await db
    .select()
    .from(socialProfilesTable)
    .where(eq(socialProfilesTable.id, params.data.userId))
    .limit(1);
  if (
    !profile?.avatarObjectPath ||
    !isOwnedAvatarUpload(profile.avatarObjectPath, profile.clerkId)
  ) {
    res.status(404).json({ error: "Profile photo not found." });
    return;
  }

  let file;
  try {
    file = await getPrivateObjectFile(profile.avatarObjectPath);
  } catch {
    res.status(404).json({ error: "Profile photo not found." });
    return;
  }
  const [metadata] = await file.getMetadata();
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(
      String(metadata.contentType),
    )
  ) {
    res.status(404).json({ error: "Profile photo not found." });
    return;
  }
  res.setHeader("Content-Type", String(metadata.contentType));
  res.setHeader("Cache-Control", "private, max-age=60");
  if (metadata.size) res.setHeader("Content-Length", String(metadata.size));
  await pipeline(file.createReadStream(), res);
});

export default router;
