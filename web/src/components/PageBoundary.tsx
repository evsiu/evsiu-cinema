// One page's crash must never blank the whole app (a page that read a missing field once left every page black, even after Back). This catches a
// render error inside the page area only: the top bar stays, the page shows a calm note with Try again, and moving to any other
// page starts clean (the boundary is keyed by the route, so Back or a tab press resets it).
import { Component, type ReactNode } from 'react';
import { EmptyState } from './ui';
import { report } from '../app/diag';

interface Props { children: ReactNode; route: string }
interface State { failed: boolean; tries: number }

export class PageBoundary extends Component<Props, State> {
  state: State = { failed: false, tries: 0 };
  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    try {
      report('page:crash', { route: this.props.route, error: String((error as Error)?.stack ?? error).slice(0, 600) });
    } catch {
      /* logging must never throw here */
    }
  }
  componentDidUpdate(prev: Props) {
    if (prev.route !== this.props.route && this.state.failed) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <EmptyState
        title="This page hit a problem."
        scene="error"
        testId="page-crash"
        primary={{ label: 'Try again', onEnter: () => this.setState((s) => ({ failed: false, tries: s.tries + 1 })), testId: 'page-crash-retry' }}
      />
    );
  }
}
