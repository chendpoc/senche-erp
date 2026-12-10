import { createTestSample } from './helpers/postgres.ts';
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createPool,
  transaction,
} from "../cloudfunctions/sencheWarehouse/postgres/database.ts";
import { migrate } from "../cloudfunctions/sencheWarehouse/postgres/migrate.ts";
import {
  stageExcelFile,
  listStagedExcelFiles,
  claimExcelFiles,
} from "../cloudfunctions/sencheWarehouse/postgres/excel-files.ts";
import type { FormSchema } from "../cloudfunctions/sencheWarehouse/postgres/flow-fields.ts";

test(
  "new sample import attachments are scoped to actor, field and transaction and can be claimed once",
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!),
      dbName = "staging_" + randomUUID().replaceAll("-", "");
    const control = createPool({ DATABASE_URL: url.href });
    await control.query("CREATE DATABASE " + dbName);
    url.pathname = "/" + dbName;
    const pool = createPool({ DATABASE_URL: url.href }),
      actor = { userId: "system-bootstrap", clientScope: "web" as const };
    try {
      await migrate(pool);
      await pool.query(
        "UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'",
      );
      const input = {
        templateId: "buyer_initial_list",
        fieldKey: "product_images",
        fileName: "product.png",
        contentBase64: Buffer.from("89504e470d0a1a0a", "hex").toString(
          "base64",
        ),
      };
      const upload = async (path: string) => "cloud://local-fixture/" + path;
      const { fileId } = await transaction(pool, (tx) =>
        stageExcelFile(tx, actor, input, upload),
      );
      await assert.rejects(
        transaction(pool, (tx) =>
          stageExcelFile(tx, actor, { ...input, fieldKey: "name" }, upload),
        ),
        { code: "FORBIDDEN" },
      );
      await assert.rejects(
        transaction(pool, (tx) =>
          stageExcelFile(
            tx,
            actor,
            { ...input, contentBase64: "YWJj" },
            upload,
          ),
        ),
        { code: "FILE_INVALID" },
      );
      const form = await transaction(pool, async (tx) => {
        await createTestSample(tx, { id: 'sample', code: 'code', name: '样品', status: 'N1_SUBMIT', ownerId: actor.userId });
        return (
          await tx.query<{ snapshot: FormSchema }>(
            "SELECT snapshot FROM wf_form_version WHERE id=$1",
            ["standard-sample-form/1"],
          )
        ).rows[0].snapshot;
      });
      const claim = (field: string, userId = actor.userId) =>
        transaction(pool, (tx) =>
          claimExcelFiles(
            tx,
            { ...actor, userId },
            "sample",
            "N1_SUBMIT",
            form,
            { [field]: fileId },
          ),
        );
      await assert.rejects(claim("factory_credentials"), {
        code: "FILE_FORBIDDEN",
      });
      await assert.rejects(claim("product_images", "someone-else"), {
        code: "FILE_FORBIDDEN",
      });
      await assert.rejects(
        transaction(pool, async (tx) => {
          await claimExcelFiles(tx, actor, "sample", "N1_SUBMIT", form, {
            product_images: fileId,
          });
          throw new Error("injected later row failure");
        }),
        /later row failure/,
      );
      const staged = await transaction(pool, (tx) =>
        listStagedExcelFiles(tx, actor, "N1_SUBMIT"),
      );
      assert.ok(staged.get("product_images")?.has(fileId));
      await claim("product_images");
      await assert.rejects(claim("product_images"), { code: "FILE_FORBIDDEN" });
      const attachments = await transaction(pool, (tx) =>
        tx.query("SELECT file_id,field_key,sample_id FROM wf_field_attachment"),
      );
      assert.deepEqual(attachments.rows, [
        { file_id: fileId, field_key: "product_images", sample_id: "sample" },
      ]);
    } finally {
      await pool.end();
      await control.query("DROP DATABASE " + dbName);
      await control.end();
    }
  },
);
