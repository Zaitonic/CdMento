import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { AuthPage, Landing, ActionPage } from "./public/PublicPages";
import Root from "./Root";
import { safeNext } from "./lib/paths";
const healthMock = vi.hoisted(() => vi.fn());
vi.mock("./lib/api", () => ({ api: healthMock, json: JSON.stringify, setToken: vi.fn() }));
beforeEach(() => healthMock.mockReset().mockResolvedValue({auth_mode: "google"}));
vi.mock("./lib/auth", () => ({ firebaseAuth: null }));
function page(element: React.ReactNode, path = "/") {
  return render(<MemoryRouter initialEntries={[path]}>{element}</MemoryRouter>);
}
describe("public site and authentication", () => {
  it("switches themes and restores the saved choice on another public page", async () => {
    localStorage.setItem("cdmento-public-theme", "light");
    const user = userEvent.setup();
    const view = page(<Root />);
    await user.click(
      screen.getByRole("button", { name: "Switch to dark mode" }),
    );
    expect(document.documentElement.dataset.publicTheme).toBe("dark");
    expect(localStorage.getItem("cdmento-public-theme")).toBe("dark");
    await user.click(screen.getByRole("link", { name: "Try the live demo" }));
    expect(document.documentElement.dataset.publicTheme).toBe("dark");
    view.unmount();
    page(<Root />, "/get-app");
    expect(
      screen.getByRole("button", { name: "Switch to light mode" }),
    ).toBeTruthy();
    expect(document.documentElement.dataset.publicTheme).toBe("dark");
    await user.click(
      screen.getByRole("button", { name: "Switch to light mode" }),
    );
    expect(document.documentElement.dataset.publicTheme).toBe("light");
    expect(localStorage.getItem("cdmento-public-theme")).toBe("light");
  });
  it("keeps return destinations inside known workspace routes", () => {
    expect(safeNext("/notes?subject=biology")).toBe("/notes?subject=biology");
    for (const value of [
      "https://example.com",
      "//example.com",
      "/login",
      "/notes/../../login",
      null,
    ])
      expect(safeNext(value)).toBe("/workspace");
  });
  it("redirects a signed-out workspace visit to login", async () => {
    page(<Root />, "/notes");
    expect(
      await screen.findByRole("heading", { name: /Welcome back/ }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Create an account" })
        .getAttribute("href"),
    ).toContain("next=%2Fnotes");
  });
  it("describes available AI tools without claiming they are coming soon", () => {
    page(<Landing />);
    expect(
      screen.getByText(/AI reviewers, source-grounded chat, academic search/),
    ).toBeTruthy();
    expect(
      screen.queryByText(/AI-assisted study tools are coming soon/),
    ).toBeNull();
  });
  it("lets visitors study programming cards and complete a scored quiz", async () => {
    const user = userEvent.setup();
    page(<Landing />);
    expect(await screen.findByText("Card 1 of 5")).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Reveal flashcard answer" }),
    );
    expect(
      screen.getByRole("button", { name: "Show flashcard question" })
        .textContent,
    ).toContain("let score = 10;");
    await user.click(screen.getByRole("button", { name: "Next flashcard" }));
    expect(screen.getByText("Card 2 of 5")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reveal flashcard answer" }),
    ).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Quick Quiz" }).at(-1)!);
    expect(
      (
        screen.getByRole("button", {
          name: "Next question",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: /B: const score/ }));
    expect(screen.getByText(/Not quite/)).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: /A: let score/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await user.click(screen.getAllByRole("button", { name: "Flashcards" }).at(-1)!);
    expect(screen.getByText("Card 2 of 5")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Quick Quiz" }).at(-1)!);
    await user.click(screen.getByRole("button", { name: "Next question" }));
    for (const answer of ['B: "Hello"', "B: 5", "B: 3 times", "C: 8"]) {
      await user.click(screen.getByRole("button", { name: answer }));
      await user.click(
        screen.getByRole("button", {
          name: answer === "C: 8" ? "See my score" : "Next question",
        }),
      );
    }
    expect(screen.getByText("You scored 4 out of 5!")).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Try the quiz again" }),
    );
    expect(screen.getByText("Question 1 of 5")).toBeTruthy();
    expect(screen.getByText("0 correct so far")).toBeTruthy();
  });
  it("lets guests create and save a reviewer into editable sample notes", async () => {
    const user = userEvent.setup();
    page(<Landing />);
    await user.click(screen.getAllByRole("button", { name: "Sources & Reviewer" }).at(-1)!);
    await user.click(screen.getByRole("button", { name: /Create reviewer/ }));
    expect(screen.getByText("Summary")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Practice questions/ }));
    expect(screen.getByText(/What does a variable do/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save to Notes" }));
    expect((screen.getByLabelText("My Programming 101 notes") as HTMLTextAreaElement).value).toContain("Programs combine data and instructions");
  });
  it("keeps sample notes separate by topic and saves the active reviewer to those notes", async () => {
    const user = userEvent.setup();
    page(<Landing />);
    await user.click(screen.getAllByRole("button", { name: "Notes" }).at(-1)!);
    await user.clear(screen.getByLabelText("My Programming 101 notes"));
    await user.type(screen.getByLabelText("My Programming 101 notes"), "My JavaScript study notes");

    await user.selectOptions(screen.getByLabelText("Sample topic"), "Cell Biology");
    const biologyNotes = screen.getByLabelText("My Cell Biology notes") as HTMLTextAreaElement;
    expect(biologyNotes.value.toLowerCase()).toContain("nucleus");
    expect(biologyNotes.value.toLowerCase()).toContain("mitochondria");
    expect(biologyNotes.value).not.toContain("JavaScript");

    await user.click(screen.getAllByRole("button", { name: "Sources & Reviewer" }).at(-1)!);
    await user.click(screen.getByRole("button", { name: /Create reviewer/ }));
    await user.click(screen.getByRole("button", { name: "Save to Notes" }));
    expect((screen.getByLabelText("My Cell Biology notes") as HTMLTextAreaElement).value).toContain("Cell membrane");
    await user.selectOptions(screen.getByLabelText("Sample topic"), "Programming 101");
    expect((screen.getByLabelText("My Programming 101 notes") as HTMLTextAreaElement).value).toContain("My JavaScript study notes");
  });
  it("provides source-grounded guest chat and sample paper search with citation styles", async () => {
    const user = userEvent.setup();
    page(<Landing />);
    await user.click(screen.getAllByRole("button", { name: "AI Chat" }).at(-1)!);
    await user.click(screen.getByRole("button", { name: "Explain the big idea" }));
    expect(screen.getByText(/Think of a program as a set of small instructions/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open source/ })).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Academic Search" }).at(-1)!);
    expect(screen.getByRole("tab", { name: "Papers" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Structure and Interpretation of Computer Programs")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Citation style"), "IEEE");
    expect(screen.getByText(/H\. Abelson & G\. J\. Sussman, “Structure and Interpretation/)).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Answer" }));
    expect(screen.getByText("Study overview")).toBeTruthy();
  });
  it("switches guest sample topics and exposes an interactive mind map", async () => {
    const user = userEvent.setup();
    page(<Landing />);
    await user.selectOptions(screen.getByLabelText("Sample topic"), "Cell Biology");
    await user.click(screen.getAllByRole("button", { name: "Mind Maps" }).at(-1)!);
    await user.click(screen.getByRole("button", { name: /^Mitochondria$/ }));
    expect(screen.getByText(/release energy and produce ATP/)).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "Flashcards" }).at(-1)!);
    expect(screen.getByText("What does the nucleus do?")).toBeTruthy();
  });
  it("does not leave programming answers or map selections when switching sample topics", async () => {
    const user = userEvent.setup();
    page(<Landing />);
    await user.click(screen.getAllByRole("button", { name: "AI Chat" }).at(-1)!);
    await user.click(screen.getByRole("button", { name: "Explain the big idea" }));
    await user.selectOptions(screen.getByLabelText("Sample topic"), "Cell Biology");
    expect(screen.queryByText(/Think of a program as a set of small instructions/)).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Mind Maps" }).at(-1)!);
    await user.selectOptions(screen.getByLabelText("Sample topic"), "Programming 101");
    await user.click(screen.getByRole("button", { name: "Variables" }));
    await user.selectOptions(screen.getByLabelText("Sample topic"), "Cell Biology");
    expect(screen.queryByText(/^Variables:/)).toBeNull();
    expect(screen.getByRole("button", { name: "Nucleus" })).toBeTruthy();
  });
  it("keeps every guest demo feature on Cell Biology content", () => {
    page(<Landing />);
    fireEvent.change(screen.getByLabelText("Sample topic"), { target: { value: "Cell Biology" } });
    for (const feature of ["Sources & Reviewer", "AI Chat", "Academic Search", "Mind Maps", "Flashcards", "Quick Quiz", "Notes", "Focus Timer"]) {
      fireEvent.click(screen.getAllByRole("button", { name: feature }).at(-1)!);
      const renderedText = document.body.textContent ?? "";
      expect(renderedText).not.toMatch(/JavaScript basics|variables give values names|What does a variable do\?/i);
      expect(renderedText).toContain("Cell Biology");
    }
  });
  it("validates signup passwords before making an account request", async () => {
    const user = userEvent.setup();
    page(<AuthPage mode="signup" />, "/signup");
    await user.type(await screen.findByLabelText("Your name"), "Test Learner");
    await user.type(
      screen.getByLabelText("Email address"),
      "learner@example.com",
    );
    await user.type(
      screen.getByLabelText("Password", { exact: true }),
      "short",
    );
    await user.type(
      screen.getByLabelText("Confirm password", { exact: true }),
      "different",
    );
    await user.click(screen.getByRole("button", { name: "Create my account" }));
    expect(screen.getByText("Use at least 8 characters.")).toBeTruthy();
    expect(screen.getByText(/Your passwords don't match/)).toBeTruthy();
  });
  it("supports showing the password", async () => {
    const user = userEvent.setup();
    page(<AuthPage mode="login" />, "/login");
    const password = await screen.findByLabelText("Password", { exact: true });
    await user.type(password, "example-only");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(password.getAttribute("type")).toBe("text");
  });
  it("does not claim a password reset was sent without account services", async () => {
    healthMock.mockResolvedValue({auth_mode: "unavailable"});
    page(<AuthPage mode="reset" />, "/forgot-password");
    expect(await screen.findByText(/reach account services/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send reset link" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Check your inbox." })).toBeNull();
  });
  it("rejects email-action URLs without a valid action and code", () => {
    page(<ActionPage />, "/auth/action?mode=unknown");
    expect(
      screen.getByRole("heading", { name: "This link isn’t valid." }),
    ).toBeTruthy();
  });
  it("opens Get the app as a separate public page from mobile navigation", async () => {
    page(<Root />);
    expect(screen.queryByText("Coming soon")).toBeNull();
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);
    expect(
      screen
        .getByRole("button", { name: "Close navigation" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    const appLink = screen.getByRole("button", { name: "Get the app" });
    fireEvent.click(appLink);
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: /Your study space/,
      }),
    ).toBeTruthy();
    expect(screen.getByText(/Chrome, Edge, or Brave/)).toBeTruthy();
    expect(screen.getByText(/Safari/)).toBeTruthy();
  });
  it("opens the install page from the public footer action", async () => {
    const user = userEvent.setup();
    page(<Root />);
    await user.click(screen.getByRole("button", { name: "Get the App" }));
    expect(await screen.findByRole("heading", { level: 1, name: /Your study space/ })).toBeTruthy();
  });
  it("uses the browser install prompt when the PWA event is available", async () => {
    const user = userEvent.setup();
    page(<Root />);
    const prompt = vi.fn().mockResolvedValue(undefined);
    const installEvent = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" as const, platform: "web" }),
    });
    fireEvent(window, installEvent);
    await user.click(screen.getByRole("button", { name: "Get the app" }));
    expect(prompt).toHaveBeenCalledOnce();
  });
});
