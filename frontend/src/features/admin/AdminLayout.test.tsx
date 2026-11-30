import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import AdminLayout from "./AdminLayout";

vi.mock("../../lib/Session", () => ({
  useSession: () => ({
    account: { display_name: "Admin User", email: "admin@example.com" },
    logout: vi.fn(),
  }),
}));

it("opens the mobile navigation and closes it after selecting a section", async () => {
  const user = userEvent.setup();
  const onSelectTab = vi.fn();
  const { container } = render(
    <MemoryRouter initialEntries={["/admin"]}>
      <AdminLayout
        section="dashboard"
        title="Dashboard Overview"
        refreshing={false}
        onRefresh={vi.fn()}
        onSelectTab={onSelectTab}
      >
        <p>Dashboard content</p>
      </AdminLayout>
    </MemoryRouter>,
  );

  await user.click(screen.getByRole("button", { name: "Open admin menu" }));
  expect(
    container.querySelector(".admin-sidebar")?.classList.contains("is-open"),
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: "Access Logs" }));
  expect(onSelectTab).toHaveBeenCalledWith("access");
  expect(
    container.querySelector(".admin-sidebar")?.classList.contains("is-open"),
  ).toBe(false);
});
