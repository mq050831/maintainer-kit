// Native MCP server for maintainer-kit: JSON-RPC 2.0 over stdio,
// protocol version 2024-11-05, newline-delimited JSON, no MCP SDK and
// no new dependencies. The 12 tools come from the shared AI tool layer
// in ai-tools.ts, so the MCP surface, the CLI, and the AI Studio all
// run the same implementations.
//
// handleMcpRequest() is the pure protocol core: one parsed JSON-RPC
// message in, one response object or null (for notifications) out.
// startMcpServer() wires it to streams, buffering partial lines and
// answering requests in order, one JSON response per line.

import { readFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { MCP_TOOLS, runMaintainerTool } from './ai-tools.js';

const PROTOCOL_VERSION = '2024-11-05';

/**
 * Package version read at runtime from the package.json next to the
 * package root (src and dist both sit one level below it). Falls back
 * to 0.0.0 when the file is missing or unreadable, for example when
 * the module is compiled standalone into a scratch directory.
 */
function packageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: unknown };
    return typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

type JsonRpcId = string | number | null;

function resultResponse(id: JsonRpcId, result: Record<string, unknown>): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

function errorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Handle one JSON-RPC 2.0 message.
 *
 * Notifications (messages with no id) return null and are never
 * answered, including unknown notification methods. Requests answer
 * with a result or an error: unknown methods get code -32601, and
 * malformed requests get code -32602 with a null id when no usable id
 * was present. A tool that throws is not a protocol error: tools/call
 * returns it as an isError result carrying the message, as MCP expects.
 */
export async function handleMcpRequest(
  req: unknown,
): Promise<Record<string, unknown> | null> {
  if (!isPlainObject(req)) {
    return errorResponse(null, -32602, 'Malformed request: expected a JSON-RPC object.');
  }
  const hasId = Object.prototype.hasOwnProperty.call(req, 'id');
  const rawId = req.id;
  const id: JsonRpcId =
    typeof rawId === 'string' || typeof rawId === 'number' || rawId === null
      ? rawId
      : null;
  if (hasId && id === null && rawId !== null) {
    return errorResponse(
      null,
      -32602,
      'Malformed request: id must be a string, a number, or null.',
    );
  }
  if (req.jsonrpc !== '2.0') {
    return errorResponse(id, -32602, 'Malformed request: jsonrpc must be "2.0".');
  }
  if (typeof req.method !== 'string' || req.method === '') {
    return errorResponse(id, -32602, 'Malformed request: method must be a non-empty string.');
  }
  const method = req.method;

  // Notifications are never answered, whatever the method.
  if (!hasId) return null;

  const params = req.params;
  if (params !== undefined && !isPlainObject(params)) {
    return errorResponse(id, -32602, 'Malformed request: params must be an object.');
  }

  switch (method) {
    case 'initialize':
      return resultResponse(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'maintainer-kit', version: packageVersion() },
      });
    case 'ping':
      return resultResponse(id, {});
    case 'tools/list':
      return resultResponse(id, { tools: MCP_TOOLS });
    case 'tools/call': {
      const name = params?.name;
      if (typeof name !== 'string' || name === '') {
        return errorResponse(
          id,
          -32602,
          'Malformed tools/call params: name must be a non-empty string.',
        );
      }
      const args = params?.arguments;
      if (args !== undefined && !isPlainObject(args)) {
        return errorResponse(
          id,
          -32602,
          'Malformed tools/call params: arguments must be an object.',
        );
      }
      try {
        const { text, data } = await runMaintainerTool(name, args ?? {});
        return resultResponse(id, {
          content: [{ type: 'text', text }],
          structuredContent: data,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return resultResponse(id, {
          content: [{ type: 'text', text: message }],
          isError: true,
        });
      }
    }
    default:
      return errorResponse(id, -32601, `Method not found: ${method}`);
  }
}

/**
 * Serve MCP over newline-delimited JSON streams (defaults to stdin and
 * stdout). Partial lines are buffered across chunks, blank lines are
 * ignored, requests are answered in order with one JSON response per
 * line, and notifications get no output. A line that is not valid JSON
 * gets a malformed-request error with a null id. The promise resolves
 * when the input ends, after any buffered final line is answered, and
 * rejects if either stream errors.
 */
export function startMcpServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let chain: Promise<void> = Promise.resolve();
    let settled = false;

    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const enqueueLine = (line: string): void => {
      if (line.trim() === '') return;
      chain = chain.then(async () => {
        let response: Record<string, unknown> | null;
        try {
          const parsed: unknown = JSON.parse(line);
          response = await handleMcpRequest(parsed);
        } catch {
          response = errorResponse(null, -32602, 'Malformed request: line is not valid JSON.');
        }
        if (response !== null) {
          output.write(`${JSON.stringify(response)}\n`);
        }
      });
      // A failed write surfaces through the output error handler; keep
      // the chain alive so later lines are still processed in order.
      chain = chain.catch((err: unknown) => fail(err));
    };

    input.on('data', (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        enqueueLine(line);
        newline = buffer.indexOf('\n');
      }
    });
    input.on('end', () => {
      buffer += decoder.end();
      if (buffer.trim() !== '') enqueueLine(buffer);
      buffer = '';
      chain.then(
        () => {
          if (settled) return;
          settled = true;
          resolve();
        },
        (err: unknown) => fail(err),
      );
    });
    input.on('error', fail);
    output.on('error', fail);
  });
}
