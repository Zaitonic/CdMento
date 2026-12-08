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

it("falls back to the saved text when stored TipTap structure is invalid", async () => {
  useStore.setState({
    notes: [
      {
        id: "invalid-structure",
        notebook: "book",
        title: "Saved note",
        content: "Safe saved text remains available.",
        // Text nodes cannot be direct children of a ProseMirror document.
        document: {
          type: "doc",
          content: [{ type: "text", text: "Invalid document structure" }],
        },
      },
    ] as any,
  });

  render(
    <MemoryRouter initialEntries={["/notes?note=invalid-structure"]}>
      <Notes />
    </MemoryRouter>,
  );

  expect(
    await screen.findByRole("textbox", { name: "Note title" }),
  ).toBeTruthy();
  expect(screen.getByText("Safe saved text remains available.")).toBeTruthy();
  expect(screen.queryByText(/couldn’t open this workspace/i)).toBeNull();
});
