import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { useFocusRegions } from "./useFocusRegions";

// Sample regions. The list comes first in the page, so the cycle order must come from the region model, not the DOM.
function Regions() {
  const focused = useFocusRegions();
  return (
    <div style={{ display: "flex", gap: 16 }}>
      <section data-region="list" aria-label="List">
        <button type="button">Layout</button>
        <button type="button">Connect</button>
      </section>
      <nav data-region="sidebar" aria-label="Resources">
        <div hidden>
          <button type="button">Hidden kind</button>
        </div>
        <button type="button">Go to kind</button>
        <button type="button">Pods</button>
      </nav>
      <p>
        Focused region: <output>{focused ?? "none"}</output>
      </p>
    </div>
  );
}

const meta = { title: "Keyboard/Focus regions", component: Regions } satisfies Meta<typeof Regions>;
export default meta;
type Story = StoryObj<typeof meta>;

export const F6CyclesRegions: Story = {
  play: async ({ canvas }) => {
    await userEvent.keyboard("{F6}");
    await expect(canvas.getByRole("button", { name: "Go to kind" })).toHaveFocus();
    await expect(canvas.getByRole("status")).toHaveTextContent("sidebar");
    await userEvent.keyboard("{F6}");
    await expect(canvas.getByRole("button", { name: "Layout" })).toHaveFocus();
    await expect(canvas.getByRole("status")).toHaveTextContent("list");
    await userEvent.keyboard("{F6}");
    await expect(canvas.getByRole("button", { name: "Go to kind" })).toHaveFocus();
    await userEvent.keyboard("{Shift>}{F6}{/Shift}");
    await expect(canvas.getByRole("button", { name: "Layout" })).toHaveFocus();
  },
};

export const ReturnsToTheLastFocus: Story = {
  play: async ({ canvas }) => {
    await userEvent.keyboard("{F6}");
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Pods" })).toHaveFocus();
    await userEvent.keyboard("{F6}{F6}");
    await expect(canvas.getByRole("button", { name: "Pods" })).toHaveFocus();
  },
};

export const EscapeReturnsToTheList: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Connect" }));
    await userEvent.click(canvas.getByRole("button", { name: "Pods" }));
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByRole("button", { name: "Connect" })).toHaveFocus();
  },
};
