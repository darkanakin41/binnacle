import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { Relations, useRelations } from "./Relations";

const SERVICE = { context: "k3d", group: "", kind: "Service", namespace: "shop", name: "web" };
const PATH = [[{ group: "apps", kind: "Deployment", name: "web" }], [{ group: "", kind: "Service", name: "web" }], [{ group: "networking.k8s.io", kind: "Ingress", name: "web" }]];
const lists = fn();

/** A detail below the fold, as ResourceView wires it: one listing for its Overview chain and its Relations tab. */
function Detail() {
  const relations = useRelations(SERVICE);
  const [tab, setTab] = useState(false);
  return (
    <>
      <div style={{ height: "200vh" }} />
      {/* One tab at a time, as in the detail: the Relations tab replaces the Overview. */}
      <div data-testid="overview">
        {tab ? <Relations resource={SERVICE} relations={relations} onOpen={fn()} /> : <Relations resource={SERVICE} relations={relations} onOpen={fn()} onGraph={() => setTab(true)} />}
      </div>
    </>
  );
}

const meta = {
  title: "Organisms/Relations",
  component: Detail,
  beforeEach: () => {
    lists.mockClear();
    mockIPC((cmd) => {
      if (cmd !== "resource_relations") throw new Error(`unexpected ${cmd}`);
      lists();
      return PATH;
    });
    return clearMocks;
  },
} satisfies Meta<typeof Detail>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The chain reads nothing until it scrolls into view; the Relations tab then shares that one read. */
export const ReadWhenVisible: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Show relations" })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(lists).not.toHaveBeenCalled();

    canvas.getByTestId("overview").scrollIntoView();
    await expect(await canvas.findByRole("button", { name: "Ingress web" })).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Graph" }));
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Graph" })).toBeNull());
    await expect(canvas.getByRole("button", { name: "Ingress web" })).toBeInTheDocument();
    expect(lists).toHaveBeenCalledTimes(1);
  },
};

/** "Show relations" reads the chain without scrolling to it. */
export const ReadOnClick: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Show relations" }));
    await expect(await canvas.findByRole("button", { name: "Ingress web" })).toBeInTheDocument();
    expect(lists).toHaveBeenCalledTimes(1);
  },
};
