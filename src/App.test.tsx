import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import App from "./App";

test("renders an empty page", () => {
  expect(renderToString(<App />)).toBe("<main></main>");
});
