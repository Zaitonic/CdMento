import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  fallback?: (retry: () => void) => ReactNode;
  onRetry?: () => void;
  resetKey?: string;
  retryLabel?: string;
};

type State = { error: Error | null };

export class WorkspaceErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(
      "Workspace panel failed to render",
      error,
      info.componentStack,
    );
  }

  componentDidUpdate(previous: Props) {
    if (previous.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  private retry = () => {
    this.setState({ error: null });
    this.props.onRetry?.();
  };

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(this.retry);
    return (
      <div role="alert" className="connection-banner">
        <span>This section is temporarily unavailable.</span>
        <button type="button" onClick={this.retry}>
          {this.props.retryLabel || "Retry section"}
        </button>
      </div>
    );
  }
}

export async function reloadWorkspace() {
  try {
    if ("serviceWorker" in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations
          .filter((registration) =>
            [registration.active, registration.waiting, registration.installing]
              .filter(Boolean)
              .some(
                (worker) => worker?.scriptURL === `${location.origin}/sw.js`,
              ),
          )
          .map((registration) => registration.unregister()),
      );
    }
    if ("caches" in window) {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name.startsWith("cdmento-app-"))
          .map((name) => caches.delete(name)),
      );
    }
  } catch {
    // Reload still recovers when service-worker APIs are unavailable.
  }
  window.location.reload();
}
