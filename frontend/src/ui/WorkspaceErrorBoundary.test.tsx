import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WorkspaceErrorBoundary } from "./WorkspaceErrorBoundary";

it("recovers a failed workspace panel when retry is selected", async () => {
  let fail = true;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  function FlakyPanel() {
    if (fail) throw new Error("test component failure");
    return <p>Panel recovered</p>;
  }

  render(
    <WorkspaceErrorBoundary>
      <FlakyPanel />
    </WorkspaceErrorBoundary>,
  );

  expect(screen.getByRole("alert").textContent).toContain(
    "temporarily unavailable",
  );
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry section" }));

  expect(await screen.findByText("Panel recovered")).toBeTruthy();
  log.mockRestore();
});
