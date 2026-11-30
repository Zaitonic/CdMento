import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ProfilePage from "./ProfilePage";
const { session, mockApi, mockToastSuccess } = vi.hoisted(() => ({
  mockApi: vi.fn(),
  mockToastSuccess: vi.fn(),
  session: {
    account: {
      display_name: "Student",
      email: "student@example.com",
      bio: "",
      study_goal: "",
      avatar: "initials",
      color: "purple",
      id: "account",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    accountError: "",
    user: null,
    demo: { email: "student@example.com" },
    saveAccount: vi.fn(),
    logout: vi.fn(),
    refreshAccount: vi.fn(),
  },
}));
vi.mock("../../lib/Session", () => ({
  useSession: () => session,
  avatarSymbols: { book: "📚", plant: "🌱" },
}));
vi.mock("../../lib/api", () => ({ api: mockApi }));
vi.mock("sonner", () => ({
  toast: { success: mockToastSuccess, error: vi.fn() },
}));
beforeEach(() => {
  vi.clearAllMocks();
  mockApi.mockResolvedValue({ id: "ticket-1" });
});
it("saves customized details without allowing email changes", async () => {
  const user = userEvent.setup();
  render(<ProfilePage />);
  await user.clear(screen.getByLabelText("Display name"));
  await user.type(screen.getByLabelText("Display name"), "Alex");
  await user.click(screen.getByRole("button", { name: "plant avatar" }));
  await user.click(screen.getByRole("button", { name: "green color" }));
  await user.type(screen.getByLabelText("Study goal"), "Learn Python");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(session.saveAccount).toHaveBeenCalledWith({
      display_name: "Alex",
      bio: "",
      study_goal: "Learn Python",
      avatar: "plant",
      color: "green",
    }),
  );
  expect(await screen.findByText("Profile saved. Looking good!")).toBeTruthy();
});
it("keeps edits when saving fails and exposes logout", async () => {
  session.saveAccount.mockRejectedValueOnce(new Error("Connection lost"));
  const user = userEvent.setup();
  render(<ProfilePage />);
  await user.type(screen.getByLabelText("Study goal"), "Keep learning");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Connection lost",
  );
  expect((screen.getByLabelText("Study goal") as HTMLInputElement).value).toBe(
    "Keep learning",
  );
  await user.click(screen.getByRole("button", { name: "Log out" }));
  expect(session.logout).toHaveBeenCalledOnce();
});

it("submits a support report and resets the form after success", async () => {
  const user = userEvent.setup();
  render(<ProfilePage />);
  await user.selectOptions(
    screen.getByLabelText("Category"),
    "Feature request",
  );
  await user.type(screen.getByLabelText("Subject"), "  Add a calendar  ");
  await user.type(
    screen.getByLabelText("Description"),
    "  A weekly study planner would help.  ",
  );
  await user.click(screen.getByRole("button", { name: "Submit Report" }));

  await waitFor(() =>
    expect(mockApi).toHaveBeenCalledWith("/feedback", {
      method: "POST",
      body: JSON.stringify({
        category: "Feature request",
        subject: "Add a calendar",
        message: "A weekly study planner would help.",
      }),
    }),
  );
  expect(mockToastSuccess).toHaveBeenCalledWith(
    "Report submitted — our team will review it.",
  );
  expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("");
  expect(
    (screen.getByLabelText("Description") as HTMLTextAreaElement).value,
  ).toBe("");
});

it("shows a report submission error without clearing the form", async () => {
  mockApi.mockRejectedValueOnce(new Error("Service unavailable"));
  const user = userEvent.setup();
  render(<ProfilePage />);
  await user.type(screen.getByLabelText("Subject"), "Login issue");
  await user.type(
    screen.getByLabelText("Description"),
    "Sign-in fails on mobile.",
  );
  await user.click(screen.getByRole("button", { name: "Submit Report" }));

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Service unavailable",
  );
  expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe(
    "Login issue",
  );
});
