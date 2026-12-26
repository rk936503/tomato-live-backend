import { Injectable } from '@nestjs/common';
import { Env } from '../config/env';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}

export type ToolChoice = 'required' | 'auto' | 'none';

export class GroqError extends Error {
  constructor(readonly status: number) {
    super(`Groq answered HTTP ${status}`);
  }
}

/** The only code that talks to the LLM provider. */
@Injectable()
export class GroqClient {
  /** A field so tests can use a local server. */
  url = 'https://api.groq.com/openai/v1/chat/completions';

  constructor(private readonly env: Env) {}

  get configured(): boolean {
    return this.env.LLM_API_KEY !== undefined;
  }

  async chat(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    toolChoice: ToolChoice,
    signal: AbortSignal,
  ): Promise<{ content: string | null; tool_calls?: ToolCall[] }> {
    const model = this.env.LLM_MODEL;
    const response = await fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.env.LLM_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages,
        tools,
        tool_choice: toolChoice,
        temperature: 0.2,
        max_completion_tokens: 1024,
        // Only gpt-oss models take these settings.
        ...(model.startsWith('openai/gpt-oss') && {
          reasoning_effort: 'low',
          include_reasoning: false,
        }),
      }),
      signal,
    });
    // The error body is not logged or shown: it can repeat parts of the request.
    if (!response.ok) throw new GroqError(response.status);
    const data = (await response.json()) as {
      choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[];
    };
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error('Groq sent an answer without a message');
    return { content: message.content ?? null, tool_calls: message.tool_calls };
  }
}
