import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Button } from './Button';

interface ErrorBoundaryState {
  failed: boolean;
}

/**
 * Keeps one broken section (an unexpected API shape, a render bug) from blanking the whole app:
 * the header and tabs stay usable and the section can be retried. The error itself is not shown,
 * since it may quote data.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('PasswShare section crashed', error instanceof Error ? error.name : 'Error', info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="pws-banner">
        <span>This section failed to display. Other tabs keep working.</span>
        <Button onClick={() => this.setState({ failed: false })}>Try again</Button>
      </div>
    );
  }
}
