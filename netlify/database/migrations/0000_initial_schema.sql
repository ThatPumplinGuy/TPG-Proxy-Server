CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_one_id" uuid NOT NULL,
	"user_two_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_canonical_pair_check" CHECK ("conversations"."user_one_id" < "conversations"."user_two_id")
);
--> statement-breakpoint
CREATE TABLE "direct_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"sender_id" uuid NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "direct_messages_content_length_check" CHECK (char_length("direct_messages"."content") BETWEEN 1 AND 3000)
);
--> statement-breakpoint
CREATE TABLE "friend_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friend_requests_status_check" CHECK ("friend_requests"."status" IN ('pending', 'accepted', 'declined')),
	CONSTRAINT "friend_requests_participants_check" CHECK ("friend_requests"."requester_id" <> "friend_requests"."recipient_id")
);
--> statement-breakpoint
CREATE TABLE "group_conversation_members" (
	"conversation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"added_by_id" uuid,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "group_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(80) NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"sender_id" uuid NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_messages_content_length_check" CHECK (char_length("group_messages"."content") BETWEEN 1 AND 3000)
);
--> statement-breakpoint
CREATE TABLE "social_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clerk_id" text NOT NULL,
	"email" varchar(320) NOT NULL,
	"username" varchar(30) NOT NULL,
	"display_name" varchar(100) NOT NULL,
	"avatar_object_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosted_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_profile_id" uuid NOT NULL,
	"slug" varchar(64) NOT NULL,
	"object_path" varchar(500) NOT NULL,
	"name" varchar(255) NOT NULL,
	"content_type" varchar(32) NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_data" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"bookmarks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"bookmark_revision" integer DEFAULT 0 NOT NULL,
	"password_vault" jsonb,
	"vault_revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_one_id_social_profiles_id_fk" FOREIGN KEY ("user_one_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_two_id_social_profiles_id_fk" FOREIGN KEY ("user_two_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_messages" ADD CONSTRAINT "direct_messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_messages" ADD CONSTRAINT "direct_messages_sender_id_social_profiles_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_requester_id_social_profiles_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_recipient_id_social_profiles_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_conversation_members" ADD CONSTRAINT "group_conversation_members_conversation_id_group_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."group_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_conversation_members" ADD CONSTRAINT "group_conversation_members_user_id_social_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_conversation_members" ADD CONSTRAINT "group_conversation_members_added_by_id_social_profiles_id_fk" FOREIGN KEY ("added_by_id") REFERENCES "public"."social_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_conversations" ADD CONSTRAINT "group_conversations_created_by_social_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_messages" ADD CONSTRAINT "group_messages_conversation_id_group_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."group_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_messages" ADD CONSTRAINT "group_messages_sender_id_social_profiles_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_images" ADD CONSTRAINT "hosted_images_owner_profile_id_social_profiles_id_fk" FOREIGN KEY ("owner_profile_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_data" ADD CONSTRAINT "account_data_user_id_social_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."social_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_pair_unique" ON "conversations" USING btree ("user_one_id","user_two_id");--> statement-breakpoint
CREATE INDEX "direct_messages_conversation_created_idx" ON "direct_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "direct_messages_conversation_unread_idx" ON "direct_messages" USING btree ("conversation_id","read_at");--> statement-breakpoint
CREATE UNIQUE INDEX "friend_requests_pair_unique" ON "friend_requests" USING btree ("requester_id","recipient_id");--> statement-breakpoint
CREATE INDEX "friend_requests_recipient_status_idx" ON "friend_requests" USING btree ("recipient_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "group_conversation_members_pair_unique" ON "group_conversation_members" USING btree ("conversation_id","user_id");--> statement-breakpoint
CREATE INDEX "group_conversation_members_user_idx" ON "group_conversation_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "group_conversations_updated_idx" ON "group_conversations" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "group_messages_conversation_created_idx" ON "group_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "social_profiles_clerk_id_unique" ON "social_profiles" USING btree ("clerk_id");--> statement-breakpoint
CREATE UNIQUE INDEX "social_profiles_username_unique" ON "social_profiles" USING btree ("username");--> statement-breakpoint
CREATE UNIQUE INDEX "hosted_images_slug_unique" ON "hosted_images" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "hosted_images_object_path_unique" ON "hosted_images" USING btree ("object_path");--> statement-breakpoint
CREATE INDEX "hosted_images_owner_created_idx" ON "hosted_images" USING btree ("owner_profile_id","created_at");