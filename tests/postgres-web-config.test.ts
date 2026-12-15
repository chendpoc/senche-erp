import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { migrate } from "../packages/database/src/migrate.ts";
import { withIsolatedPg } from "./helpers/postgres.ts";

test(
  "Web configuration publishes frozen drafts and rejects stale revisions",
  { skip: !process.env.PG_TEST_URL },
  () =>
    withIsolatedPg(async (pool) => {
      await migrate(pool);
      async function run(
        op: string,
        input: object = {},
        key: string | null = null,
      ) {
        const reply = await pool.query(
          "SELECT senche.stage_material_v1('test','system-bootstrap','web',$1,$2,$3,$4) AS data",
          [op, input, key, key ? "a".repeat(64) : null],
        );
        return reply.rows[0].data;
      }
      await assert.rejects(run("excel.workflow.list"), /FORBIDDEN/);
      await pool.query(
        "UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'",
      );
      for (const domain of ["form", "workflow"]) {
        const base = "excel." + domain + ".";
        const [row] = await run(base + "list");
        const { draft } = await run(base + "detail", { id: row.id });
        const id = randomUUID();
        const key = randomUUID();
        const body = { id, draft, name: "回归测试", expectedVersion: 0 };
        await run(base + "save", body, key);
        assert.equal((await run(base + "save", body, key)).version, 1);
        await assert.rejects(
          run(
            base + "publish",
            { id, draft: {}, expectedVersion: 1 },
            randomUUID(),
          ),
          /VERSION_CONFLICT/,
        );
        await run(
          base + "publish",
          { id, draft, expectedVersion: 1 },
          randomUUID(),
        );
        const { versions } = await run(base + "detail", { id });
        assert.equal(versions.length, 1);
        await run(base + "archive", { id, expectedVersion: 2 }, randomUUID());
        assert.deepEqual(
          await run(base + "get", { id: versions[0].id }),
          draft,
        );
        await assert.rejects(
          run(base + "save", { ...body, expectedVersion: 3 }, randomUUID()),
          /VERSION_CONFLICT/,
        );
      }
      assert.ok((await run("excel.workflow.options")).length);
      assert.deepEqual(await run("excel.history.list"), []);
    }),
);
