import { Component, type ReactNode, type ErrorInfo } from "react";
import { reportError } from "../services/errorReporter.ts";
import { isLostFile, reloadForLostFile } from "../utils/lostFile.ts";

interface Props {
  fallback: ReactNode | ((props: { reset: () => void }) => ReactNode);
  children: ReactNode;
  /** Optional context label for error reports (e.g., "map", "departures") */
  context?: string;
  /** For a whole page: reload once when one of its files was lost. */
  reloadLostFile?: boolean;
}

interface State {
  hasError: boolean;
  error?: unknown;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(error: unknown): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (this.props.reloadLostFile && reloadForLostFile(error)) return;
    reportError(error, {
      componentStack: info.componentStack ?? undefined,
      context: this.props.context ? { boundary: this.props.context } : undefined,
    });
  }

  reset = () => {
    // The browser would answer with the same failure again.
    if (isLostFile(this.state.error)) return globalThis.location.reload();
    this.setState({ hasError: false, error: undefined });
  };

  render() {
    if (this.state.hasError) {
      const { fallback } = this.props;
      if (typeof fallback === "function") {
        return fallback({ reset: this.reset });
      }
      return fallback;
    }
    return this.props.children;
  }
}
