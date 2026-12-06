import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SourcesPage from "./SourcesPage";
import { useStore } from "../../lib/store";
import { api, waitForJob } from "../../lib/api";
vi.mock("../../lib/api", () => ({
  api: vi.fn(),
  waitForJob: vi.fn(),
  sourceFile: vi.fn(),
  json: JSON.stringify,
}));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api).mockImplementation(async (path) =>
    path === "/ai/status"
      ? {
          configured: false,
          free_only: true,
          message: "Key needed",
          providers: [],
          approved_providers: [],
        }
      : [],
  );
  useStore.setState({
    ready: true,
    active: "notebook-test",
    notebooks: [{ id: "notebook-test", name: "Programming", color: "purple" }],
    sources: [],
    notes: [],
    flush: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn().mockResolvedValue(undefined),
  });
});
it("keeps reviewer generation disabled while exposing upload and paste", () => {
  render(<MemoryRouter><SourcesPage /></MemoryRouter>);
  expect(
    screen
      .getByRole("button", { name: "Create reviewer" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen.getByRole("button", { name: "Paste text instead" }),
  ).toBeTruthy();
  expect(api).not.toHaveBeenCalledWith(
    expect.stringContaining("/generations"),
    expect.anything(),
  );
});
it("does not render zero counts in the extracted source status", async () => {
  useStore.setState({
    sources: [
      {
        id: "source-test",
        notebook: "notebook-test",
        name: "Chapter.txt",
        text: "Readable material",
        type: "txt",
        date: "2026-12-06",
        status: "ready",
      },
    ],
  });
  vi.mocked(api).mockImplementation(async (path) =>
    path === "/sources/source-test/preview"
      ? {
          text: "Readable material",
          chunks: [],
          page_count: 3,
          ocr_pages: [],
          unreadable_pages: [],
          status: "ready",
        }
      : path === "/ai/status"
        ? { configured: false, free_only: true, providers: [] }
        : [],
  );

  render(<MemoryRouter><SourcesPage /></MemoryRouter>);

  const status = await screen.findByText(/Text available on/);
  expect(status.textContent).toContain("Text available on 3 of 3 pages.");
  expect(status.textContent).not.toContain(".0 Check");
  expect(screen.queryByText(/^0$/)).toBeNull();
});
it("saves pasted material through the existing document ingestion pipeline", async () => {
  vi.mocked(api).mockImplementation(async (path) =>
    path.endsWith("/complete")
      ? { source: { id: "source-test" }, job_id: "job-test" }
      : path.endsWith("/upload-sessions") ? { id: "upload-test" } : path === "/ai/status"
        ? {
            configured: false,
            free_only: true,
            providers: [],
            approved_providers: [],
          }
        : [],
  );
  const user = userEvent.setup();
  render(<MemoryRouter><SourcesPage /></MemoryRouter>);
  await user.click(screen.getByRole("button", { name: "Paste text instead" }));
  await user.type(screen.getByLabelText("Source title"), "JavaScript basics");
  await user.type(
    screen.getByLabelText("Study material"),
    "Variables store values.",
  );
  await user.click(screen.getByRole("button", { name: "Save text source" }));
  await waitFor(() =>
    expect(waitForJob).toHaveBeenCalledWith(
      "job-test",
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ),
  );
  const [path, request] = vi
    .mocked(api)
    .mock.calls.find(([path]) => path.endsWith("/parts/0"))!;
  expect(path).toBe("/notebooks/notebook-test/sources/upload-sessions/upload-test/parts/0");
  expect(api).toHaveBeenCalledWith(
    "/notebooks/notebook-test/sources/upload-sessions",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ name: "JavaScript basics.txt", size: 23 }),
      signal: expect.any(AbortSignal),
    }),
    30000,
  );
  const file = (request?.body as FormData).get("file") as File;
  expect(file.size).toBe(23);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
it("preserves pasted text if the upload fails", async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path.endsWith("/upload-sessions")) throw new Error("Connection interrupted");
    return path === "/ai/status"
      ? {
          configured: false,
          free_only: true,
          providers: [],
          approved_providers: [],
        }
      : [];
  });
  const user = userEvent.setup();
  render(<MemoryRouter><SourcesPage /></MemoryRouter>);
  await user.click(screen.getByRole("button", { name: "Paste text instead" }));
  await user.type(screen.getByLabelText("Source title"), "My notes");
  await user.type(screen.getByLabelText("Study material"), "Keep this draft.");
  await user.click(screen.getByRole("button", { name: "Save text source" }));
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Save text source" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(
    (screen.getByLabelText("Study material") as HTMLTextAreaElement).value,
  ).toBe("Keep this draft.");
});
it("re-enables uploads if refreshing workspace state stalls after an error", async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path.endsWith("/upload-sessions")) return { id: "upload-test" };
    if (path.includes("/parts/")) throw new Error("Upload failed");
    return path === "/ai/status"
      ? { configured: false, free_only: true, providers: [] }
      : [];
  });
  useStore.setState({ refresh: vi.fn(() => new Promise<void>(() => {})) });
  const user = userEvent.setup();
  render(<MemoryRouter><SourcesPage /></MemoryRouter>);
  await user.upload(
    screen.getByLabelText("Upload source files"),
    new File(["notes"], "notes.txt", { type: "text/plain" }),
  );

  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Upload files" }).hasAttribute("disabled"),
    ).toBe(false),
  );
});
