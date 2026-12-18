import test from "node:test";
import assert from "node:assert/strict";
import {
  createTestActor,
  createTestSample,
  withIsolatedPg,
} from "./helpers/postgres.ts";
import { uploadFormAttachment } from "../packages/database/src/flow-attachment.ts";
import { migrate } from "../packages/database/src/migrate.ts";
import { transaction } from "../packages/database/src/database.ts";
import {
  dispatchFlowRuntime,
  startFlowInstance,
} from "../packages/database/src/flow-runtime.ts";
import { validateFlowTopology } from "../packages/database/src/flow-definition.ts";
import { warehouseAction } from "../packages/constants/src/index.ts";

test(
  "independent forms keep submitted snapshots, gate inbound and isolate roles",
  { skip: !process.env.PG_TEST_URL },
  async () => {
    await withIsolatedPg(async (db) => {
      await migrate(db);
      const actor = createTestActor();
      const form = {
        fields: [
          {
            field_key: "drawing", type: "file" as const, label: "设计图", storage_target: "extra:drawing", excel_column_key: "Drawing",
          },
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
      const external = structuredClone(graph);
      external.nodes[0].form_bindings![0].role_id = 'external_buyer';
      assert.throws(() => validateFlowTopology(external, forms), { code: 'INVALID_TOPOLOGY' });
      await transaction(db, async (tx) => {
        await tx.query(
          "UPDATE sys_user SET status='active' WHERE id='system-bootstrap'",
        );
        await tx.query(
          "INSERT INTO sys_user(id,name,status) VALUES ('second','乙','active'), ('third','丙','active')",
        );
        await tx.query(
          "INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('second-role','second','super_admin'), ('third-role','third','super_admin')",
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
      const taskId = await transaction(db, async tx => (await tx.query("SELECT id FROM wf_task WHERE node_id='start'")).rows[0].id);
      const drawing = await transaction(db, tx => dispatchFlowRuntime(tx, actor,
        warehouseAction.workflowUploadAttachment, {sampleId:'s',nodeKey:'start',taskId,formVersionId:'a',
          fieldKey:'drawing',fileName:'drawing.pdf',contentBase64:Buffer.from('%PDF-fixture').toString('base64')},
        async path => 'cloud://fixture/'+path)) as {fileId:string};
      await assert.rejects(transaction(db, tx => dispatchFlowRuntime(tx, actor, warehouseAction.workflowExecuteAction,
        {sampleId:'s',nodeKey:'start',taskId,formVersionId:'b',formRevision:0,expectedVersion:2,
          actionType:'submit',payload:{quote:'9',drawing:drawing.fileId}})), {code:'FORBIDDEN'});
      const send = (
        v: number,
        id?: string,
        quote = "10",
        userId = actor.userId,
        actionType = "submit",
        formRevision = 0,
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
              payload: { quote, ...(id === "a" && formRevision === 0 ? { drawing: drawing.fileId } : {}) },
              ...(id ? { formVersionId: id, taskId, formRevision } : {}),
            },
          ),
        );
      await assert.rejects(send(2, "private"), { code: "FORBIDDEN" });
      await send(2, "a", "9", actor.userId, "update");
      await send(3, "a", "10", actor.userId, "submit", 1);
      await send(4); // The primary node can finish while another contributor is still working.
      await db.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('65bfcd63b4754c74');
        INSERT INTO senche.biz_category(id,name,code_prefix) VALUES ('cat','样品','S');
        UPDATE senche.biz_sample SET category_id='cat' WHERE id='s'`);
      const inbound = async (op: string, input: object) => (await db.query(
        "SELECT senche.stage_material_v1('65bfcd63b4754c74','system-bootstrap','web',$1,$2,$3,$4) AS data",
        ['inbound.' + op, input, op, 'a'.repeat(64)],
      )).rows[0].data;
      assert.equal((await db.query("SELECT review_status FROM senche.biz_sample WHERE id='s'")).rows[0].review_status,'pending');
      const batch = await inbound('receipts', {sampleId:'s',quantity:1});
      await inbound('inspect', {receiptBatchId:batch.id,version:1,outcome:'passed'});
      await assert.rejects(inbound('confirm', {receiptBatchId:batch.id,version:2}), /INVALID_ARGUMENT/);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM senche.biz_sample_unit')).rows[0].n, 0);
      // B opened the other form at version 2, before A submitted.
      await send(2, "b", "30", "second");
      await inbound('confirm', {receiptBatchId:batch.id,version:2});
      await send(6, "a", "20", "second", "submit", 2);
      const frozen = await db.query(`SELECT f.values_json->>'quote' AS quote,s.review_status
        FROM senche.biz_inbound_snapshot snap JOIN senche.biz_sample s ON s.id=snap.sample_id
        JOIN senche.wf_bound_submission f ON (snap.form_data->'boundSubmissions') ? f.id
        WHERE f.form_version_id='a'`);
      assert.deepEqual(frozen.rows,[{quote:'10',review_status:'approved'}]);
      await assert.rejects(send(6,"a","40",actor.userId,"submit",2),{code:"CONFLICT_VERSION_MISMATCH"});
      await transaction(db, tx => tx.query(
        "UPDATE sys_role_menu SET deleted_at=now() WHERE role_id='super_admin' AND menu_id='sample:record:update'",
      ));
      await assert.rejects(send(7, "a", "99","third","submit",3), { code: "FORBIDDEN" });
      const view = (await transaction(db, (tx) =>
        dispatchFlowRuntime(tx, {...actor,userId:"third"}, warehouseAction.workflowCurrentNode, {
          sampleId: "s",
        }),
      )) as {
        status: string;
        boundForms: {
          allowedActions: string[];
          history: { values: { quote: string }; actorId: string; actorName:string; changes:unknown[] }[];
        }[];
      };
      assert.equal(view.status, "completed");
      assert.equal(view.boundForms.length, 2);
      assert.deepEqual(view.boundForms[0].allowedActions, []);
      assert.equal(view.boundForms[0].history[0].actorName, "乙");
      assert.deepEqual(view.boundForms[0].history[0].changes, [
        { field_key: "quote", old_value: "10", new_value: "20" },
      ]);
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

test('workflow attachments check the actual Office stream against the extension', async () => {
  for (const [stream,extension] of [['WordDocument','doc'],['Workbook','xls']]) {
    const bytes = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1','hex'),Buffer.from(stream+'\0','utf16le')]);
    const send = (ext:string) => uploadFormAttachment('file','表单.'+ext,bytes.toString('base64'),'workflow',
      async path => 'cloud://fixture/'+path);
    assert.ok((await send(extension)).fileId.endsWith('.'+extension));
    await assert.rejects(send(extension==='doc'?'xls':'doc'),{code:'FILE_INVALID'});
  }
});
