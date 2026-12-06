export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public retryAfter?: number,
    public kind?: string,
  ) {
    super(message);
  }
}
export const AI_REQUEST_TIMEOUT_MS = 75_000;
export const AI_JOB_POLL_TIMEOUT_MS = 70_000;
let token = "";
export function setToken(value: string) {
  token = value;
}
export function authHeaders(): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}
export async function api<T = any>(
  path: string,
  init: RequestInit = {},
  timeoutMs?: number,
): Promise<T> {
  const timeout = timeoutMs ? new AbortController() : null;
  const timer = timeout
    ? setTimeout(() => timeout.abort(), Math.max(1, timeoutMs ?? 30000))
    : null;
  const signal = timeout
    ? init.signal
      ? AbortSignal.any([init.signal, timeout.signal])
      : timeout.signal
    : init.signal;
  let response: Response;
  try {
    response = await fetch("/api/v1" + path, {
      ...init,
      signal,
      headers: {
        ...(init.body instanceof FormData
          ? {}
          : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    });
  } catch (error) {
    if (timeout?.signal.aborted && !init.signal?.aborted) {
      throw new ApiError(
        "This request took too long. Check your connection and retry.",
        408,
      );
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (response.status === 204) return undefined as T;
  let data;
  try {
    data = await response.json();
  } catch {
    const isUpload =
      path.includes("/sources/upload-sessions") ||
      /^\/notebooks\/[^/]+\/sources$/.test(path);
    let message = "The service returned an unreadable response. Please retry.";
    if (response.status === 413) {
      message = isUpload
        ? "The upload request is too large for the server. Try a smaller file or split it."
        : "The request is too large. Reduce its size and retry.";
    } else if (response.status === 500) {
      message = isUpload
        ? "Upload service error. Please retry."
        : "The service encountered an error. Please retry.";
    } else if (isUpload && response.status === 502) {
      message = "Upload failed due to a temporary server error. Please retry.";
    } else if (isUpload && response.status === 504) {
      message = "Upload timed out. Check your connection and retry.";
    } else if ([502, 503, 504].includes(response.status)) {
      message = "The service timed out or is temporarily unreachable. Please retry.";
    } else if (
      typeof window !== "undefined" &&
      ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname)
    ) {
      message = "Cannot reach the Python API. Start npm run dev:all.";
    }
    throw new ApiError(message, response.status);
  }
  if (!response.ok)
    throw new ApiError(
      data.error || "The request could not be completed.",
      response.status,
      data.retry_after,
      data.kind,
    );
  return data;
}
export const json = (value: unknown) => JSON.stringify(value);

export interface BriefEvidence {
  id: string;
  source: string;
  title: string;
  authors: string[];
  year?: number | null;
  venue?: string;
  doi?: string;
  url: string;
  abstract?: string;
  citations?: number;
  scholar_url?: string;
}

export interface BriefPoint {
  text: string;
  evidence_ids: string[];
}

export interface BriefSection {
  heading: string;
  points: BriefPoint[];
}

export interface TopicBrief {
  title: string;
  overview: string;
  overview_evidence_ids: string[];
  sections: BriefSection[];
  key_terms: string[];
  further_reading: string[];
}

export type BriefSupport = "strong" | "partial" | "general" | "evidence-only";

export interface BriefResponse {
  query: string;
  brief: TopicBrief;
  evidence: BriefEvidence[];
  coverage: { ok: string[]; failed: string[] };
  support: BriefSupport;
  cached: boolean;
  generated_at: string;
  ai?: { provider: string; model: string };
}

export function searchBrief(
  query: string,
  sources: string[],
  sort: "relevance" | "newest",
  signal?: AbortSignal,
  timeoutMs?: number,
  yearFrom?: number,
  yearTo?: number,
  papers: Array<{
    id: string;
    sourceId: string;
    title: string;
    authors: string[];
    year?: number;
    venue?: string;
    doi?: string;
    url: string;
    abstract?: string;
    citations?: number;
  }> = [],
): Promise<BriefResponse> {
  return api<BriefResponse>("/search/brief", {
    method: "POST",
    body: json({
      query, sources, sort, year_from: yearFrom, year_to: yearTo,
      papers: papers.map((paper) => ({
        id: paper.id.slice(0, 200),
        source: paper.sourceId,
        title: paper.title.slice(0, 500),
        authors: paper.authors.slice(0, 50),
        year: paper.year,
        venue: paper.venue?.slice(0, 300),
        doi: paper.doi?.slice(0, 300),
        url: paper.url.slice(0, 2000),
        abstract: paper.abstract?.slice(0, 3000),
        citations: paper.citations,
      })),
    }),
    signal,
  }, timeoutMs);
}

export async function waitForJob(
  id: string,
  onProgress?: (job: any) => void,
  options: {
    timeoutMs?: number;
    pollTimeoutMs?: number;
    signal?: AbortSignal;
  } = {},
) {
  const timeoutMs = options.timeoutMs ?? 6 * 60 * 1000;
  const pollTimeoutMs = options.pollTimeoutMs ?? AI_JOB_POLL_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const signal = options.signal;
  for (let i = 0; i < 240; i++) {
    if (signal?.aborted) throw new ApiError("Processing was cancelled.", 499);
    if (Date.now() > deadline) {
      throw new Error(
        "Processing took too long. Check your connection, then retry.",
      );
    }
    let job;
    try {
      job = await api("/jobs/" + id, {}, pollTimeoutMs);
    } catch (e: any) {
      if (e.status === 404)
        throw new Error(
          "This job is no longer available. It may have been removed or reset.",
        );
      throw e;
    }
    onProgress?.(job);
    if (job.status === "completed") return job;
    if (job.status === "failed") {
      const error = new Error(job.error || "Processing failed.");
      (error as Error & { kind?: string }).kind = job.error_kind;
      throw error;
    }
    const retryDelay =
      job.status === "waiting" && job.retry_at
        ? Math.max(1500, job.retry_at * 1000 - Date.now())
        : 1500;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(retryDelay, Math.max(0, deadline - Date.now()))),
    );
  }
  throw new Error(
    "Processing is still running. You can return to this notebook later.",
  );
}

// Fetch protected originals with the same session as JSON requests. No token in URLs.
export async function sourceFile(
  id: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const timeout = AbortSignal.timeout(30_000);
  try {
    const response = await fetch(
      `/api/v1/sources/${encodeURIComponent(id)}/file`,
      {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      },
    );
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new ApiError(
        data.error || "The original file could not be opened.",
        response.status,
      );
    }
    return await response.blob();
  } catch (error) {
    if (timeout.aborted)
      throw new ApiError(
        "The PDF download timed out. Retry the original or read the extracted text below.",
        408,
      );
    throw error;
  }
}
