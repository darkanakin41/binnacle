import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { RefusedKubeconfigs } from "./RefusedKubeconfigs";

const meta = {
  title: "Molecules/RefusedKubeconfigs",
  component: RefusedKubeconfigs,
  args: {
    files: [
      {
        path: "/home/me/lab/k3s.yaml",
        reason:
          'Binnacle cannot use this kubeconfig with the others: another one defines the cluster "default" differently; another one defines the user "default" differently. Rename these entries in the file, then add it again.',
      },
      { path: "/home/me/work.yaml", reason: "failed to parse kubeconfig YAML: unexpected end of flow mapping" },
    ],
  },
} satisfies Meta<typeof RefusedKubeconfigs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TwoFiles: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("The contexts of /home/me/lab/k3s.yaml are not listed.");
    await expect(canvas.getByText(/defines the cluster "default" differently/)).toBeVisible();
    await expect(canvas.getByText(/failed to parse kubeconfig YAML/)).toBeVisible();
  },
};

export const None: Story = {
  args: { files: [] },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};
