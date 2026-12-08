import { beforeEach, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => vi.fn());
vi.mock("./lib/api", () => ({ api: apiMock, json: JSON.stringify }));

import { activeNotebookKey, useStore } from "./lib/store";

const notebooks = [
  { id: "a", name: "Alpha", color: "purple" },
  { id: "b", name: "Beta", color: "blue" },
  { id: "c", name: "Gamma", color: "green" },
];

function workspace(owner: string, books = notebooks) {
  apiMock.mockImplementation(async (path: string) =>
    path === "/me"
      ? { id: owner }
      : { notebooks: books, sources: [], notes: [] },
  );
}

beforeEach(() => {
  localStorage.clear();
  apiMock.mockReset();
  useStore.setState({
    notebooks: [],
    sources: [],
    notes: [],
    active: "",
    dark: false,
    ready: false,
    owner: "",
    sync: "Connecting…",
    pendingImport: null,
    recovery: null,
    selectedSources: null,
  });
});

it("restores the selected notebook for the signed-in account after refresh", async () => {
  localStorage.setItem(activeNotebookKey("alice"), "b");
  workspace("alice");
  await useStore.getState().initialize();
  expect(useStore.getState().active).toBe("b");
  useStore.getState().set({ active: "a" });
  expect(localStorage.getItem(activeNotebookKey("alice"))).toBe("a");
});

it("falls back to the first notebook when the saved notebook was deleted", async () => {
  localStorage.setItem(activeNotebookKey("alice"), "deleted-notebook");
  workspace("alice");
  await useStore.getState().initialize();
  expect(useStore.getState().active).toBe("a");
  expect(localStorage.getItem(activeNotebookKey("alice"))).toBe("a");
});

it("keeps selections separate for each account in the same browser", async () => {
  localStorage.setItem(activeNotebookKey("alice"), "b");
  localStorage.setItem(activeNotebookKey("bob"), "c");
  workspace("alice");
  await useStore.getState().initialize();
  expect(useStore.getState().active).toBe("b");
  workspace("bob");
  await useStore.getState().initialize();
  expect(useStore.getState().active).toBe("c");
});

it("normalizes partial or malformed workspace records returned by the API", async () => {
  apiMock.mockImplementation(async (path: string) =>
    path === "/me"
      ? { id: "alice" }
      : {
          notebooks: [null, { id: "book" }],
          sources: null,
          notes: [
            null,
            {
              id: "note",
              notebook: "book",
              title: null,
              content: null,
              document: { type: "doc", content: [null] },
            },
          ],
        },
  );

  await useStore.getState().initialize();

  const state = useStore.getState();
  expect(state.ready).toBe(true);
  expect(state.notebooks).toEqual([
    { id: "book", name: "Untitled notebook", color: "lavender" },
  ]);
  expect(state.sources).toEqual([]);
  expect(state.notes).toEqual([
    {
      id: "note",
      notebook: "book",
      title: "Untitled note",
      content: "",
      document: { type: "doc", content: [null] },
    },
  ]);
});

it("ignores a corrupted unsaved-workspace cache without blocking hydration", async () => {
  localStorage.setItem("cdmento-unsaved-alice", "{broken json");
  workspace("alice");

  await useStore.getState().initialize();

  expect(useStore.getState().ready).toBe(true);
  expect(useStore.getState().recovery).toBeNull();
});
