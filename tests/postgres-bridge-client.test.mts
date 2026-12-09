import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardBridgeLogin } from '../cloudfunctions/sencheWarehouse/postgres/bridge-client.mts';
import { verifyBridgeAssertion } from '../cloudfunctions/sencheWarehouse/postgres/bridge.mts';

test('native bridge signs only platform identity and phone, then posts to the configured service', async () => {
  const app = 'wx0d1335302a36aa18';
  const key = 'test-native-signing-key'.repeat(3);
  const origin = 'https://preview.example.com';
  const openId = 'trusted-wechat-native-identity';
  let exchanges = 0;
  const ctx = { client:'miniprogram' as const, openId, getPhoneNumber:async (code:string) => {
    assert.equal(code,'once');
    return {countryCode:86,purePhoneNumber:'13800000001'};
  }};
  const request: typeof fetch = async (url, init) => {
    assert.equal(url,origin + '/api/auth/wechat');
    assert.equal(init?.redirect,'error');
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(Object.keys(body),['assertion']);
    const claims = verifyBridgeAssertion(body.assertion,app,key);
    assert.equal(claims.openid,openId);
    assert.equal(claims.phone_e164,'+8613800000001');
    assert.equal(claims.operation,'bind');
    exchanges++;
    return Response.json({ok:true,data:{}});
  };
  const args = [{code:'once',openid:'spoofed',phone_e164:'+8613900000002',workspace:'another'}];
  assert.equal((await forwardBridgeLogin('auth.mpBindPhone',args,ctx,app,origin,key,request)).ok,true);
  assert.equal((await forwardBridgeLogin('auth.mpBindPhone',args,ctx,app,'http://invalid.example',key,request)).code,'AUTH_SETUP');
  assert.equal((await forwardBridgeLogin('auth.mpBindPhone',[],ctx,app,origin,key,request)).code,'INVALID_INPUT');
  assert.equal(exchanges,1);
});

test('mini-program receives HTTP denial status and the phone authorization prompt code', async () => {
  const denied = await forwardBridgeLogin('joinStatus',[],{client:'miniprogram',openId:'trusted-wechat-native-identity'},
    'wx0d1335302a36aa18','https://preview.example.com','test-signing-key'.repeat(3),
    async () => Response.json({ok:false,code:'PHONE_REQUIRED',message:'请授权微信手机号'},{status:401}));
  assert.equal(denied.status,401);
  assert.equal(denied.code,'PHONE_REQUIRED');
});
