import { Component, Fragment, type ReactNode } from "react";
import { Button } from "../../atoms/Button/Button";
import "./ErrorBoundary.css";

type Props = { children: ReactNode };
type State = { error?: unknown; mount: number };

/** Keeps a rendering error in its children: shows it, with a Reload button that mounts them again. The root logs it. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { mount: 0 };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    const { error, mount } = this.state;
    if (error === undefined) return <Fragment key={mount}>{this.props.children}</Fragment>;
    return (
      <div className="crashed" role="alert">
        <h3>This view crashed</h3>
        <code>{error instanceof Error ? error.message : String(error)}</code>
        <div>
          <Button size="sm" onClick={() => this.setState({ error: undefined, mount: mount + 1 })}>
            Reload
          </Button>
        </div>
      </div>
    );
  }
}
