import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

export async function pauseBeforeSettlement(child) {
  const signal = AbortSignal.timeout(10000);
  const lines = createInterface({ input: child.stderr });
  const [firstLine] = await once(lines, 'line', { signal });
  lines.close();
  const endpoint = firstLine.match(/ws:\/\/127\.0\.0\.1:\d+\/[^\s]+/)?.[0];
  assert.ok(endpoint, 'A local worker debugger endpoint is required.');
  child.stderr.resume();

  const socket = new WebSocket(endpoint);
  try {
    await once(socket, 'open', { signal });
    let nextId = 0;
    const replies = new Map();
    function send(method, params) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          replies.delete(id);
          reject(new Error(`Worker debugger timed out on ${method}.`));
        }, 10000);
        replies.set(id, message => {
          clearTimeout(timeout);
          if (message.error) reject(new Error(message.error.message));
          else resolve(message.result);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    let breakpointId;
    let reached = false;
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id && replies.has(message.id)) {
        replies.get(message.id)(message);
        replies.delete(message.id);
      }
      if (message.method === 'Debugger.paused') {
        if (message.params.hitBreakpoints?.includes(breakpointId)) reached = true;
        else send('Debugger.resume').catch(error => console.error(error.message));
      }
    });
    await send('Debugger.enable');
    const source = await readFile(new URL('../server/worker.mjs', import.meta.url), 'utf8');
    const lineNumber = source.split('\n').findIndex(line => line.includes('committed = finish('));
    assert.ok(lineNumber >= 0, 'The worker settlement line must exist.');
    ({ breakpointId } = await send('Debugger.setBreakpointByUrl', { lineNumber, urlRegex: '/server/worker\\.mjs$' }));
    await send('Runtime.runIfWaitingForDebugger');
    return {
      reached: () => reached,
      async resume() {
        await send('Debugger.removeBreakpoint', { breakpointId });
        await send('Debugger.resume');
        socket.close();
      },
      close: () => socket.close(),
    };
  } catch (error) {
    socket.close();
    throw error;
  }
}
