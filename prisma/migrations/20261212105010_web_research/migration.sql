-- Sources are web pages now (url is required), and cached provider answers have another shape.
TRUNCATE TABLE "projects" CASCADE;
TRUNCATE TABLE "source_cache";

-- DropForeignKey
ALTER TABLE "related_work_rows" DROP CONSTRAINT "related_work_rows_source_id_fkey";

-- DropForeignKey
ALTER TABLE "related_work_rows" DROP CONSTRAINT "related_work_rows_version_id_fkey";

-- DropIndex
DROP INDEX "sources_project_id_idx";

-- AlterTable
ALTER TABLE "sources" DROP COLUMN "abstract",
DROP COLUMN "authors",
DROP COLUMN "citation_count",
DROP COLUMN "credibility",
DROP COLUMN "external_ids",
DROP COLUMN "is_peer_reviewed",
DROP COLUMN "oa_url",
DROP COLUMN "retracted",
DROP COLUMN "venue",
DROP COLUMN "venue_type",
DROP COLUMN "year",
ADD COLUMN     "domain" TEXT NOT NULL,
ADD COLUMN     "page_kind" TEXT NOT NULL,
ADD COLUMN     "published_at" TIMESTAMP(3),
ADD COLUMN     "trust" JSONB NOT NULL,
ADD COLUMN     "url" TEXT NOT NULL;

-- DropTable
DROP TABLE "related_work_rows";

-- CreateTable
CREATE TABLE "research_rows" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "subject_name" TEXT NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "primary_source_id" TEXT NOT NULL,
    "cells" JSONB NOT NULL DEFAULT '{}',
    "relevance" DOUBLE PRECISION,
    "stale" BOOLEAN NOT NULL DEFAULT false,
    "added_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "research_rows_pkey" PRIMARY KEY ("version_id","id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sources_project_id_url_key" ON "sources"("project_id", "url");

-- AddForeignKey
ALTER TABLE "research_rows" ADD CONSTRAINT "research_rows_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_rows" ADD CONSTRAINT "research_rows_primary_source_id_fkey" FOREIGN KEY ("primary_source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

