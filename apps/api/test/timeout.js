// Time limit for each end-to-end test and hook. Each suite starts the whole app against Postgres and Redis,
// which takes a few seconds on a loaded machine; Jest's 5-second default then fails a setup hook and leaves
// that app open, so the run never exits.
jest.setTimeout(30_000);
