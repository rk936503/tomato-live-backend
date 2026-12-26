import { createServer, type Server, type ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';

export interface GroqRequest {
  headers: Record<string, unknown>;
  body: { model: string; tool_choice: string; tools: unknown[]; messages: Record<string, any>[] };
}
type Reply = (request: GroqRequest, response: ServerResponse) => void;

const send = (response: ServerResponse, message: object) =>
  response
    .setHeader('Content-Type', 'application/json')
    .end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, ...message } }] }));

/** Asks for tools, like the real model does. */
export const useTools = (...names: string[]): Reply => (_, response) =>
  send(response, {
    tool_calls: names.map((name, i) => ({
      id: `call_${i}`,
      type: 'function',
      // A real model can add arguments that nobody asked for.
      function: { name, arguments: '{"orderId":"00000000-0000-4000-8000-000000000000"}' },
    })),
  });
export const say = (content: string): Reply => (_, response) => send(response, { content });
export const fail = (status: number): Reply => (_, response) => {
  response.statusCode = status;
  response.end('{"error":{"message":"secret detail","type":"error"}}');
};

/** Speaks Groq's HTTP protocol, with scripted answers. It is not an LLM. */
export class FakeGroq {
  readonly requests: GroqRequest[] = [];
  private script: Reply[] = [];
  private server!: Server;

  async start(): Promise<string> {
    this.server = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk) => (text += chunk));
      request.on('end', () => {
        const received = { headers: request.headers, body: JSON.parse(text) };
        this.requests.push(received);
        // The last step repeats, so a script can describe an endless loop.
        const step = this.script.length > 1 ? this.script.shift()! : this.script[0];
        step(received, response);
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1/chat/completions`;
  }

  play(...script: Reply[]): void {
    this.script = script;
    this.requests.length = 0;
  }

  stop(): Promise<unknown> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(resolve));
  }
}
