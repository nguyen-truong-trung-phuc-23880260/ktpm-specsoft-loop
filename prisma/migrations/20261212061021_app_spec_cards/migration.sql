-- Existing cards have no key and use removed card types.
TRUNCATE TABLE "projects" CASCADE;

-- DropForeignKey
ALTER TABLE "experiments" DROP CONSTRAINT "experiments_version_id_fkey";

-- AlterTable
ALTER TABLE "cards" ADD COLUMN     "data" JSONB,
ADD COLUMN     "key" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "feasibility_reports" ADD COLUMN     "stale" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "key_counters" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "resources" JSONB;

-- DropTable
DROP TABLE "experiments";

-- CreateIndex
CREATE UNIQUE INDEX "cards_version_id_key_key" ON "cards"("version_id", "key");
