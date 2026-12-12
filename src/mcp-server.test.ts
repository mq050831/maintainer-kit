// Tests for the native MCP server protocol core and stdio transport.
// All offline: tools/call uses demo data, and the stdio roundtrip runs
// over in-memory PassThrough streams.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { handleMcpRequest, startMcpServer } from './mcp-server.js';

type Data = Record<string, unknown>;

function asData(value: unknown): Data {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Data;
}

function request(id: number, method: string, params?: Data): Data {
  return { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };
}

test('initialize handshake returns protocol, capabilities, and server info', async () => {
  const response = asData(
    await handleMcpRequest(
      request(1, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      }),
    ),
  );
  assert.equal(response.jsonrpc, '2.0');
  assert.equal(response.id, 1);
  const result = asData(response.result);
  assert.equal(result.protocolVersion, '2024-11-05');
  assert.deepEqual(result.capabilities, { tools: {} });
  const serverInfo = asData(result.serverInfo);
  assert.equal(serverInfo.name, 'maintainer-kit');
  assert.ok(typeof serverInfo.version === 'string' && serverInfo.version.length > 0);
});

test('ping returns an empty result and tools/list returns 12 tools with schemas', async () => {
  const ping = asData(await handleMcpRequest(request(2, 'ping')));
  assert.equal(ping.id, 2);
  assert.deepEqual(ping.result, {});

  const list = asData(await handleMcpRequest(request(3, 'tools/list')));
  const result = asData(list.result);
  const tools = result.tools as Array<Data>;
  assert.equal(tools.length, 12);
  assert.equal(tools[0]?.name, 'maintainer_health');
  assert.equal(tools[11]?.name, 'maintainer_demo_overview');
  for (const tool of tools) {
    const inputSchema = asData(tool.inputSchema);
    assert.equal(inputSchema.type, 'object');
    assert.ok(inputSchema.properties !== undefined);
  }
});

test('unknown method and malformed requests return JSON-RPC errors', async () => {
  const unknown = asData(await handleMcpRequest(request(4, 'resources/list')));
  assert.equal(unknown.id, 4);
  assert.equal(asData(unknown.error).code, -32601);
  assert.match(String(asData(unknown.error).message), /resources\/list/);

  const malformed = asData(await handleMcpRequest({ hello: 'world' }));
  assert.equal(malformed.id, null);
  assert.equal(asData(malformed.error).code, -32602);

  const notObject = asData(await handleMcpRequest('initialize'));
  assert.equal(notObject.id, null);
  assert.equal(asData(notObject.error).code, -32602);

  const badCall = asData(
    await handleMcpRequest(request(5, 'tools/call', { arguments: {} })),
  );
  assert.equal(badCall.id, 5);
  assert.equal(asData(badCall.error).code, -32602);
});

test('notifications return null and are never answered', async () => {
  assert.equal(
    await handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    null,
  );
  assert.equal(
    await handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } }),
    null,
  );
  assert.equal(
    await handleMcpRequest({ jsonrpc: '2.0', method: 'some/unknown-notification' }),
    null,
  );
});

test('tools/call runs demo health and reports tool errors as isError results', async () => {
  const call = asData(
    await handleMcpRequest(
      request(6, 'tools/call', {
        name: 'maintainer_health',
        arguments: { demo: true },
      }),
    ),
  );
  assert.equal(call.id, 6);
  const result = asData(call.result);
  const content = result.content as Array<Data>;
  assert.equal(content[0]?.type, 'text');
  assert.match(String(content[0]?.text), /Overall score: \d+\/100/);
  const structured = asData(result.structuredContent);
  assert.ok(typeof structured.score === 'number');
  assert.equal(result.isError, undefined);

  const failed = asData(
    await handleMcpRequest(
      request(7, 'tools/call', { name: 'maintainer_nope', arguments: {} }),
    ),
  );
  const failedResult = asData(failed.result);
  assert.equal(failedResult.isError, true);
  const failedContent = failedResult.content as Array<Data>;
  assert.match(String(failedContent[0]?.text), /Unknown maintainer tool: maintainer_nope/);
});

test('stdio roundtrip answers initialize and tools/list, one JSON line each', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let received = '';
  output.on('data', (chunk: Buffer) => {
    received += chunk.toString('utf8');
  });

  const done = startMcpServer(input, output);
  // Send the first line in two chunks to exercise partial-line buffering,
  // plus a notification line that must produce no output.
  const initializeLine = `${JSON.stringify(request(1, 'initialize', { protocolVersion: '2024-11-05' }))}\n`;
  input.write(initializeLine.slice(0, 20));
  input.write(initializeLine.slice(20));
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  input.end(`${JSON.stringify(request(2, 'tools/list'))}\n`);
  await done;

  const lines = received.trim().split('\n');
  assert.equal(lines.length, 2);
  const first = asData(JSON.parse(lines[0] as string));
  assert.equal(first.id, 1);
  assert.equal(asData(first.result).protocolVersion, '2024-11-05');
  const second = asData(JSON.parse(lines[1] as string));
  assert.equal(second.id, 2);
  assert.equal((asData(second.result).tools as unknown[]).length, 12);
});
