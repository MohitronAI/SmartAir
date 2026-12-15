const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { attachTcpDiagnostics } = require('../services/tcpDiagnostics');

test('TCP diagnostics record connection, close, and sanitized socket error details', async () => {
  const server = http.createServer();
  const records = [];
  const originalInfo = console.info;
  const originalWarn = console.warn;
  console.info = (event, details) => records.push({ event, details });
  console.warn = (event, details) => records.push({ event, details });
  attachTcpDiagnostics(server);

  const client = new net.Socket();
  let acceptedSocket;
  const accepted = new Promise(resolve => server.once('connection', socket => {
    acceptedSocket = socket;
    resolve(socket);
  }));

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    client.connect(server.address().port, '127.0.0.1');
    await new Promise((resolve, reject) => {
      client.once('connect', resolve);
      client.once('error', reject);
    });

    const socket = await accepted;
    const closed = new Promise(resolve => socket.once('close', resolve));
    socket.emit('error', Object.assign(new Error('sensitive socket details'), { code: 'ECONNRESET' }));
    client.destroy();
    await closed;

    assert.equal(records[0].event, '[tcp] connection');
    assert.ok(records.some(record => record.event === '[tcp] socket error'));
    assert.equal(records[records.length - 1].event, '[tcp] close');

    const connected = records[0].details;
    const failed = records.find(record => record.event === '[tcp] socket error').details;
    const closedRecord = records[records.length - 1].details;
    for (const details of [connected, failed, closedRecord]) {
      assert.ok(Number.isFinite(Date.parse(details.timestamp)));
      assert.equal(details.remoteIp, '127.0.0.1');
      assert.ok(Number.isInteger(details.remotePort));
      assert.equal(details.localPort, server.address().port);
    }
    assert.deepEqual(Object.keys(failed).sort(), [
      'code', 'localPort', 'remoteIp', 'remotePort', 'timestamp'
    ]);
    assert.equal(failed.code, 'ECONNRESET');
    assert.equal(typeof closedRecord.hadError, 'boolean');
    assert.doesNotMatch(JSON.stringify(records), /sensitive socket details/);
  } finally {
    if (acceptedSocket && !acceptedSocket.destroyed) acceptedSocket.destroy();
    client.destroy();
    await new Promise(resolve => server.close(resolve));
    console.info = originalInfo;
    console.warn = originalWarn;
  }
});
