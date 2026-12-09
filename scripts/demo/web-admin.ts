import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { memoryStore } from './workflow-store.mts';
const require = createRequire(import.meta.url);
const { adminHttp } = require('../../build/tracking-function/admin/http');
const { webFixture } = require('./web-admin-fixture.ts');
const { createWorkflowService } = require('../../build/tracking-function/cloudfunctions/sencheWarehouse/workflow/service');
const fixture = await webFixture(require('../../build/tracking-function/export'), createWorkflowService(memoryStore()));
const port = Number(process.env.PORT || 4188);
const url = 'http://127.0.0.1:' + port + '/mini';
const dispatch = adminHttp(url, fixture.web);
const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== '127.0.0.1:' + port) {
      res.writeHead(403).end();
      return;
    }
    const target = new URL(req.url || '/', url);
    let body = '';
    for await (const part of req) {
      body += part;
      if (body.length > 65536) {
        res.writeHead(413).end();
        return;
      }
    }
    const result = await dispatch({
      path: target.pathname,
      queryStringParameters: Object.fromEntries(target.searchParams),
      httpMethod: req.method,
      headers: req.headers,
      body,
    });
    res.writeHead(result.statusCode, result.headers).end(result.body);
  } catch {
    res.writeHead(500).end();
  }
});
server.listen(port, '127.0.0.1', async () => {
  const login = await fixture.native('issueWebLogin');
  console.log('本地合成仓库 ' + url + '\n一次性登录码 ' + login.data.token + '（重启可重新领取）');
});
