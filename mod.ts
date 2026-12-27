/**
 * Makes the `websearch` and `webfetch` tools of OpenCode work through Keenable.
 *
 * @see https://opencode.ai/docs/tools#web
 * @see https://docs.keenable.ai/api-reference
 *
 * @module
 */

import { lookup } from "node:dns/promises";
import { BlockList } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { Plugin, type WebSearch } from "@opencode/plugin";
import { HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

// =====================================================================================================================
// Settings
// =====================================================================================================================

/** The time to wait for Keenable, unless the model sets its own (in seconds). */
const TIMEOUT_SECONDS = 30;

/** The maximum age of a saved copy that Keenable may return instead of the page (in hours). */
const MAX_PAGE_AGE_HOURS = 24;

// =====================================================================================================================
// Plugin
// =====================================================================================================================

export default Plugin.define({
  id: "keenable-web",
  async setup(ctx) {
    await ctx.websearch.transform((editor) => {
      editor.add({
        id: "keenable",
        name: "Keenable",
        execute: async ({ query }, context) => {
          const signal = AbortSignal.any([
            context.signal,
            AbortSignal.timeout(TIMEOUT_SECONDS * 1000),
          ]);
          return await search(query, signal);
        },
      });
    });

    await ctx.tool.transform((editor) => {
      editor.update("webfetch", (tool) => {
        const builtInExecute = tool.execute;

        const checkPermission = async (
          address: string,
          input: { url: string },
          context: Parameters<typeof builtInExecute>[1],
        ): Promise<void> => {
          const { origin } = new URL(address);
          const source = address === input.url
            ? { source: { type: "tool" as const, messageID: context.messageID, id: context.id } }
            : {};
          await ctx.permission.assert({
            sessionID: context.sessionID,
            agent: context.agent,
            ...source,
            metadata: { url: address },
            action: "webfetch",
            resources: [address.split("#")[0]],
            save: [origin, `${origin}/*`],
          });
        };

        tool.execute = async (input, context) => {
          const { url, timeout = TIMEOUT_SECONDS } = input;

          if (await isLocal(url)) return await builtInExecute(input, context);

          const { username, password } = new URL(url);
          if (username || password) throw new Error("The address must not include a user name or a password");

          await checkPermission(url, input, context);

          const signal = AbortSignal.any([
            context.signal,
            AbortSignal.timeout(timeout * 1000),
          ]);
          const page = await readPage(url, signal);

          const isRedirected = new URL(page.url).href !== new URL(url).href;
          if (isRedirected) await checkPermission(page.url, input, context);

          return {
            output: { contentType: "text/markdown", output: page.content },
            content: page.content,
            metadata: { contentType: "text/markdown" },
          };
        };
      });
    });
  },
});

// =====================================================================================================================
// Search
// =====================================================================================================================

/** A page in the results of a search. */
interface FoundPage {
  url: string;
  title: string;
  snippet?: string;
  published_at?: string;
}

/**
 * Searches the web through Keenable.
 *
 * @param query The words to search for.
 * @param signal The signal that stops the search.
 *
 * @returns The found pages, each with an excerpt (in best to worst order).
 *
 * @throws {Error} When Keenable refuses the request.
 */
async function search(query: string, signal: AbortSignal): Promise<WebSearch.Result[]> {
  const { results } = await callKeenable("search", { query }, signal) as { results: FoundPage[] };
  return results.map((page) => ({
    url: page.url,
    title: page.title,
    content: page.snippet ?? "",
    time: page.published_at ? { published: Date.parse(page.published_at) } : {},
  }));
}

// =====================================================================================================================
// Fetch
// =====================================================================================================================

// --- Local pages -----------------------------------------------------------------------------------------------------

/** The IP addresses of this computer and of private networks. */
const LOCAL_IPS = new BlockList();
LOCAL_IPS.addAddress("0.0.0.0");
LOCAL_IPS.addSubnet("127.0.0.0", 8);
LOCAL_IPS.addSubnet("10.0.0.0", 8);
LOCAL_IPS.addSubnet("172.16.0.0", 12);
LOCAL_IPS.addSubnet("192.168.0.0", 16);
LOCAL_IPS.addSubnet("100.64.0.0", 10);
LOCAL_IPS.addAddress("::1", "ipv6");
LOCAL_IPS.addSubnet("fc00::", 7, "ipv6");

/**
 * Checks whether a page is on this computer or in its private network.
 *
 * @param url The address of the page.
 *
 * @returns Whether the page is local.
 */
async function isLocal(url: string): Promise<boolean> {
  const { hostname } = new URL(url);
  try {
    const { address, family } = await lookup(hostname);
    return LOCAL_IPS.check(address, family === 6 ? "ipv6" : "ipv4");
  } catch {
    return false;
  }
}

// --- Public pages ----------------------------------------------------------------------------------------------------

/** A page that Keenable read, or the reason why it could not. */
interface ReadPage {
  url: string;
  content: string;
  stale: boolean;
  error?: { message: string; fix: string };
}

/**
 * Reads a page through Keenable.
 *
 * @param url The public address of the page.
 * @param signal The signal that stops the reading.
 *
 * @returns The address of the page after redirects, and its text (in Markdown).
 *          A copy that may be out of date starts with a warning.
 *
 * @throws {Error} When Keenable refuses the address or cannot read the page.
 */
async function readPage(url: string, signal: AbortSignal): Promise<{ url: string; content: string }> {
  const { results: [page] } = await callKeenable("fetch", {
    urls: [url],
    content: { max_chars: 5_000_000 }, // Large enough for any page: OpenCode shortens long text itself
    retrieval: { max_age_hours: MAX_PAGE_AGE_HOURS },
  }, signal) as { results: ReadPage[] };
  if (page.error) throw new Error(`${page.error.message} ${page.error.fix}`);

  const warning = page.stale ? "The page could not be read live. This is an old copy.\n\n" : "";
  return { url: page.url, content: warning + page.content };
}

// =====================================================================================================================
// Helpers
// =====================================================================================================================

/**
 * Calls the Keenable API, with or without a key (`KEENABLE_API_KEY`).
 *
 * When the limit of requests is reached, waits until it ends and calls again.
 *
 * @param endpoint The endpoint to call (e.g., `"search"`).
 * @param body The parameters of the call.
 * @param signal The signal that stops the call and the waiting.
 *
 * @returns The answer of Keenable.
 *
 * @throws {Error} When Keenable refuses the request, or its limit lasts longer than {@linkcode TIMEOUT_SECONDS}.
 */
async function callKeenable(endpoint: string, body: object, signal: AbortSignal): Promise<unknown> {
  const key = process.env.KEENABLE_API_KEY;
  const path = key ? endpoint : `${endpoint}/public`;
  const response = await fetch(`https://api.keenable.ai/v1/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { "x-api-key": key } : { "x-keenable-title": "OpenCode" }),
    },
    body: JSON.stringify(body),
    signal,
  });

  if (response.status === 429) {
    const waitSeconds = Number(response.headers.get("retry-after"));
    if (waitSeconds > 0 && waitSeconds < TIMEOUT_SECONDS) {
      await sleep(waitSeconds * 1000, undefined, { signal });
      return await callKeenable(endpoint, body, signal);
    }
  }
  if (!response.ok) {
    const request = HttpClientRequest.post(response.url);
    throw new HttpClientError.HttpClientError({
      reason: new HttpClientError.StatusCodeError({
        request,
        response: HttpClientResponse.fromWeb(request, response),
        description: await response.text(),
      }),
    });
  }

  return await response.json();
}
