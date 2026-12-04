import { describe, expect, it } from "vitest";
import { isResumableGenerationJob } from "./StudyShared";

describe("generation job recovery", () => {
  const now = 1_800_000_000;

  it("does not restore a busy state for a quota job whose retry time is in the future", () => {
    expect(
      isResumableGenerationJob(
        { kind: "generate", request: { kind: "flashcards" }, status: "waiting", retry_at: now + 60 },
        "flashcards",
        now,
      ),
    ).toBe(false);
  });

  it.each(["queued", "processing"] as const)("resumes an active %s job", (status) => {
    expect(
      isResumableGenerationJob(
        { kind: "generate", request: { kind: "quiz" }, status },
        "quiz",
        now,
      ),
    ).toBe(true);
  });

  it("resumes a waiting job once its retry time has arrived", () => {
    expect(
      isResumableGenerationJob(
        { kind: "generate", request: { kind: "mindmap" }, status: "waiting", retry_at: now },
        "mindmap",
        now,
      ),
    ).toBe(true);
  });
});
