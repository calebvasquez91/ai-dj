-- Interns, feedback screenshots, the unread badge and the fix bot (InternAccount, InternShift, FeedbackDetail, FeedbackFix,
-- FeedbackInboxSeen in schema.prisma).
--
-- Additive and idempotent: it only creates five new tables with their indexes and foreign keys, and does nothing if they exist. It does
-- not touch any other table. Safe to run again: InternShift.totalsJson was added after its first run on 2026-12-27. Run it
-- against the database (the same one local dev, previews and production all use):
--
--   npx prisma db execute --file prisma/intern-feedback.sql
--
-- Not `prisma db push`: schema.prisma also declares a unique index on Playlist(userId, theme) that the live database does not have, and
-- db push would try to add it as well. Until these tables exist feedback works as before, without any of the new parts.

CREATE TABLE IF NOT EXISTS "InternAccount" (
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InternAccount_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE IF NOT EXISTS "InternShift" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "openKey" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "activeSec" INTEGER NOT NULL DEFAULT 0,
    "lastBeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finding" TEXT,
    CONSTRAINT "InternShift_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "InternShift" ADD COLUMN IF NOT EXISTS "totalsJson" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "InternShift_openKey_key" ON "InternShift"("openKey");
CREATE INDEX IF NOT EXISTS "InternShift_userId_startedAt_idx" ON "InternShift"("userId", "startedAt");
CREATE INDEX IF NOT EXISTS "InternShift_startedAt_idx" ON "InternShift"("startedAt");

CREATE TABLE IF NOT EXISTS "FeedbackDetail" (
    "feedbackId" TEXT NOT NULL,
    "internName" TEXT,
    "finding" TEXT,
    "imagesJson" TEXT,
    CONSTRAINT "FeedbackDetail_pkey" PRIMARY KEY ("feedbackId")
);

CREATE TABLE IF NOT EXISTS "FeedbackFix" (
    "feedbackId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "prUrl" TEXT,
    "note" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FeedbackFix_pkey" PRIMARY KEY ("feedbackId")
);
CREATE INDEX IF NOT EXISTS "FeedbackFix_startedAt_idx" ON "FeedbackFix"("startedAt");

CREATE TABLE IF NOT EXISTS "FeedbackInboxSeen" (
    "userId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FeedbackInboxSeen_pkey" PRIMARY KEY ("userId")
);

DO $$ BEGIN
  ALTER TABLE "InternAccount" ADD CONSTRAINT "InternAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "InternShift" ADD CONSTRAINT "InternShift_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "FeedbackDetail" ADD CONSTRAINT "FeedbackDetail_feedbackId_fkey" FOREIGN KEY ("feedbackId") REFERENCES "Feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "FeedbackFix" ADD CONSTRAINT "FeedbackFix_feedbackId_fkey" FOREIGN KEY ("feedbackId") REFERENCES "Feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
