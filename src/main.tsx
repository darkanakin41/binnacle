import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./theme/tokens.css";
import "./theme/base.css";

// In place of React's own log, which leaves out the component stack in a release build.
ReactDOM.createRoot(document.getElementById("root") as HTMLElement, {
  onCaughtError: (error, { componentStack }) => console.error(error, componentStack),
}).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
