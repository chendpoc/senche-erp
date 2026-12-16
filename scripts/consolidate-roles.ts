import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createPool } from "../packages/database/src/database.ts";
import { consolidateRoles } from "../packages/database/src/role-consolidation.ts";

try {
  const { values } = parseArgs({
    options: {
      workspace: { type: "string" },
      apply: { type: "boolean" },
      assignments: { type: "string" },
    },
  });
  if (!values.workspace)
    throw new Error(
      "Usage: node scripts/consolidate-roles.ts --workspace <id> [--assignments <private.json>] [--apply]",
    );
  let assignees: unknown;
  if (values.assignments) {
    try {
      assignees = JSON.parse(readFileSync(values.assignments, "utf8"));
    } catch {
      throw new Error("Cannot read a valid assignments JSON file");
    }
  }
  const pool = createPool();
  try {
    const report = await consolidateRoles(pool, {
      workspace: values.workspace,
      apply: values.apply,
      assignees,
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
