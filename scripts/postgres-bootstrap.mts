import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createPool } from "../cloudfunctions/sencheWarehouse/postgres/database.mts";
import { provisionGatewayAdmin } from "../cloudfunctions/sencheWarehouse/postgres/gateway.mts";

async function main() {
  const {
    SENCHE_INITIAL_ADMIN_OPENID: openid,
    SENCHE_INITIAL_ADMIN_PHONE: phone,
    SENCHE_PHONE_BINDING_SECRET: secret,
  } = process.env;
  if (
    !openid ||
    openid !== openid.trim() ||
    !phone ||
    !secret ||
    secret.length < 32
  ) {
    throw new Error("Invalid initial admin configuration");
  }
  const require = createRequire(import.meta.url);
  const { WORKSPACE_ID } =
    require("../cloudfunctions/sencheWarehouse/handler.js") as {
      WORKSPACE_ID: string;
    };
  const {
    phoneNumberFields,
  } = require("../cloudfunctions/sencheWarehouse/membership.js");
  const phoneFields = phoneNumberFields(phone, secret);
  const workspaceId = process.env.SENCHE_INITIAL_WORKSPACE_ID ?? WORKSPACE_ID;
  const pool = createPool();
  try {
    const created = await provisionGatewayAdmin(
      pool,
      {
        identityDigest: createHash("sha256").update(openid).digest("hex"),
        phoneHmac: phoneFields.phoneHmac,
        maskedPhone: phoneFields.phoneMasked,
      },
      workspaceId,
    );
    console.log(
      created
        ? "Initial administrator provisioned."
        : "Initial administrator already provisioned.",
    );
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error(
    "Initial administrator provisioning failed. Check the database, binding and environment configuration.",
  );
  process.exitCode = 1;
});
