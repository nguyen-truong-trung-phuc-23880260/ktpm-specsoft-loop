-- CreateTable
CREATE TABLE "projects" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "idea_text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "current_version_id" TEXT,
    "budget_tokens" INTEGER,
    "budget_usd" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "spec_versions" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "parent_version_id" TEXT,
    "kind" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spec_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cards" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "stale" BOOLEAN NOT NULL DEFAULT false,
    "source_stage" TEXT,
    "confidence" DOUBLE PRECISION,
    "source_ids" JSONB NOT NULL DEFAULT '[]',
    "generated_by" JSONB,
    "history" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cards_pkey" PRIMARY KEY ("version_id","id")
);

-- CreateTable
CREATE TABLE "card_links" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "from_card_id" TEXT NOT NULL,
    "to_card_id" TEXT NOT NULL,
    "relation" TEXT NOT NULL,

    CONSTRAINT "card_links_pkey" PRIMARY KEY ("version_id","id")
);

-- CreateTable
CREATE TABLE "sources" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "external_ids" JSONB NOT NULL DEFAULT '{}',
    "title" TEXT NOT NULL,
    "authors" JSONB NOT NULL DEFAULT '[]',
    "year" INTEGER,
    "venue" TEXT,
    "venue_type" TEXT,
    "is_peer_reviewed" BOOLEAN,
    "citation_count" INTEGER,
    "abstract" TEXT,
    "oa_url" TEXT,
    "retracted" BOOLEAN NOT NULL DEFAULT false,
    "credibility" JSONB,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_cache" (
    "key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "source_cache_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "related_work_rows" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "what_it_did" TEXT NOT NULL DEFAULT '',
    "feedback_used" TEXT NOT NULL DEFAULT '',
    "open_problem" TEXT NOT NULL DEFAULT '',
    "evidence_quotes" JSONB NOT NULL DEFAULT '[]',
    "relevance" DOUBLE PRECISION,

    CONSTRAINT "related_work_rows_pkey" PRIMARY KEY ("version_id","id")
);

-- CreateTable
CREATE TABLE "evidence_checks" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "card_id" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "quote_found" BOOLEAN NOT NULL,
    "verdict" TEXT NOT NULL,
    "rationale" TEXT NOT NULL DEFAULT '',
    "checker_model" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_checks_pkey" PRIMARY KEY ("version_id","id")
);

-- CreateTable
CREATE TABLE "issues" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "card_id" TEXT,
    "kind" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "impact" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',

    CONSTRAINT "issues_pkey" PRIMARY KEY ("version_id","id")
);

-- CreateTable
CREATE TABLE "decisions" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "version_id" TEXT,
    "stage" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "request" JSONB NOT NULL,
    "answer" JSONB,
    "decided_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMP(3),

    CONSTRAINT "decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiments" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT '',
    "design" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "experiments_pkey" PRIMARY KEY ("version_id","id")
);

-- CreateTable
CREATE TABLE "feasibility_reports" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "inputs" JSONB NOT NULL,
    "estimates" JSONB NOT NULL,
    "verdict" TEXT NOT NULL,
    "suggestions" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "feasibility_reports_pkey" PRIMARY KEY ("version_id","id")
);

-- CreateTable
CREATE TABLE "judge_rounds" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "judge_rounds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "judge_reports" (
    "id" TEXT NOT NULL,
    "round_id" TEXT NOT NULL,
    "judge" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "findings" JSONB NOT NULL DEFAULT '[]',
    "scores" JSONB NOT NULL DEFAULT '{}',
    "raw" JSONB,

    CONSTRAINT "judge_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "judge_aggregates" (
    "id" TEXT NOT NULL,
    "round_id" TEXT NOT NULL,
    "consensus" JSONB NOT NULL DEFAULT '[]',
    "disagreements" JSONB NOT NULL DEFAULT '[]',
    "agreement_stats" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "judge_aggregates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stage_runs" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "version_id" TEXT,
    "stage" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "workflow_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "stage_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_events" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    "cost_usd" DOUBLE PRECISION NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "projects_current_version_id_key" ON "projects"("current_version_id");

-- CreateIndex
CREATE INDEX "projects_user_id_idx" ON "projects"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "spec_versions_project_id_number_key" ON "spec_versions"("project_id", "number");

-- CreateIndex
CREATE INDEX "sources_project_id_idx" ON "sources"("project_id");

-- CreateIndex
CREATE INDEX "decisions_project_id_created_at_idx" ON "decisions"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "decisions_run_id_idx" ON "decisions"("run_id");

-- CreateIndex
CREATE INDEX "stage_runs_project_id_stage_idx" ON "stage_runs"("project_id", "stage");

-- CreateIndex
CREATE INDEX "stage_runs_run_id_idx" ON "stage_runs"("run_id");

-- CreateIndex
CREATE INDEX "usage_events_project_id_stage_idx" ON "usage_events"("project_id", "stage");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_current_version_id_fkey" FOREIGN KEY ("current_version_id") REFERENCES "spec_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spec_versions" ADD CONSTRAINT "spec_versions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spec_versions" ADD CONSTRAINT "spec_versions_parent_version_id_fkey" FOREIGN KEY ("parent_version_id") REFERENCES "spec_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cards" ADD CONSTRAINT "cards_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_links" ADD CONSTRAINT "card_links_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sources" ADD CONSTRAINT "sources_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "related_work_rows" ADD CONSTRAINT "related_work_rows_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "related_work_rows" ADD CONSTRAINT "related_work_rows_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_checks" ADD CONSTRAINT "evidence_checks_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_checks" ADD CONSTRAINT "evidence_checks_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issues" ADD CONSTRAINT "issues_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feasibility_reports" ADD CONSTRAINT "feasibility_reports_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "judge_rounds" ADD CONSTRAINT "judge_rounds_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "judge_reports" ADD CONSTRAINT "judge_reports_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "judge_rounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "judge_aggregates" ADD CONSTRAINT "judge_aggregates_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "judge_rounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stage_runs" ADD CONSTRAINT "stage_runs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stage_runs" ADD CONSTRAINT "stage_runs_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "spec_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
