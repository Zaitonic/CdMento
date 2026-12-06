import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_JOB_POLL_TIMEOUT_MS, AI_REQUEST_TIMEOUT_MS, api, searchBrief, waitForJob } from "./api";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("searchBrief request serialization", () => {
  it("sends all supported source IDs and clamps paper fields to the API schema", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const sources = [
      "semantic", "crossref", "openalex", "europepmc", "arxiv", "pubmed",
      "google_scholar",
    ];

    const paper = {
      id: "paper-1",
      sourceId: "google_scholar",
      title: "IT fundamentals",
      authors: ["Ada Lovelace"],
      year: 2023,
      venue: "Journal of IT",
      doi: "10.1/it",
      url: "https://example.org/it",
      abstract: "x".repeat(4000),
      citations: 12,
      sourceName: "Google Scholar",
      rank: 4,
    };
    await searchBrief("IT fundamentals", sources, "relevance", undefined, undefined, 2023, 2024, [paper]);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.sources).toEqual(sources);
    expect(body.year_from).toBe(2023);
    expect(body.year_to).toBe(2024);
    expect(body.papers[0].source).toBe("google_scholar");
    expect(body.papers[0].abstract).toHaveLength(3000);
    expect(body.papers[0]).not.toHaveProperty("sourceId");
    expect(body.papers[0]).not.toHaveProperty("sourceName");
    expect(body.papers[0]).not.toHaveProperty("rank");
    expect(Object.keys(body.papers[0]).sort()).toEqual([
      "abstract", "authors", "citations", "doi", "id", "source", "title", "url", "venue", "year",
    ]);
  });
});

describe("AI request timeout policy", () => {
  it("leaves room for Vercel to finish long AI generations and job polls", () => {
    expect(AI_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(65_000);
    expect(AI_JOB_POLL_TIMEOUT_MS).toBeGreaterThanOrEqual(65_000);
  });
});

describe("non-JSON API failures", () => {
  it.each([502, 503, 504])("shows a retryable message for an HTML %s response", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Gateway error", { status })));

    await expect(api("/notebooks/example/generations", {}, 1000)).rejects.toMatchObject({
      message: "The service timed out or is temporarily unreachable. Please retry.",
      status,
    });
  });

  it.each([
    { status: 413, message: "The upload request is too large for the server." },
    { status: 500, message: "Upload service error." },
    { status: 502, message: "Upload failed due to a temporary server error." },
    { status: 504, message: "Upload timed out." },
  ])("shows a clear upload message for an HTML $status response", async ({ status, message }) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Gateway error", { status })));

    await expect(
      api("/notebooks/example/sources/upload-sessions/upload-1/complete", {}, 1000),
    ).rejects.toMatchObject({
      message: expect.stringContaining(message),
      status,
    });
  });

  it("shows a service error for non-JSON 500 responses outside uploads", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Internal error", { status: 500 })));

    await expect(api("/artifacts/reviewer-1/save-note", {}, 1000)).rejects.toMatchObject({
      message: "The service encountered an error. Please retry.",
      status: 500,
    });
  });
});

describe("authentication API responses", () => {
  it("preserves valid JSON login responses", async () => {
    const loginResponse = {
      token: "test-session-token",
      profile: {
        uid: "test-user",
        email: "student@example.com",
        displayName: "Student",
        emailVerified: true,
        kind: "password",
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(loginResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(
      api("/auth/email/login", {
        method: "POST",
        body: JSON.stringify({
          email: "student@example.com",
          password: "test-only-password",
          remember: false,
        }),
      }),
    ).resolves.toEqual(loginResponse);
  });
});

describe("generation job polling", () => {
  it("continues polling after a deferred quota job until it completes", async () => {
    vi.useFakeTimers();
    const retryAt = Math.ceil(Date.now() / 1000) + 5;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "job-1", status: "waiting", retry_at: retryAt }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "job-1", status: "completed" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const pending = waitForJob("job-1", undefined, { timeoutMs: 10_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    const result = await pending;

    expect(result.status).toBe("completed");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
