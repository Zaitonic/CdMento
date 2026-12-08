import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import Notes from "./NotesPage";
import { useStore } from "../../lib/store";

beforeEach(() => {
  useStore.setState({
    notebooks: [],
    sources: [],
    notes: [
      {
        id: "malformed-note",
        notebook: "book",
        title: null,
        content: null,
        document: { type: "doc", content: [null] },
      },
    ] as any,
    active: "book",
    ready: true,
    sync: "Saved",
  });
});

afterEach(() => {
  cleanup();
});

it("opens a note with missing fields and malformed TipTap JSON safely", async () => {
  render(
    <MemoryRouter initialEntries={["/notes?note=malformed-note"]}>
      <Notes />
    </MemoryRouter>,
  );

  const title = await screen.findByRole("textbox", { name: "Note title" });
  expect((title as HTMLInputElement).value).toBe("Untitled note");
  expect(screen.getByText(/0\s+words/)).toBeTruthy();
  expect(
    screen.getByText("Add headings (H2) to build an outline."),
  ).toBeTruthy();
});
