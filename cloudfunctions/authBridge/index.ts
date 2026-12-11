// Lightweight WeChat trusted-runtime bridge. Signs a 60-second HMAC assertion
// binding the verified native OPENID/UNIONID (and optionally a +86 phone from
// getPhoneNumber) to this mini program. The unified server verifies it with
// verifyBridgeAssertion from sencheWarehouse/postgres/bridge.ts, so the
// envelope algorithm below must stay byte-identical to signBridgeAssertion.
// Deployable surface: native node:crypto plus wx-server-sdk, both required
// lazily inside main so the injectable core stays testable in isolation.

import { environmentKey } from '@senche/constants';

export interface WxNativeContext {
  APPID?: unknown;
  OPENID?: unknown;
  UNIONID?: unknown;
}

export interface BridgePhoneInfo {
  countryCode?: unknown;
  purePhoneNumber?: unknown;
}

export interface BridgeDeps {
  appid: string;
  signingKey: string;
  wxContext: WxNativeContext;
  getPhoneNumber?: (
    code: string,
  ) => Promise<BridgePhoneInfo | null | undefined>;
  hmacSha256Base64Url: (data: string, key: string) => string;
  uuid: () => string;
  nowSeconds: () => number;
}

export type BridgeResult = { assertion: string } | { code: string };

const APPID_PATTERN = /^wx[0-9a-f]{16}$/;
const ID_PATTERN = /^[a-zA-Z0-9_-]{20,128}$/;
const PHONE_PATTERN = /^1[3-9][0-9]{9}$/;
const ASSERTION_DOMAIN = "senche/wx-bridge/v1.";
const ASSERTION_TTL_SECONDS = 60;
const MAX_CODE_LENGTH = 1024;

const validKey = (key: string) => Buffer.byteLength(key) >= 32;

export async function issueBridgeAssertion(
  event: unknown,
  deps: BridgeDeps,
): Promise<BridgeResult> {
  if (
    typeof deps.appid !== "string" ||
    !APPID_PATTERN.test(deps.appid) ||
    typeof deps.signingKey !== "string" ||
    !validKey(deps.signingKey)
  )
    return { code: "AUTH_SETUP" };
  if (typeof event !== "object" || event === null || Array.isArray(event))
    return { code: "INVALID_INPUT" };
  // Platform envelope fields are ignored; identity comes only from wxContext.
  const input = { ...event } as Record<string, unknown>;
  delete input.tcbContext;
  delete input.userInfo;
  // Callers may supply only an optional getPhoneNumber code; any
  // caller-supplied identity, phone or workspace field is rejected.
  let code: string | undefined;
  for (const [key, value] of Object.entries(input)) {
    if (key !== "code") return { code: "INVALID_INPUT" };
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > MAX_CODE_LENGTH
    )
      return { code: "INVALID_INPUT" };
    code = value;
  }
  const context = deps.wxContext;
  if (!context || context.APPID !== deps.appid) return { code: "UNAUTHORIZED" };
  const openid = context.OPENID;
  if (typeof openid !== "string" || !ID_PATTERN.test(openid))
    return { code: "UNAUTHORIZED" };
  const unionid = typeof context.UNIONID === "string" && ID_PATTERN.test(context.UNIONID)
    ? context.UNIONID
    : undefined;

  let operation: "session" | "bind" = "session";
  let phoneE164: string | undefined;
  if (code !== undefined) {
    if (!deps.getPhoneNumber) return { code: "AUTH_SETUP" };
    let info: BridgePhoneInfo | null | undefined;
    try {
      info = await deps.getPhoneNumber(code);
    } catch {
      return { code: "PHONE_VERIFY_FAILED" };
    }
    const digits = info && info.purePhoneNumber;
    if (
      !info ||
      String(info.countryCode) !== "86" ||
      typeof digits !== "string" ||
      !PHONE_PATTERN.test(digits)
    )
      return { code: "PHONE_UNSUPPORTED" };
    phoneE164 = "+86" + digits;
    operation = "bind";
  }

  const iat = deps.nowSeconds();
  const claims = {
    appid: deps.appid,
    openid,
    ...(typeof unionid === "string" ? { unionid } : {}),
    operation,
    ...(phoneE164 ? { phone_e164: phoneE164 } : {}),
    iss: "wx-cloud-bridge",
    jti: deps.uuid(),
    iat,
    exp: iat + ASSERTION_TTL_SECONDS,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = deps.hmacSha256Base64Url(
    ASSERTION_DOMAIN + payload,
    deps.signingKey,
  );
  return { assertion: payload + "." + signature };
}

export async function main(event: unknown): Promise<BridgeResult> {
  try {
    const { createHmac, randomUUID } = require("node:crypto");
    const cloud = require("wx-server-sdk");
    cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
    const wxContext = cloud.getWXContext();
    const expectedAppId = process.env[environmentKey.wechatAppId] || process.env.SENCHE_WX_APP_ID || "";
    return await issueBridgeAssertion(event, {
      appid: expectedAppId,
      signingKey: process.env[environmentKey.bridgeSigningKey] || process.env.SENCHE_WX_BRIDGE_SIGNING_KEY || "",
      wxContext,
      getPhoneNumber: async (code: string) => {
        const result = await cloud.openapi.phonenumber.getPhoneNumber({ code });
        return result ? result.phoneInfo : undefined;
      },
      hmacSha256Base64Url: (data: string, key: string) =>
        createHmac("sha256", key).update(data).digest("base64url"),
      uuid: () => randomUUID(),
      nowSeconds: () => Math.floor(Date.now() / 1000),
    });
  } catch (error) {
    // Never log secrets, event payloads or raw phone numbers.
    const e = error as { code?: unknown; errCode?: unknown; name?: unknown };
    console.error(
      "authBridge.failed",
      (e && (e.code ?? e.errCode ?? e.name)) || "unknown",
    );
    return { code: "BRIDGE_FAILED" };
  }
}
