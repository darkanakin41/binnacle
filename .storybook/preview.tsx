import type { Preview } from "@storybook/react-vite";
import "../src/theme/tokens.css";
import "../src/theme/base.css";

const SCHEMES = [
  "compass-dark",
  "compass-light",
  "nightwatch-dark",
  "chart-dark",
  "chart-light",
  "beacon-dark",
  "beacon-light",
];

const preview: Preview = {
  globalTypes: {
    scheme: {
      description: "Colour scheme",
      toolbar: { title: "Scheme", icon: "paintbrush", items: SCHEMES, dynamicTitle: true },
    },
  },
  initialGlobals: { scheme: "compass-dark" },
  decorators: [
    (Story, { globals }) => {
      document.documentElement.dataset.scheme = globals.scheme;
      return <Story />;
    },
  ],
  parameters: {
    a11y: { test: "error" },
  },
};

export default preview;
