-- Indexes for reads that scanned pipeline_runs whole, a table that only grows.
--
-- The connect pass asks which run last wrote an entity's summary
-- (src/pipeline/connect.ts), by looking inside the run's output.
CREATE INDEX index_pipeline_runs_on_connect_output ON pipeline_runs USING gin (output jsonb_path_ops)
  WHERE pass = 'connect' AND status = 'succeeded' AND output ? 'summaries';

-- This month's spend (src/pipeline/budget.ts) is summed before every paid model
-- call. The cost is in the index, so the sum rarely has to read the rows.
CREATE INDEX index_pipeline_runs_on_created_at ON pipeline_runs (created_at) INCLUDE (cost_usd);
