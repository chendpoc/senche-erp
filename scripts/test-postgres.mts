import { spawnSync } from "node:child_process";
if (!process.env.PG_TEST_URL) {
  console.error(
    "Set PG_TEST_URL to a disposable PostgreSQL database for the integration suite.",
  );
  process.exitCode = 1;
} else {
  const run = spawnSync(
    process.execPath,
    ["--test", "--test-concurrency=1", "tests/postgres-*.test.mts"],
    {
      stdio: "inherit",
    },
  );
  process.exitCode = run.status ?? 1;
}
