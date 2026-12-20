const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const dns = require('node:dns');

function refuse() {
  throw new Error('The offline SVG converter attempted a network call');
}

for (const [module, keys] of [[http, ['request', 'get']], [https, ['request', 'get']], [net, ['connect', 'createConnection']],
  [tls, ['connect']], [dns, ['lookup', 'resolve', 'resolve4', 'resolve6']]]) {
  for (const key of keys) module[key] = refuse;
}
globalThis.fetch = refuse;
