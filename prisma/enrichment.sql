-- The tables behind cover art and the metadata enrichment job (models TrackCover, TrackMeta, EnrichRun, EnrichItem, EnrichChange and
-- EnrichSetting in schema.prisma).
--
-- Additive and idempotent: it only creates tables, indexes and foreign keys, and does nothing for any that already exist. It does NOT touch
-- Track (or any other existing table): the cover and the extra metadata live beside Track, like TrackGenre does, so the library keeps working
-- before this has been run and code that does not know about it is unaffected. Run it once against the database (the same one local dev,
-- previews and production all use):
--
--   npx prisma db execute --file prisma/enrichment.sql
--
-- Not `prisma db push`: schema.prisma also declares a unique index on Playlist(userId, theme) that the live database does not have, and
-- db push would try to add it as well. Until these tables exist the enrichment routes answer "not set up yet", songs show their generated
-- cover, and nothing else changes.

-- A song's cover art: where the two resized copies (600 px and 120 px, shared by every song with the same picture) are stored, and where the
-- picture came from. source "none" means a person removed the cover on purpose: the job never puts one back.
CREATE TABLE IF NOT EXISTS "TrackCover" (
    "trackId" TEXT NOT NULL,
    "hash" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL,
    "url600" TEXT NOT NULL DEFAULT '',
    "url120" TEXT NOT NULL DEFAULT '',
    "releaseMbid" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrackCover_pkey" PRIMARY KEY ("trackId")
);
CREATE INDEX IF NOT EXISTS "TrackCover_hash_idx" ON "TrackCover"("hash");
DO $$ BEGIN
  ALTER TABLE "TrackCover" ADD CONSTRAINT "TrackCover_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- What the job knows about a song beyond Track's own columns: album facts, the artist credit (with featured artists), the years, the
-- MusicBrainz ids, and where each value came from. "manual" in fieldSourcesJson locks that field; yearStatus "confirmed" locks the years.
CREATE TABLE IF NOT EXISTS "TrackMeta" (
    "trackId" TEXT NOT NULL,
    "album" TEXT,
    "albumArtist" TEXT,
    "trackNumber" INTEGER,
    "artistCredit" TEXT,
    "originalYear" INTEGER,
    "yearsJson" TEXT NOT NULL DEFAULT '[]',
    "yearStatus" TEXT NOT NULL DEFAULT 'auto',
    "recordingMbid" TEXT,
    "releaseMbid" TEXT,
    "releaseGroupMbid" TEXT,
    "fieldSourcesJson" TEXT NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrackMeta_pkey" PRIMARY KEY ("trackId")
);
DO $$ BEGIN
  ALTER TABLE "TrackMeta" ADD CONSTRAINT "TrackMeta_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One enrichment run: a scope, who started it, and where it stands. status: running | ready | applied | cancelled. dryRun runs write nothing
-- to the library until the admin applies them. keepUntil is when the undo information of an applied run is deleted (30 days after applying).
CREATE TABLE IF NOT EXISTS "EnrichRun" (
    "id" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'manual',
    "scopeJson" TEXT NOT NULL DEFAULT '{}',
    "dryRun" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'running',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "appliedBy" TEXT,
    "revertedAt" TIMESTAMP(3),
    "revertedBy" TEXT,
    "keepUntil" TIMESTAMP(3),
    CONSTRAINT "EnrichRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "EnrichRun_createdAt_idx" ON "EnrichRun"("createdAt");
CREATE INDEX IF NOT EXISTS "EnrichRun_status_idx" ON "EnrichRun"("status");

-- One song in a run. status: queued | running | done | unmatched | error. proposalJson holds the per-field proposals (current value, proposed
-- value, source, confidence, group, the admin's decision); sourcesJson one line per provider that ran (for the hit rates). groupName is the lowest
-- confidence group among the song's proposals (high | medium | low | none); previewDataUrl is the small cover preview for the review screen.
CREATE TABLE IF NOT EXISTS "EnrichItem" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "trackId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "proposalJson" TEXT NOT NULL DEFAULT '[]',
    "sourcesJson" TEXT NOT NULL DEFAULT '[]',
    "matchConfidence" DOUBLE PRECISION,
    "titleLabel" TEXT NOT NULL DEFAULT '',
    "groupName" TEXT NOT NULL DEFAULT 'none',
    "previewDataUrl" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "EnrichItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "EnrichItem_runId_status_idx" ON "EnrichItem"("runId", "status");
CREATE INDEX IF NOT EXISTS "EnrichItem_runId_groupName_idx" ON "EnrichItem"("runId", "groupName");
CREATE INDEX IF NOT EXISTS "EnrichItem_status_runAfter_idx" ON "EnrichItem"("status", "runAfter");
CREATE INDEX IF NOT EXISTS "EnrichItem_trackId_idx" ON "EnrichItem"("trackId");
DO $$ BEGIN
  ALTER TABLE "EnrichItem" ADD CONSTRAINT "EnrichItem_runId_fkey" FOREIGN KEY ("runId") REFERENCES "EnrichRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The audit log of applied changes and the undo information: who, when, which song and field, the old value and the new one (JSON). Kept for
-- 30 days after the run is applied (EnrichRun.keepUntil); a reverted line has revertedAt set. No foreign key to Track: the line outlives a deleted song.
CREATE TABLE IF NOT EXISTS "EnrichChange" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "trackId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "oldJson" TEXT NOT NULL DEFAULT 'null',
    "newJson" TEXT NOT NULL DEFAULT 'null',
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revertedAt" TIMESTAMP(3),
    CONSTRAINT "EnrichChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "EnrichChange_runId_idx" ON "EnrichChange"("runId");
CREATE INDEX IF NOT EXISTS "EnrichChange_trackId_idx" ON "EnrichChange"("trackId");
CREATE INDEX IF NOT EXISTS "EnrichChange_createdAt_idx" ON "EnrichChange"("createdAt");

-- Small admin settings (autoEnrichNewUploads: "on" | "off"; absent means off).
CREATE TABLE IF NOT EXISTS "EnrichSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EnrichSetting_pkey" PRIMARY KEY ("key")
);
