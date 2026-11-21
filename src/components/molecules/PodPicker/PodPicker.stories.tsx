import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { PodPicker, type PickOrder, type PodChoice } from "./PodPicker";

// Sample pods of a 400-replica deployment, as `log_pods` lists them. A full picker disables the pods not picked.
const PODS: PodChoice[] = Array.from({ length: 400 }, (_, i) => ({
  name: `web-7d9f6c-${String(i).padStart(3, "0")}`,
  node: `ip-10-20-${i % 10}-17`,
  status: i === 7 ? "fail" : "ok",
  problem: i === 7,
}));

const meta = {
  title: "Molecules/PodPicker",
  component: PodPicker,
  args: { pods: PODS, followed: PODS.slice(0, 5).map(({ name }) => name), max: 5, order: "newest", onOrder: fn(), onPick: fn(), onOpen: fn() },
  render: function Render(args) {
    const [order, setOrder] = useState<PickOrder>(args.order);
    const [followed, setFollowed] = useState(args.followed);
    return (
      <PodPicker
        {...args}
        order={order}
        followed={followed}
        onOrder={(next) => {
          setOrder(next);
          args.onOrder(next);
        }}
        onPick={(next) => {
          setFollowed(next);
          args.onPick(next);
        }}
      />
    );
  },
} satisfies Meta<typeof PodPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /Following 5 of 400 pods/ })).toBeVisible();
  },
};

export const Open: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Following/ }));
    await expect(args.onOpen).toHaveBeenCalled();
    const dialog = canvas.getByRole("dialog", { name: "Choose pods to follow" });
    await expect(dialog).toBeVisible();
    await userEvent.click(canvas.getByRole("radio", { name: "Problems first" }));
    await expect(args.onOrder).toHaveBeenCalledWith("problems");
  },
};

/** Unpicking a pod switches to picking by hand; the cap disables the others once reached. */
export const ByHand: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Following/ }));
    await expect(canvas.getByRole("checkbox", { name: /web-7d9f6c-010/ })).toBeDisabled();
    await userEvent.click(canvas.getByRole("checkbox", { name: /web-7d9f6c-000/ }));
    await expect(args.onOrder).toHaveBeenCalledWith("hand");
    await expect(args.onPick).toHaveBeenLastCalledWith(PODS.slice(1, 5).map(({ name }) => name));
    await userEvent.type(canvas.getByRole("searchbox", { name: "Filter pods" }), "-399");
    await userEvent.click(canvas.getByRole("checkbox", { name: /web-7d9f6c-399/ }));
    await expect(canvas.getByRole("button", { name: /Following 5 of 400 pods/ })).toBeInTheDocument();
  },
};
