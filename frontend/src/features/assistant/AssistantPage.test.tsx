import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AssistantPage from "./AssistantPage";
import { useStore } from "../../lib/store";
import { api } from "../../lib/api";

vi.mock("../../lib/api", () => ({
  api: vi.fn(),
  waitForJob: vi.fn(),
  json: JSON.stringify,
}));

vi.mock("../ai/AIAccess", () => ({
  useAI: () => ({
    ready: true,
    loading: false,
    status: { configured: true, state: "ready", providers: [], approved_providers: [] },
    refresh: vi.fn(),
  }),
  AIAccess: () => null,
}));

const sampleReply = {
  id: "msg-assistant-1",
  role: "assistant",
  text: [
    "The main topics are:",
    "",
    "1. **Project objectives and requirements** — core student and admin workflows.",
    "",
    "2. **Development methodology** — iterative Agile sprints using `FastAPI`.",
  ].join("\n"),
  citations: [
    {
      source_id: "src-docx",
      name: "chapter_1-to-3_technical_documentation_version12.docx",
      section: 3,
      quote: "The project uses an iterative Agile methodology.",
    },
  ],
  ai: { provider: "numes", model: "deepseek/deepseek-v4.1-flash:free" },
};

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useStore.setState({
    ready: true,
    active: "nb-1",
    owner: "user-1",
    notebooks: [{ id: "nb-1", name: "Capstone", color: "purple" }],
    sources: [
      {
        id: "src-docx",
        notebook: "nb-1",
        name: "chapter_1-to-3_technical_documentation_version12.docx",
        text: "Sample source text",
        type: "docx",
        date: "2026-12-06",
        status: "ready",
      },
    ],
    notes: [],
    selectedSources: null,
    flush: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn().mockResolvedValue(undefined),
  });
});

it("renders markdown formatting in conversation messages instead of raw asterisks", async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/notebooks/nb-1/conversations") {
      return [
        {
          id: "conv-1",
          notebook: "nb-1",
          title: "Topics chat",
          created_at: "2026-12-06T00:00:00Z",
          updated_at: "2026-12-06T00:00:00Z",
          message_count: 2,
        },
      ];
    }
    if (path === "/notebooks/nb-1/conversations/conv-1") {
      return {
        id: "conv-1",
        messages: [
          { id: "msg-user-1", role: "user", text: "What are the **topics**?" },
          sampleReply,
        ],
      };
    }
    return [];
  });

  const user = userEvent.setup();
  const { container } = render(
    <MemoryRouter initialEntries={["/chat?conversation=conv-1"]}>
      <AssistantPage />
    </MemoryRouter>,
  );

  await waitFor(() => {
    expect(screen.getByText("Project objectives and requirements")).toBeTruthy();
  });

  expect(container.querySelectorAll(".message strong").length).toBeGreaterThanOrEqual(3);
  expect(container.querySelector("article.message.assistant ol")).toBeTruthy();
  expect(container.querySelector("article.message.assistant code")?.textContent).toBe("FastAPI");
  expect(container.querySelector("article.message.assistant")?.textContent).not.toContain("**");

  await user.click(screen.getByRole("button", { name: "Save to Notes" }));
  const notes = useStore.getState().notes;
  expect(notes.length).toBe(1);
  expect(notes[0].content).toContain("<strong>Project objectives and requirements</strong>");
  expect(notes[0].content).toContain("<code>FastAPI</code>");
});
