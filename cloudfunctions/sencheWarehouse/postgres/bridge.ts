import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { phoneNumberFields } from "./auth.mts";
import { issueSharedMpSession } from "./shared-mp-auth.mts";
import { failure } from "./shared-rpc.mts";

const context = z
  .object({
    appid: z.string().regex(/^wx[0-9a-f]{16}$/),
    openid: z.string().regex(/^[a-zA-Z0-9_-]{20,128}$/),
    unionid: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{20,128}$/)
      .optional(),
    operation: z.enum(["session", "bind"]),
    phone_e164: z
      .string()
      .regex(/^\+861[3-9][0-9]{9}$/)
      .optional(),
  })
  .strict();
const claimsSchema = context
  .extend({
    iss: z.literal("wx-cloud-bridge"),
    jti: z.uuidv4(),
    iat: z.number().int().nonnegative(),
    exp: z.number().int().positive(),
  })
  .refine((c) => (c.operation === "bind") === !!c.phone_e164);
const validKey = (key: unknown): key is string =>
  typeof key === "string" && Buffer.byteLength(key) >= 32;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const mac = (payload: string, key: string) =>
  createHmac("sha256", key)
    .update("senche/wx-bridge/v1." + payload)
    .digest();

export function signBridgeAssertion(
  input: z.infer<typeof context>,
  signingKey: string,
) {
  if (!validKey(signingKey)) throw new Error("AUTH_SETUP");
  const source = context.safeParse(input);
  if (
    !source.success ||
    (source.data.operation === "bind") !== !!source.data.phone_e164
  )
    throw new Error("INVALID_INPUT");
  const iat = nowSeconds();
  const claims = {
    ...source.data,
    iss: "wx-cloud-bridge",
    jti: randomUUID(),
    iat,
    exp: iat + 60,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return payload + "." + mac(payload, signingKey).toString("base64url");
}

export function verifyBridgeAssertion(
  assertion: unknown,
  appid: string,
  signingKey: string,
) {
  if (!validKey(signingKey)) throw new Error("AUTH_SETUP");
  if (typeof assertion !== "string" || assertion.length > 2048)
    throw new Error("UNAUTHORIZED");
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(assertion);
  if (!match) throw new Error("UNAUTHORIZED");
  const supplied = Buffer.from(match[2], "base64url");
  if (
    supplied.toString("base64url") !== match[2] ||
    !timingSafeEqual(supplied, mac(match[1], signingKey))
  )
    throw new Error("UNAUTHORIZED");
  try {
    const claims = claimsSchema.parse(
      JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")),
    );
    const now = nowSeconds();
    if (
      claims.appid === appid &&
      claims.exp === claims.iat + 60 &&
      claims.iat <= now &&
      now < claims.exp
    )
      return claims;
  } catch {
    /* Return a single non-identifying error for invalid claims. */
  }
  throw new Error("UNAUTHORIZED");
}

export async function exchangeBridgeAssertion(
  assertion: unknown,
  config: {
    appid: string;
    signingKey?: string;
    phoneSecret?: string;
    workspace: string;
    apiKey?: string;
  },
  request: typeof fetch = fetch,
) {
  if (!validKey(config.signingKey) || !config.apiKey)
    return failure("AUTH_SETUP");
  let claims;
  try {
    claims = verifyBridgeAssertion(assertion, config.appid, config.signingKey);
  } catch {
    return failure("UNAUTHORIZED");
  }
  let fields;
  if (claims.phone_e164) {
    if (!config.phoneSecret || config.phoneSecret.length < 32)
      return failure("AUTH_SETUP");
    fields = phoneNumberFields(claims.phone_e164.slice(3), config.phoneSecret);
  }
  return issueSharedMpSession(
    {
      workspace: config.workspace,
      operation: claims.operation,
      openId: claims.openid,
      unionId: claims.unionid,
      fields,
      bridgeReceipt: {
        jti: claims.jti,
        issued_at: claims.iat,
        expires_at: claims.exp,
      },
    },
    config.apiKey,
    request,
  );
}
