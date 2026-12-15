import test from "node:test";
import assert from "node:assert/strict";
import {
  createTestActor,
  createTestSample,
  withIsolatedPg,
} from "./helpers/postgres.ts";
import { migrate } from "../packages/database/src/migrate.ts";
import { transaction } from "../packages/database/src/database.ts";
import {
  dispatchFlowRuntime,
  startFlowInstance,
} from "../packages/database/src/flow-runtime.ts";
import { validateFlowTopology } from "../packages/database/src/flow-definition.ts";
import { warehouseAction } from "../packages/constants/src/index.ts";

test(
  "independent forms keep submitted snapshots, gate completion and isolate roles",
  { skip: !process.env.PG_TEST_URL },
  async () => {
    await withIsolatedPg(async (db) => {
      await migrate(db);
      const actor = createTestActor();
      const form = {
        fields: [
          {
            field_key: "quote",
            type: "short_text" as const,
            label: "报价",
            storage_target: "extra:quote",
            excel_column_key: "Quote",
            validation: { required: true },
          },
        ],
      };
      const bindings = ["a", "b", "private"].map((id) => ({
        title: id,
        scope: "sample",
        form_version_id: id,
        required: id !== "private",
        role_id: id === "private" ? "quality_control" : "super_admin",
      }));
      const base = {
        stage_code: "start",
        title: "报价",
        assignee_policy: { kind: "owner" },
      };
      const graph = {
        nodes: [
          {
            ...base,
            kind: "start",
            node_key: "start",
            allowed_actions: ["submit"],
            form_version_id: "main",
            form_bindings: bindings,
            field_permissions: { quote: "editable" },
          },
          {
            ...base,
            kind: "end",
            node_key: "end",
            allowed_actions: [],
            field_permissions: {},
          },
        ],
        transitions: [{ from: "start", to: "end" }],
      };
      const forms = new Map(
        ["main", "a", "b", "private"].map((id) => [id, form]),
      );
      validateFlowTopology(graph, forms);
      await transaction(db, async (tx) => {
        await tx.query(
          "UPDATE sys_user SET status='active' WHERE id='system-bootstrap'",
        );
        await tx.query(
          "INSERT INTO sys_user(id,name,status) VALUES ('second','乙','active')",
        );
        await tx.query(
          "INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('second-role','second','super_admin')",
        );
        await tx.query(
          "INSERT INTO wf_definition(id,name,state) VALUES ('demo','demo','active')",
        );
        for (const id of forms.keys()) {
          await tx.query(
            "INSERT INTO wf_form_schema(id,name,state) VALUES ($1,$1,'active')",
            [id],
          );
          await tx.query(
            "INSERT INTO wf_form_version(id,schema_id,number,snapshot) VALUES ($1,$1,1,$2)",
            [id, JSON.stringify(form)],
          );
        }
        await tx.query(
          "INSERT INTO wf_definition_version(id,definition_id,number,snapshot) VALUES ('v','demo',1,$1)",
          [JSON.stringify(graph)],
        );
        await tx.query(
          "UPDATE wf_definition SET active_version_id='v' WHERE id='demo'",
        );
        await createTestSample(tx, {
          id: "s",
          code: "S",
          name: "demo",
          status: "pending",
          ownerId: actor.userId,
        });
        await startFlowInstance(tx, actor, {
          sampleId: "s",
          definitionId: "demo",
        });
      });
      const send = (
        v: number,
        id?: string,
        quote = "10",
        userId = actor.userId,
        actionType = "submit",
      ) =>
        transaction(db, (tx) =>
          dispatchFlowRuntime(
            tx,
            { ...actor, userId },
            warehouseAction.workflowExecuteAction,
            {
              sampleId: "s",
              nodeKey: "start",
              actionType,
              expectedVersion: v,
              payload: { quote },
              ...(id ? { formVersionId: id } : {}),
            },
          ),
        );
      await assert.rejects(send(2, "private"), { code: "FORBIDDEN" });
      await send(2, "a", "9", actor.userId, "update");
      await send(3, "a");
      await assert.rejects(send(4), { code: "FIELD_REQUIRED" });
      await send(4, "b", "30", "second");
      await send(5);
      await send(6, "a", "20", "second");
      const view = (await transaction(db, (tx) =>
        dispatchFlowRuntime(tx, actor, warehouseAction.workflowCurrentNode, {
          sampleId: "s",
        }),
      )) as {
        status: string;
        boundForms: {
          history: { values: { quote: string }; actorId: string }[];
        }[];
      };
      assert.equal(view.status, "completed");
      assert.equal(view.boundForms.length, 2);
      assert.deepEqual(
        view.boundForms[0].history.map((r) => [r.actorId, r.values.quote]),
        [
          ["second", "20"],
          [actor.userId, "10"],
        ],
      );
      assert.equal(view.boundForms[1].history[0].values.quote, "30");
    });
  },
);
