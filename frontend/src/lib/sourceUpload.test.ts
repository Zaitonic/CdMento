import { beforeEach, expect, it, vi } from "vitest";
import { api } from "./api";
import { uploadSource } from "./sourceUpload";

vi.mock("./api", () => ({ api: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

it("sends files over 4 MB as 3 MB multipart parts", async () => {
  vi.mocked(api).mockImplementation(async (path) =>
    path.endsWith("/upload-sessions")
      ? { id: "upload-1" }
      : path.endsWith("/complete")
        ? { source: { id: "source-1" }, job_id: "job-1" }
        : {},
  );
  const file = new File([new Uint8Array(4_200_000)], "lecture.txt");

  await uploadSource(file, "notebook-1");

  const partCalls = vi
    .mocked(api)
    .mock.calls.filter(([path]) => path.includes("/parts/"));
  expect(partCalls).toHaveLength(2);
  expect((partCalls[0][1]?.body as FormData).get("file")).toHaveProperty(
    "size",
    3_000_000,
  );
  expect((partCalls[1][1]?.body as FormData).get("file")).toHaveProperty(
    "size",
    1_200_000,
  );
});

it("bounds best-effort upload-session cleanup after a failed part", async () => {
  const failure = new Error("part failed");
  vi.mocked(api).mockImplementation(async (path) => {
    if (path.endsWith("/upload-sessions")) return { id: "upload-1" };
    if (path.includes("/parts/")) throw failure;
    return {};
  });

  await expect(
    uploadSource(new File(["text"], "notes.txt"), "notebook-1"),
  ).rejects.toBe(failure);
  expect(vi.mocked(api).mock.calls.at(-1)).toEqual([
    "/notebooks/notebook-1/sources/upload-sessions/upload-1",
    { method: "DELETE" },
    5_000,
  ]);
});
