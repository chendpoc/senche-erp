import { verify } from './verify.ts';
import { databaseReady,warehouseServer } from './server.ts';
const key = process.env.CLOUDBASE_API_KEY;
const evidence = await verify(key);
console.log(JSON.stringify(evidence));
warehouseServer(()=>databaseReady(key, fetch, 'probe'),async()=>new Response(null,{status:404})).listen(Number(process.env.PORT??9000),'0.0.0.0');
