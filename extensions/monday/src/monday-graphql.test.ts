import { describe, expect, it } from "vitest";

import { MondayApiError, mondayGraphQL } from "./monday-graphql.js";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

describe("mondayGraphQL", () => {
  it("POSTs to api.monday.com with the right headers and body", async () => {
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    const fetchFn: typeof fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return jsonResponse({ data: { ok: true } });
    };
    const res = await mondayGraphQL<{ ok: boolean }>({
      apiToken: "tok-1",
      query: "query Foo { me { id } }",
      variables: { x: 1 },
      fetchFn,
    });
    expect(res).toEqual({ ok: true });
    expect(capturedUrl).toBe("https://api.monday.com/v2");
    expect(capturedInit?.method).toBe("POST");
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("tok-1");
    expect(headers["Content-Type"]).toBe("application/json");
    const body = JSON.parse(String(capturedInit?.body));
    expect(body.query).toContain("query Foo");
    expect(body.variables).toEqual({ x: 1 });
  });

  it("throws MondayApiError when the body has graphql errors", async () => {
    const fetchFn: typeof fetch = async () =>
      jsonResponse({
        errors: [{ message: "Not authenticated", extensions: { code: "UserUnauthorizedException" } }],
      });
    await expect(
      mondayGraphQL({ apiToken: "tok", query: "x", fetchFn }),
    ).rejects.toBeInstanceOf(MondayApiError);
  });

  it("throws MondayApiError on non-2xx HTTP", async () => {
    const fetchFn: typeof fetch = async () =>
      jsonResponse({ errors: [{ message: "rate limited" }] }, { status: 429 });
    const promise = mondayGraphQL({ apiToken: "tok", query: "x", fetchFn });
    await expect(promise).rejects.toMatchObject({ status: 429 });
  });

  it("throws when response body isn't JSON", async () => {
    const fetchFn: typeof fetch = async () =>
      new Response("<html>oops</html>", {
        status: 502,
        headers: { "Content-Type": "text/html" },
      });
    await expect(
      mondayGraphQL({ apiToken: "tok", query: "x", fetchFn }),
    ).rejects.toBeInstanceOf(MondayApiError);
  });
});
