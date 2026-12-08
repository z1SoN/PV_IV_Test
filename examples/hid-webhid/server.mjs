import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('./', import.meta.url));
const port = Number(process.env.PORT || 8766);
const allowed = new Set(['index.html','main.js','hid-protocol.js','hid-transport.js','protocol.js']);
http.createServer(async (req,res) => {
  const name = new URL(req.url,'http://localhost').pathname.slice(1) || 'index.html';
  if (!allowed.has(name)) { res.writeHead(404).end('Not found'); return; }
  try {
    res.writeHead(200, { 'Content-Type': name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
      'Cache-Control':'no-store','Permissions-Policy':'hid=(self)',
      'Content-Security-Policy':"default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'" });
    res.end(await readFile(path.join(root,name)));
  } catch { res.writeHead(404).end('Not found'); }
}).listen(port,'127.0.0.1',()=>console.log(`HID 最小例程：http://127.0.0.1:${port}，Ctrl+C 停止`));
