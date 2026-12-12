-- AlterTable
ALTER TABLE "evidence_checks" ADD COLUMN     "field" TEXT,
ADD COLUMN     "row_id" TEXT,
ADD COLUMN     "statement" TEXT NOT NULL DEFAULT '',
ALTER COLUMN "card_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "related_work_rows" ADD COLUMN     "added_by" TEXT NOT NULL DEFAULT 'system',
ALTER COLUMN "evidence_quotes" SET DEFAULT '{}';
