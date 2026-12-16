import { parseArgs } from "node:util";
import { createPool } from "../packages/database/src/database.ts";
import { consolidateRoles } from "../packages/database/src/role-consolidation.ts";

try {
  const { values } = parseArgs({
    options: {
      workspace: { type: "string" },
      apply: { type: "boolean" },
    },
  });
  if (!values.workspace)
    throw new Error(
      "Usage: node scripts/consolidate-roles.ts --workspace <id> [--apply]",
    );
  const pool = createPool();
  try {
    const report = await consolidateRoles(pool, {
      workspace: values.workspace,
      apply: values.apply,
    });
    console.log(JSON.stringify(report, null, 2));
    if (report.outcome === "blocked") process.exitCode = 2;
  } finally {
    await pool.end();
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Role consolidation failed",
  );
  process.exitCode = 1;
}
