#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_MODEL = "perplexity/sonar-pro-search";

interface OpenRouterMessage {
  role: string;
  content: string;
}

interface OpenRouterChoice {
  message: OpenRouterMessage;
}

interface OpenRouterResponse {
  choices: OpenRouterChoice[];
  citations?: string[];
}

async function searchPerplexity(
  query: string,
  apiKey: string,
  model: string = DEFAULT_MODEL
): Promise<{ content: string; citations: string[] }> {
  const response = await fetch(OPENROUTER_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: query }],
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenRouter API error (${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as OpenRouterResponse;

  const content = data.choices?.[0]?.message?.content ?? "(no response)";
  const citations = data.citations ?? [];

  return { content, citations };
}

function getApiKey(): string {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    console.error(
      "Error: OPENROUTER_API_KEY environment variable is required."
    );
    process.exit(1);
  }
  return key;
}

const apiKey = getApiKey();

const server = new McpServer({
  name: "perplexity-search-mcp",
  version: "0.1.0",
});

server.tool(
  "perplexity_search",
  "Search the web using Perplexity Sonar Pro. Returns search results with citations.",
  {
    query: z.string().describe("The search query to look up on the web"),
    model: z
      .string()
      .optional()
      .describe(
        `Perplexity model to use (default: ${DEFAULT_MODEL}). Options: perplexity/sonar-pro-search, perplexity/sonar-search`
      ),
  },
  async ({ query, model }) => {
    try {
      const { content, citations } = await searchPerplexity(
        query,
        apiKey,
        model ?? DEFAULT_MODEL
      );

      let result = content;

      if (citations.length > 0) {
        result += "\n\n---\n**Sources:**\n";
        result += citations.map((url, i) => `${i + 1}. ${url}`).join("\n");
      }

      return {
        content: [{ type: "text" as const, text: result }],
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown error occurred";
      return {
        content: [
          { type: "text" as const, text: `Search failed: ${message}` },
        ],
        isError: true,
      };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Perplexity Search MCP server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
