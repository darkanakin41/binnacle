import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { PortSelect } from "./PortSelect";

// Sample data: the ports of svc/open-webui.
const meta = {
  title: "Molecules/PortSelect",
  component: PortSelect,
  args: {
    ports: [
      { port: 8080, name: "http" },
      { port: 9090, name: "metrics" },
    ],
    value: 8080,
    onChange: fn(),
  },
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <label>
        Remote port{" "}
        <PortSelect
          {...args}
          value={value}
          onChange={(port) => {
            setValue(port);
            args.onChange(port);
          }}
        />
      </label>
    );
  },
} satisfies Meta<typeof PortSelect>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NamedPorts: Story = {
  play: async ({ canvas, args }) => {
    const select = canvas.getByRole("combobox", { name: "Remote port" });
    await expect(canvas.getByRole("option", { name: "8080 http" })).toBeInTheDocument();
    await userEvent.selectOptions(select, "9090 metrics");
    await expect(args.onChange).toHaveBeenCalledWith(9090);
    await expect(select).toHaveValue("9090");
  },
};

/** A pod can listen on a port it does not declare. */
export const OtherPort: Story = {
  play: async ({ canvas, args }) => {
    const select = canvas.getByRole("combobox", { name: "Remote port" });
    const options = canvas.getAllByRole("option").map((option) => option.textContent);
    await expect(options).toEqual(["8080 http", "9090 metrics", "Other port..."]);
    await expect(canvas.queryByRole("spinbutton")).toBeNull();
    await userEvent.selectOptions(select, "Other port...");
    const input = canvas.getByRole("spinbutton", { name: "Other remote port" });
    await userEvent.clear(input);
    await userEvent.type(input, "6060");
    await expect(args.onChange).toHaveBeenLastCalledWith(6060);
    await expect(select).toHaveValue("other");
    // Back on a declared port, the number field goes away.
    await userEvent.selectOptions(select, "8080 http");
    await expect(args.onChange).toHaveBeenLastCalledWith(8080);
    await expect(canvas.queryByRole("spinbutton")).toBeNull();
  },
};

export const NoDeclaredPorts: Story = {
  args: { ports: [], value: NaN },
  play: async ({ canvas, args }) => {
    const input = canvas.getByRole("spinbutton", { name: "Remote port" });
    await userEvent.type(input, "5432");
    await expect(args.onChange).toHaveBeenLastCalledWith(5432);
  },
};
