#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_MODEL = "perplexity/sonar-pro-search";
const REQUEST_TIMEOUT_MS = 30_000;

interface UrlCitation {
  type: "url_citation";
  url_citation: {
    url: string;
    title: string;
    start_index: number;
    end_index: number;
  };
}

interface OpenRouterMessage {
  role: string;
  content: string;
  annotations?: UrlCitation[];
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
): Promise<{ content: string; sources: Array<{ url: string; title: string }> }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: query }],
      }),
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw new Error(`Request timed out after ${REQUEST_TIMEOUT_MS / 1000}s`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenRouter API error (${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as OpenRouterResponse;

  const content = data.choices?.[0]?.message?.content ?? "(no response)";

  // Extract citations from annotations (OpenRouter/Perplexity format)
  const annotations = data.choices?.[0]?.message?.annotations ?? [];
  const sources = annotations
    .filter((a): a is UrlCitation => a.type === "url_citation")
    .map((a) => ({
      url: a.url_citation.url,
      title: a.url_citation.title,
    }));

  // Deduplicate by URL while preserving order
  const seen = new Set<string>();
  const uniqueSources = sources.filter((s) => {
    if (seen.has(s.url)) return false;
    seen.add(s.url);
    return true;
  });

  return { content, sources: uniqueSources };
}

function getApiKey(): string {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    console.error(
      "Warning: OPENROUTER_API_KEY not set. Search will fail."
    );
    return "";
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
    if (!apiKey) {
      return {
        content: [
          { type: "text" as const, text: "Error: OPENROUTER_API_KEY is not configured." },
        ],
        isError: true,
      };
    }

    try {
      const { content, sources } = await searchPerplexity(
        query,
        apiKey,
        model ?? DEFAULT_MODEL
      );

      let result = content;

      if (sources.length > 0) {
        result += "\n\n---\n**Sources:**\n";
        result += sources
          .map((s, i) => `[${i + 1}] [${s.title}](${s.url})`)
          .join("\n");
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
