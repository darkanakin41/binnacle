import type { Meta, StoryObj } from "@storybook/react-vite";
import { Kbd } from "./Kbd";

// A key cap is static text: it has no hover, selected, focus, disabled, loading or error state.
const meta = { title: "Atoms/Kbd", component: Kbd, args: { children: "/" } } satisfies Meta<typeof Kbd>;
export default meta;

export const Default: StoryObj<typeof meta> = {};

export const Chord: StoryObj<typeof meta> = {
  render: () => (
    <span>
      <Kbd>Ctrl</Kbd> <Kbd>D</Kbd>
    </span>
  ),
};
